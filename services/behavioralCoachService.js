/**
 * Lightweight STAR / HR practice (Behavioral Answer Coach).
 * Theme-locked question generation + evaluateBehavioralLLM scoring.
 */
import crypto from "crypto";
import redis, { connectRedis } from "../src/utils/redisClient.js";
import BehavioralCoachAttempt from "../models/BehavioralCoachAttempt.js";
import { resolveRoundAbout } from "../config/interviewRoundFocus.js";
import { callLLM } from "./llmClient.js";
import { parseJSONResponse } from "../utils/parseJSONResponse.js";
import { evaluateAnswer } from "./mcp/evaluateAnswer.js";

const HISTORY_LIMIT = 40;

const PRACTICE_TTL_SEC = 45 * 60;
const memoryStore = new Map();

const STAR_KEYS = [
  {
    id: "situation",
    label: "Situation",
    subscoreKey: "situationClarity",
    tip: "Set the scene: context, stakes, and who was involved.",
  },
  {
    id: "task",
    label: "Task",
    subscoreKey: "taskClarity",
    tip: "State your responsibility or goal clearly — what you needed to achieve.",
  },
  {
    id: "action",
    label: "Action",
    subscoreKey: "actionOwnership",
    tip: "Say what *you* did — ownership, decisions, and concrete steps.",
  },
  {
    id: "result",
    label: "Result",
    subscoreKey: "resultSpecificity",
    tip: "Close with an outcome — metrics, impact, or what changed.",
  },
  {
    id: "reflection",
    label: "Reflection",
    subscoreKey: "reflection",
    tip: "What you learned or would do differently next time.",
  },
];

/** Why-company uses motivation structure — same subscore keys, different coaching labels. */
const WHY_COMPANY_KEYS = [
  {
    id: "situation",
    label: "Motivation",
    subscoreKey: "situationClarity",
    tip: "Say what draws you to this kind of company/role — products, mission, or craft.",
  },
  {
    id: "action",
    label: "Fit",
    subscoreKey: "actionOwnership",
    tip: "Connect your skills, projects, or interests to what the role needs.",
  },
  {
    id: "result",
    label: "Evidence",
    subscoreKey: "resultSpecificity",
    tip: "Be specific — research, a product detail, or a concrete experience that backs the fit.",
  },
  {
    id: "reflection",
    label: "Aspiration",
    subscoreKey: "reflection",
    tip: "Close with what you want to learn or contribute in the first months.",
  },
];

const VALID_FOCUS_IDS = new Set([
  "general",
  "teamwork",
  "conflict",
  "leadership",
  "failure",
  "why_company",
]);

function isWhyCompanyFocus(focus) {
  return normalizeFocus(focus) === "why_company";
}

function breakdownKeysForFocus(focus) {
  return isWhyCompanyFocus(focus) ? WHY_COMPANY_KEYS : STAR_KEYS;
}

function toSafeString(value, fallback = "") {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

export function isCoachAttemptEvaluated(row) {
  if (!row || typeof row !== "object") return false;
  if (row.evaluated === false) return false;
  if (row.evaluated === true) return true;
  return Number.isFinite(Number(row.score));
}

function coachAnswerTip(focus) {
  const theme = normalizeFocus(focus);
  const themeLabel =
    THEME_QUESTION_GUIDANCE[theme]?.label || THEME_QUESTION_GUIDANCE.general.label;
  const roundAbout = resolveRoundAbout("HR", theme);
  return isWhyCompanyFocus(theme)
    ? `Theme: ${themeLabel}. Use Motivation, Fit, Evidence, and Aspiration — not a past STAR story. Focus: ${roundAbout}.`
    : `Theme: ${themeLabel}. Answer in STAR boxes — Situation, Task, Action, Result (+ optional Reflection). Focus: ${roundAbout}.`;
}

function serializeExpectedPoints(points) {
  return (Array.isArray(points) ? points : [])
    .map((point) => {
      if (!point || typeof point !== "object") return null;
      const text = toSafeString(point.text);
      if (!text) return null;
      return {
        text,
        category: toSafeString(point.category, "coverage") || "coverage",
        expectedAnswerMode: "story",
        importance: toSafeString(point.importance, "mustHave") || "mustHave",
      };
    })
    .filter(Boolean)
    .slice(0, 12);
}

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/** Default STAR rubric so grading always treats the answer as a behavioral story. */
const DEFAULT_STAR_EXPECTED_POINTS = [
  {
    text: "Clear situation or context with stakes and people involved",
    category: "situationClarity",
    expectedAnswerMode: "story",
    importance: "mustHave",
  },
  {
    text: "Clear task, responsibility, or goal in that situation",
    category: "taskClarity",
    expectedAnswerMode: "story",
    importance: "mustHave",
  },
  {
    text: "Personal ownership — what the candidate specifically did",
    category: "actionOwnership",
    expectedAnswerMode: "story",
    importance: "mustHave",
  },
  {
    text: "Concrete result, impact, or measurable outcome",
    category: "resultSpecificity",
    expectedAnswerMode: "story",
    importance: "mustHave",
  },
  {
    text: "Brief reflection or learning from the experience",
    category: "reflection",
    expectedAnswerMode: "story",
    importance: "niceToHave",
  },
];

/** Why-company rubric — motivation / fit, not a past STAR story. */
const DEFAULT_WHY_EXPECTED_POINTS = [
  {
    text: "Clear motivation for this kind of company, product, or role",
    category: "situationClarity",
    expectedAnswerMode: "story",
    importance: "mustHave",
  },
  {
    text: "How the candidate’s skills or interests fit what the role needs",
    category: "actionOwnership",
    expectedAnswerMode: "story",
    importance: "mustHave",
  },
  {
    text: "Specific evidence — research, product detail, or relevant experience",
    category: "resultSpecificity",
    expectedAnswerMode: "story",
    importance: "mustHave",
  },
  {
    text: "What they want to learn or contribute early on",
    category: "reflection",
    expectedAnswerMode: "story",
    importance: "niceToHave",
  },
];

function ensureExpectedPoints(rawPoints, focus = "general") {
  const defaults = isWhyCompanyFocus(focus)
    ? DEFAULT_WHY_EXPECTED_POINTS
    : DEFAULT_STAR_EXPECTED_POINTS;
  const list = Array.isArray(rawPoints) ? rawPoints : [];
  const normalized = list
    .map((point) => {
      if (!point || typeof point !== "object") return null;
      const text = toSafeString(point.text);
      if (!text) return null;
      return {
        text,
        category: toSafeString(point.category, "coverage") || "coverage",
        expectedAnswerMode: "story",
        importance: toSafeString(point.importance, "mustHave") || "mustHave",
      };
    })
    .filter(Boolean);

  if (normalized.length === 0) {
    return defaults.map((p) => ({ ...p }));
  }

  const keys = breakdownKeysForFocus(focus);
  const hasStarCategory = normalized.some((p) =>
    keys.some((k) => k.subscoreKey === p.category)
  );
  if (!hasStarCategory) {
    return [...normalized, ...defaults.map((p) => ({ ...p }))];
  }
  return normalized;
}

const SECTION_LABELS =
  "Situation|Task|Action|Result|Reflection|Motivation|Fit|Evidence|Aspiration";

const PLACEHOLDER_RE =
  /^(test|tests|testing|asdf|qwer|zxcv|n\/?a|na|nil|none|idk|tbd|todo|ok|okay|yes|no|hi|hello|abc|xyz|sample|dummy|lorem|ipsum)[\s.!?]*$/i;

/** Heuristic STAR signals from answer text when evaluator subscores are missing/zero. */
function extractLabeledSection(answer, label) {
  const text = toSafeString(answer);
  if (!text) return "";
  const re = new RegExp(
    `${label}\\s*:\\s*([\\s\\S]*?)(?=\\n\\s*(?:${SECTION_LABELS})\\s*:|$)`,
    "i"
  );
  const match = text.match(re);
  return toSafeString(match?.[1]);
}

/** Body text only — strip STAR/Why section headers so labels can't inflate scores. */
function stripAnswerLabels(answer) {
  return toSafeString(answer)
    .replace(new RegExp(`(^|\\n)\\s*(?:${SECTION_LABELS})\\s*:\\s*`, "gi"), "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function contentWords(text) {
  return toSafeString(text)
    .toLowerCase()
    .split(/[^a-z0-9']+/)
    .filter((w) => w.length >= 2);
}

function isPlaceholderText(text) {
  const raw = toSafeString(text).trim();
  if (!raw) return true;
  if (PLACEHOLDER_RE.test(raw)) return true;
  const words = contentWords(raw);
  if (words.length === 0) return true;
  if (words.length <= 2 && words.every((w) => PLACEHOLDER_RE.test(w))) return true;
  // Same token repeated (e.g. "test test test")
  if (words.length >= 2 && new Set(words).size === 1 && PLACEHOLDER_RE.test(words[0])) {
    return true;
  }
  return false;
}

/**
 * Reject / heavily penalize empty STAR boxes filled with "test", etc.
 * @returns {{ ok: true } | { ok: false, code: string, message: string }}
 */
function validateCoachAnswerContent(answer, focus = "general") {
  const why = isWhyCompanyFocus(focus);
  const sections = why
    ? [
        { label: "Motivation", minWords: 8 },
        { label: "Fit", minWords: 8 },
        { label: "Evidence", minWords: 8 },
        { label: "Aspiration", minWords: 6 },
      ]
    : [
        { label: "Situation", minWords: 8 },
        { label: "Task", minWords: 5 },
        { label: "Action", minWords: 8 },
        { label: "Result", minWords: 5 },
      ];

  const bodies = sections.map((s) => ({
    ...s,
    body: extractLabeledSection(answer, s.label),
  }));
  const filled = bodies.filter((s) => s.body);
  if (filled.length < (why ? 4 : 4)) {
    return {
      ok: false,
      code: "ANSWER_INCOMPLETE",
      message: why
        ? "Fill Motivation, Fit, Evidence, and Aspiration with real content."
        : "Fill Situation, Task, Action, and Result with real content.",
    };
  }

  const placeholders = filled.filter((s) => isPlaceholderText(s.body));
  if (placeholders.length >= 2) {
    return {
      ok: false,
      code: "ANSWER_PLACEHOLDER",
      message:
        "Answers like “test” don’t count. Write a real story with concrete details in each box.",
    };
  }

  for (const s of filled) {
    if (isPlaceholderText(s.body)) {
      return {
        ok: false,
        code: "ANSWER_PLACEHOLDER",
        message: `${s.label} looks like a placeholder. Write a real answer there.`,
      };
    }
    const words = contentWords(s.body);
    if (words.length < s.minWords) {
      return {
        ok: false,
        code: "ANSWER_TOO_SHORT",
        message: `${s.label} is too short — add more detail (a few real sentences).`,
      };
    }
  }

  const content = stripAnswerLabels(answer);
  if (contentWords(content).length < 30) {
    return {
      ok: false,
      code: "ANSWER_TOO_SHORT",
      message: "Write a fuller answer across the boxes (not just a few words).",
    };
  }

  return { ok: true };
}

function thinAnswerPenalty(answer) {
  const content = stripAnswerLabels(answer);
  const words = contentWords(content);
  if (words.length === 0) return 0.05;
  if (words.every((w) => PLACEHOLDER_RE.test(w))) return 0.08;
  if (words.length < 20) return 0.2;
  if (words.length < 35) return 0.45;
  return 1;
}

function heuristicStarSubscores(answer) {
  const content = stripAnswerLabels(answer);
  const words = contentWords(content).length;
  const lengthBoost = words >= 60 ? 0.12 : words >= 40 ? 0.06 : 0;
  const situationSection = extractLabeledSection(answer, "Situation");
  const taskSection = extractLabeledSection(answer, "Task");
  const actionSection = extractLabeledSection(answer, "Action");
  const resultSection = extractLabeledSection(answer, "Result");
  const reflectionSection = extractLabeledSection(answer, "Reflection");
  const thin = thinAnswerPenalty(answer);

  const sectionScore = (body, strongRe, midRe, strong, mid, weak) => {
    if (isPlaceholderText(body) || contentWords(body).length < 4) return weak * thin;
    const b = body.toLowerCase();
    if (strongRe.test(b)) return clamp01((strong + lengthBoost) * thin);
    if (midRe.test(b) || contentWords(body).length >= 12) return clamp01((mid + lengthBoost) * thin);
    return clamp01(weak * thin);
  };

  return {
    situationClarity: sectionScore(
      situationSection,
      /when i|during|project|internship|semester|team|company|classmate|professor|deadline/,
      /context|problem|challenge|class|work/,
      0.72,
      0.42,
      0.12
    ),
    taskClarity: sectionScore(
      taskSection,
      /my (goal|job|role|responsibility)|needed to|had to|objective|responsible for|assigned/,
      /goal|need|should|must|aim/,
      0.74,
      0.4,
      0.1
    ),
    actionOwnership: sectionScore(
      actionSection,
      /\b(i|i'd|i’ll|i'll|my)\b.*\b(led|owned|implemented|decided|coordinated|built|fixed|proposed|took|handled|spoke|negotiat)/,
      /\b(i|my)\b/,
      0.78,
      0.38,
      0.1
    ),
    resultSpecificity: sectionScore(
      resultSection,
      /\d+|%|percent|improved|reduced|increased|delivered|resolved|shipped|outcome/,
      /result|impact|finally|ended up|success|helped/,
      0.75,
      0.38,
      0.1
    ),
    reflection: sectionScore(
      reflectionSection,
      /learned|next time|would (do|have)|takeaway|realized|going forward/,
      /learn|reflect|improve|better/,
      0.7,
      0.35,
      0.08
    ),
  };
}

function heuristicWhySubscores(answer) {
  const content = stripAnswerLabels(answer);
  const words = contentWords(content).length;
  const lengthBoost = words >= 60 ? 0.12 : words >= 40 ? 0.06 : 0;
  const thin = thinAnswerPenalty(answer);

  const bodyScore = (body, strongRe, midRe, strong, mid, weak) => {
    if (isPlaceholderText(body) || contentWords(body).length < 4) return weak * thin;
    const b = body.toLowerCase();
    if (strongRe.test(b)) return clamp01((strong + lengthBoost) * thin);
    if (midRe.test(b) || contentWords(body).length >= 12) return clamp01((mid + lengthBoost) * thin);
    return clamp01(weak * thin);
  };

  return {
    situationClarity: bodyScore(
      extractLabeledSection(answer, "Motivation"),
      /motivat|excit|interest|attract|passion|drawn to|mission|product/,
      /why|care|like|want/,
      0.75,
      0.4,
      0.12
    ),
    actionOwnership: bodyScore(
      extractLabeledSection(answer, "Fit"),
      /skill|project|built|internship|course|strength|experience|i (can|have|bring)/,
      /\b(i|my)\b|background|fit/,
      0.74,
      0.38,
      0.1
    ),
    resultSpecificity: bodyScore(
      extractLabeledSection(answer, "Evidence"),
      /for example|specifically|research|read about|product|feature|stack|\d+/,
      /because|example|detail|know/,
      0.76,
      0.38,
      0.1
    ),
    reflection: bodyScore(
      extractLabeledSection(answer, "Aspiration"),
      /learn|contribute|grow|first (six|6) months|aspire|goal/,
      /want to|hope|plan|future/,
      0.72,
      0.35,
      0.08
    ),
  };
}

function normalizeSubscores(evaluationTrace = {}) {
  const raw = evaluationTrace?.subscores;
  if (!raw) return {};
  if (raw instanceof Map) return Object.fromEntries(raw.entries());
  if (typeof raw === "object") return { ...raw };
  return {};
}

function buildAnswerBreakdown(evaluationTrace = {}, answer = "", focus = "general") {
  const keys = breakdownKeysForFocus(focus);
  const subscores = normalizeSubscores(evaluationTrace);
  const heuristics = isWhyCompanyFocus(focus)
    ? heuristicWhySubscores(answer)
    : heuristicStarSubscores(answer);
  const thin = thinAnswerPenalty(answer);
  const contentThin = thin < 0.5;

  return keys.map((dim) => {
    const raw = Number(subscores[dim.subscoreKey]);
    const fromEval = Number.isFinite(raw) ? clamp01(raw) : 0;
    const heuristic = heuristics[dim.subscoreKey] || 0;
    // Prefer evaluator when it has a real signal. Do not invent high bars from STAR labels.
    let score01;
    if (fromEval >= 0.12) {
      score01 = Math.max(fromEval, heuristic * 0.25);
    } else if (contentThin) {
      score01 = Math.min(heuristic, 0.18);
    } else {
      score01 = Math.max(fromEval, heuristic * 0.85);
    }
    score01 = clamp01(score01 * (contentThin ? Math.max(thin, 0.15) : 1));
    return {
      id: dim.id,
      label: dim.label,
      score: Math.round(score01 * 100),
      tip: dim.tip,
      weak: score01 < 0.45,
    };
  });
}

function normalizeFocus(raw) {
  const focus = toSafeString(raw, "general").toLowerCase();
  return VALID_FOCUS_IDS.has(focus) ? focus : "general";
}

async function getRedis() {
  if (!process.env.REDIS_URL) return null;
  try {
    await connectRedis();
    return redis;
  } catch {
    return null;
  }
}

function practiceKey(practiceId) {
  return `rvp:behavioral-coach:${String(practiceId)}`;
}

function pruneMemoryStore() {
  const now = Date.now();
  for (const [id, row] of memoryStore.entries()) {
    if (!row?.expiresAt || row.expiresAt <= now) memoryStore.delete(id);
  }
}

async function savePractice(practiceId, payload) {
  const expiresAt = Date.now() + PRACTICE_TTL_SEC * 1000;
  const row = { ...payload, expiresAt };
  pruneMemoryStore();
  memoryStore.set(String(practiceId), row);

  const r = await getRedis();
  if (!r) return;
  try {
    await r.set(practiceKey(practiceId), JSON.stringify(row), { EX: PRACTICE_TTL_SEC });
  } catch (err) {
    console.warn("[behavioralCoach] redis save failed:", err?.message || err);
  }
}

async function loadPractice(practiceId) {
  const id = String(practiceId || "").trim();
  if (!id) return null;

  const r = await getRedis();
  if (r) {
    try {
      const raw = await r.get(practiceKey(id));
      if (raw && typeof raw === "string") {
        const parsed = JSON.parse(raw);
        if (parsed?.expiresAt && parsed.expiresAt > Date.now()) return parsed;
      }
    } catch (err) {
      console.warn("[behavioralCoach] redis load failed:", err?.message || err);
    }
  }

  pruneMemoryStore();
  const mem = memoryStore.get(id);
  if (mem?.expiresAt && mem.expiresAt > Date.now()) return mem;
  if (mem) memoryStore.delete(id);
  return null;
}

async function deletePractice(practiceId) {
  const id = String(practiceId || "").trim();
  if (!id) return;
  memoryStore.delete(id);
  const r = await getRedis();
  if (!r) return;
  try {
    await r.del(practiceKey(id));
  } catch {
    /* ignore */
  }
}

/** Theme-specific interviewer prompts + keyword checks so questions match the selected focus. */
const THEME_QUESTION_GUIDANCE = {
  general: {
    label: "general behavioral",
    mustAskAbout:
      "a real past experience suitable for a fresher HR round (ownership, collaboration, or learning)",
    keywords: ["tell me", "share", "situation", "experience", "example", "time"],
    fallbacks: [
      "Can you walk me through a recent situation where you had to take ownership of a problem, and what result you achieved?",
      "Tell me about a time you worked through an ambiguous task and how you decided what to do next.",
      "Share an example of a challenge you faced during a project or internship and how you handled it.",
    ],
  },
  teamwork: {
    label: "teamwork / collaboration",
    mustAskAbout:
      "collaborating with teammates — coordination, shared goals, helping others, or group project dynamics",
    keywords: [
      "team",
      "teammate",
      "collaborat",
      "group",
      "together",
      "peer",
      "classmate",
      "partner",
    ],
    fallbacks: [
      "Tell me about a time you collaborated with teammates on a project — what was your role, and how did the team deliver?",
      "Describe a situation where you had to work closely with others who had different working styles. How did you keep the team moving?",
      "Share an example when your team was stuck and you helped the group get unblocked. What did you do?",
    ],
  },
  conflict: {
    label: "conflict / difficult situations",
    mustAskAbout:
      "disagreement, tension, or a difficult interpersonal situation and how they resolved it",
    keywords: [
      "conflict",
      "disagreement",
      "difficult",
      "disagree",
      "tension",
      "pushback",
      "argument",
      "friction",
      "challenging person",
    ],
    fallbacks: [
      "Tell me about a time you disagreed with a teammate or peer. How did you handle the conflict, and what was the outcome?",
      "Describe a situation where there was friction on a project. What did you do to resolve it?",
      "Share an example of receiving critical feedback you didn’t initially agree with. How did you respond?",
    ],
  },
  leadership: {
    label: "leadership / ownership",
    mustAskAbout:
      "leading others, taking initiative, mentoring, or owning a decision without needing a formal title",
    keywords: [
      "lead",
      "led",
      "leadership",
      "initiative",
      "owned",
      "ownership",
      "mentor",
      "guided",
      "took charge",
      "coordinat",
    ],
    fallbacks: [
      "Tell me about a time you took initiative or led a piece of work without being asked — what did you own, and what changed?",
      "Describe a situation where you guided teammates or juniors through a task. How did you approach it?",
      "Share an example when you had to make a call for the group under time pressure. What did you decide and why?",
    ],
  },
  failure: {
    label: "failure / learning from mistakes",
    mustAskAbout:
      "a real failure, mistake, or setback and what they learned or changed afterward",
    keywords: [
      "fail",
      "mistake",
      "wrong",
      "setback",
      "learned",
      "didn’t work",
      "didn't work",
      "went poorly",
      "missed",
      "error",
    ],
    fallbacks: [
      "Tell me about a time something you tried didn’t work out. What went wrong, and what did you change afterward?",
      "Describe a mistake you made on a project or assignment. How did you recover, and what did you learn?",
      "Share an example of a setback during prep or a project. What would you do differently next time?",
    ],
  },
  why_company: {
    label: "motivation / why this company or role",
    mustAskAbout:
      "why they want this kind of company/role, what attracts them, and how it connects to their goals (not a random past project)",
    keywords: [
      "why",
      "motivat",
      "interest",
      "attract",
      "company",
      "role",
      "career",
      "join",
      "fit",
      "excited",
    ],
    fallbacks: [
      "What kind of company or product environment are you most excited to join as a fresher, and why does that fit your goals?",
      "Walk me through why you’re interested in this role — what experiences or interests led you here?",
      "If you join a product engineering team tomorrow, what would you want to learn in the first six months, and why?",
    ],
  },
};

function themeLooksAligned(question, focus) {
  const q = toSafeString(question).toLowerCase();
  if (!q) return false;
  const guidance = THEME_QUESTION_GUIDANCE[focus] || THEME_QUESTION_GUIDANCE.general;
  if (focus === "general") return q.length >= 40;
  return guidance.keywords.some((kw) => q.includes(kw));
}

function pickThemeFallbackQuestion(focus) {
  const guidance = THEME_QUESTION_GUIDANCE[focus] || THEME_QUESTION_GUIDANCE.general;
  const list = guidance.fallbacks;
  return list[Math.floor(Math.random() * list.length)] || list[0];
}

async function generateThemeLockedQuestion(focus) {
  const theme = normalizeFocus(focus);
  const guidance = THEME_QUESTION_GUIDANCE[theme] || THEME_QUESTION_GUIDANCE.general;
  const roundAbout = resolveRoundAbout("HR", theme);

  try {
    const llmText = await callLLM(
      [
        {
          role: "system",
          content:
            "You are an HR interviewer for campus fresher hiring. Return strict JSON only. No markdown.",
        },
        {
          role: "user",
          content: `Generate ONE behavioral interview question for a fresher.

Theme id: ${theme}
Theme label: ${guidance.label}
Theme focus (must drive the question): ${roundAbout}
The question MUST specifically ask about: ${guidance.mustAskAbout}

Rules:
1) The question must clearly be about THIS theme only — do not ask a generic unrelated behavioral question.
2) Prefer natural HR phrasing like "Tell me about a time..." or "Can you walk me through...".
3) One or two sentences max.
4) Suitable for a fresher (college project, internship, club, coursework, or campus experience is OK).
5) Do not mention company names unless theme is why_company.
6) For why_company, ask about motivation/fit/interest in the role or company type — not a random conflict/leadership story.
7) For why_company expectedPoints, score motivation (situationClarity), role fit (actionOwnership), specific evidence (resultSpecificity), and early goals (reflection).

Return JSON:
{
  "question": "string",
  "expectedPoints": [
    { "text": "string", "category": "situationClarity|taskClarity|actionOwnership|resultSpecificity|reflection", "importance": "mustHave|goodToHave" }
  ]
}`,
        },
      ],
      { tier: "paid" }
    );

    const parsed = parseJSONResponse(llmText);
    const question = toSafeString(parsed?.question);
    if (question && themeLooksAligned(question, theme)) {
      return {
        question,
        expectedPoints: Array.isArray(parsed?.expectedPoints) ? parsed.expectedPoints : [],
      };
    }

    // One repair pass if the model drifted off-theme.
    if (question) {
      const repairText = await callLLM(
        [
          {
            role: "system",
            content: "Rewrite the interview question. Return strict JSON only.",
          },
          {
            role: "user",
            content: `This question drifted off theme:
"${question}"

Rewrite it so it ONLY covers theme "${guidance.label}" (${roundAbout}).
Must ask about: ${guidance.mustAskAbout}

Return JSON: { "question": "string" }`,
          },
        ],
        { tier: "paid" }
      );
      const repaired = toSafeString(parseJSONResponse(repairText)?.question);
      if (repaired && themeLooksAligned(repaired, theme)) {
        return {
          question: repaired,
          expectedPoints: Array.isArray(parsed?.expectedPoints) ? parsed.expectedPoints : [],
        };
      }
    }
  } catch (err) {
    console.warn("[behavioralCoach] theme question LLM failed:", err?.message || err);
  }

  return {
    question: pickThemeFallbackQuestion(theme),
    expectedPoints: [],
  };
}

function coachingHints(breakdown, missingRubricPoints = []) {
  const weak = breakdown.filter((d) => d.weak).map((d) => d.label);
  const hints = [];
  if (weak.length) {
    hints.push(`Strengthen: ${weak.join(", ")}.`);
  }
  for (const dim of breakdown) {
    if (dim.weak) hints.push(dim.tip);
  }
  const misses = (Array.isArray(missingRubricPoints) ? missingRubricPoints : [])
    .map((x) => toSafeString(x))
    .filter(Boolean)
    .slice(0, 3);
  for (const miss of misses) {
    hints.push(`Cover this: ${miss}`);
  }
  return [...new Set(hints)].slice(0, 6);
}

function scoreFromStarBreakdown(breakdown) {
  const rows = Array.isArray(breakdown) ? breakdown : [];
  if (!rows.length) return 1;

  // Overall /10 is derived from STAR % so the headline score matches the bars.
  const weights = {
    situation: 0.2,
    task: 0.15,
    action: 0.25,
    result: 0.25,
    reflection: 0.15,
  };

  let weighted = 0;
  let weightSum = 0;
  for (const row of rows) {
    const w = weights[row.id] ?? 0.25;
    const pct = Math.max(0, Math.min(100, Number(row.score) || 0));
    weighted += pct * w;
    weightSum += w;
  }

  const avgPct = weightSum > 0 ? weighted / weightSum : 0;
  return Math.max(1, Math.min(10, Math.round(avgPct / 10)));
}

/** Drop score lines from narrative feedback — score is shown separately in the UI. */
function stripScoreFromFeedback(feedback) {
  const text = toSafeString(feedback);
  if (!text) return "";
  return text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line && !/^score\s*:\s*\d+(\.\d+)?\s*\/\s*10\b/i.test(line))
    .join("\n\n")
    .trim();
}

/**
 * @param {{ userId: string, focus?: string }} input
 */
export async function startBehavioralCoachPractice(input = {}) {
  const userId = toSafeString(input.userId);
  if (!userId) {
    const err = new Error("Unauthorized");
    err.code = "UNAUTHORIZED";
    throw err;
  }

  const focus = normalizeFocus(input.focus);

  const generated = await generateThemeLockedQuestion(focus);

  const question = toSafeString(generated?.question);
  if (!question) {
    const err = new Error(
      "Could not generate a behavioral question for this theme. Please try again."
    );
    err.code = "QUESTION_UNAVAILABLE";
    throw err;
  }

  const practiceId = crypto.randomUUID();
  const expectedPoints = ensureExpectedPoints(generated.expectedPoints, focus);

  await savePractice(practiceId, {
    userId,
    focus,
    question,
    expectedPoints,
    questionId: "",
    evaluationStrategy: "behavioral_llm",
  });

  const attempt = await persistGeneratedCoachAttempt({
    userId,
    practiceId,
    focus,
    question,
    expectedPoints,
  });

  return {
    practiceId,
    attemptId: String(attempt._id),
    focus,
    question,
    tip: coachAnswerTip(focus),
    evaluated: false,
  };
}

/**
 * Re-open a generated question that has not been evaluated yet.
 * Does not consume another free-tier credit or hourly generation slot.
 * @param {{ userId: string, attemptId: string }} input
 */
export async function resumeBehavioralCoachAttempt(input = {}) {
  const userId = toSafeString(input.userId);
  const attemptId = toSafeString(input.attemptId);
  if (!userId) {
    const err = new Error("Unauthorized");
    err.code = "UNAUTHORIZED";
    throw err;
  }
  if (!attemptId) {
    const err = new Error("attemptId is required");
    err.code = "INVALID_ID";
    throw err;
  }

  const attempt = await BehavioralCoachAttempt.findOne({ _id: attemptId, userId }).lean();
  if (!attempt) {
    const err = new Error("Practice not found.");
    err.code = "PRACTICE_NOT_FOUND";
    throw err;
  }
  if (isCoachAttemptEvaluated(attempt)) {
    const err = new Error("This question has already been evaluated.");
    err.code = "ALREADY_EVALUATED";
    throw err;
  }

  const focus = normalizeFocus(attempt.focus);
  const question = toSafeString(attempt.question);
  const practiceId = toSafeString(attempt.practiceId);
  const expectedPoints = ensureExpectedPoints(attempt.expectedPoints, focus);
  if (!question || !practiceId) {
    const err = new Error("Practice expired or not found. Start a new question.");
    err.code = "PRACTICE_NOT_FOUND";
    throw err;
  }

  await savePractice(practiceId, {
    userId,
    focus,
    question,
    expectedPoints,
    questionId: "",
    evaluationStrategy: "behavioral_llm",
  });

  return {
    practiceId,
    attemptId: String(attempt._id),
    focus,
    question,
    tip: coachAnswerTip(focus),
    evaluated: false,
  };
}

/**
 * @param {{ userId: string, practiceId: string, answer: string }} input
 */
export async function evaluateBehavioralCoachPractice(input = {}) {
  const userId = toSafeString(input.userId);
  const practiceId = toSafeString(input.practiceId);
  const answer = toSafeString(input.answer);

  if (!userId) {
    const err = new Error("Unauthorized");
    err.code = "UNAUTHORIZED";
    throw err;
  }
  if (!practiceId) {
    const err = new Error("practiceId is required");
    err.code = "INVALID_PRACTICE";
    throw err;
  }
  const practice = await loadPracticeForEvaluation(userId, practiceId);
  if (!practice || practice.userId !== userId) {
    const err = new Error("Practice expired or not found. Start a new question.");
    err.code = "PRACTICE_NOT_FOUND";
    throw err;
  }
  if (practice.alreadyEvaluated) {
    const err = new Error("This question has already been evaluated.");
    err.code = "ALREADY_EVALUATED";
    throw err;
  }

  const focus = normalizeFocus(practice.focus);
  const contentCheck = validateCoachAnswerContent(answer, focus);
  if (!contentCheck.ok) {
    const err = new Error(contentCheck.message);
    err.code = contentCheck.code;
    throw err;
  }

  const expectedPoints = ensureExpectedPoints(practice.expectedPoints, focus);

  // Grade as bank-style behavioral — not "generated technical" (factuality checks zero out STAR stories).
  const evaluation = await evaluateAnswer({
    evaluationStrategy: "behavioral_llm",
    answer,
    question: practice.question,
    companyContext: {
      name: "General practice",
      role: "Software Engineer / fresher candidate",
    },
    expectedPoints,
    questionSource: "retrieved",
  });

  const trace = evaluation?.evaluationTrace || {};
  const starBreakdown = buildAnswerBreakdown(trace, answer, focus);
  const hints = coachingHints(starBreakdown, trace.missingRubricPoints);
  let score = scoreFromStarBreakdown(starBreakdown);
  // Hard cap for thin / near-placeholder content even if LLM is generous.
  const thin = thinAnswerPenalty(answer);
  if (thin < 0.35) score = Math.min(score, 2);
  else if (thin < 0.55) score = Math.min(score, 4);
  const matchedRubricPoints = Array.isArray(trace.matchedRubricPoints)
    ? trace.matchedRubricPoints.slice(0, 8)
    : [];
  const missingRubricPoints = Array.isArray(trace.missingRubricPoints)
    ? trace.missingRubricPoints.slice(0, 8)
    : [];
  const feedback = stripScoreFromFeedback(evaluation?.feedback);
  const verdict = toSafeString(trace.verdict || evaluation?.verdict);

  const result = {
    practiceId,
    focus: practice.focus,
    question: practice.question,
    answer,
    score,
    feedback,
    verdict,
    starBreakdown,
    coachingHints: hints,
    matchedRubricPoints,
    missingRubricPoints,
  };

  await persistCoachAttempt(userId, result);
  await deletePractice(practiceId);

  return result;
}

async function persistGeneratedCoachAttempt({
  userId,
  practiceId,
  focus,
  question,
  expectedPoints,
}) {
  try {
    return await BehavioralCoachAttempt.create({
      userId,
      practiceId,
      focus: normalizeFocus(focus),
      question: toSafeString(question).slice(0, 2000),
      expectedPoints: serializeExpectedPoints(expectedPoints),
      evaluated: false,
      evaluatedAt: null,
      answer: "",
      score: null,
      feedback: "",
      verdict: "",
      starBreakdown: [],
      coachingHints: [],
      matchedRubricPoints: [],
      missingRubricPoints: [],
    });
  } catch (err) {
    const persistErr = new Error("Could not save the generated question. Please try again.");
    persistErr.code = "PERSIST_FAILED";
    persistErr.cause = err;
    throw persistErr;
  }
}

async function loadPracticeForEvaluation(userId, practiceId) {
  const live = await loadPractice(practiceId);
  if (live && live.userId === userId) {
    const existing = await BehavioralCoachAttempt.findOne({ userId, practiceId }).lean();
    if (existing && isCoachAttemptEvaluated(existing)) {
      return { ...live, alreadyEvaluated: true };
    }
    return live;
  }

  const attempt = await BehavioralCoachAttempt.findOne({ userId, practiceId }).lean();
  if (!attempt) return null;
  if (isCoachAttemptEvaluated(attempt)) {
    return {
      userId,
      practiceId,
      alreadyEvaluated: true,
    };
  }

  const restored = {
    userId,
    focus: normalizeFocus(attempt.focus),
    question: toSafeString(attempt.question),
    expectedPoints: ensureExpectedPoints(attempt.expectedPoints, attempt.focus),
    questionId: "",
    evaluationStrategy: "behavioral_llm",
  };
  await savePractice(practiceId, restored);
  return restored;
}

async function persistCoachAttempt(userId, result) {
  const payload = {
    userId,
    practiceId: result.practiceId,
    focus: normalizeFocus(result.focus),
    question: toSafeString(result.question).slice(0, 2000),
    evaluated: true,
    evaluatedAt: new Date(),
    answer: toSafeString(result.answer).slice(0, 12000),
    score: Math.max(0, Math.min(10, Number(result.score) || 0)),
    feedback: toSafeString(result.feedback).slice(0, 8000),
    verdict: toSafeString(result.verdict).slice(0, 120),
    starBreakdown: Array.isArray(result.starBreakdown) ? result.starBreakdown : [],
    coachingHints: Array.isArray(result.coachingHints)
      ? result.coachingHints.slice(0, 8)
      : [],
    matchedRubricPoints: Array.isArray(result.matchedRubricPoints)
      ? result.matchedRubricPoints.slice(0, 8)
      : [],
    missingRubricPoints: Array.isArray(result.missingRubricPoints)
      ? result.missingRubricPoints.slice(0, 8)
      : [],
  };

  try {
    const updated = await BehavioralCoachAttempt.findOneAndUpdate(
      { userId, practiceId: result.practiceId },
      { $set: payload },
      { new: true }
    );
    if (!updated) {
      await BehavioralCoachAttempt.create(payload);
    }
  } catch (err) {
    console.warn("[behavioralCoach] persist attempt failed:", err?.message || err);
  }
}

function avg(nums) {
  const list = nums.filter((n) => Number.isFinite(n));
  if (!list.length) return null;
  return Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 10) / 10;
}

/**
 * Past practice analytics for the signed-in user.
 * @param {{ userId: string, limit?: number }} input
 */
export async function getBehavioralCoachAnalytics(input = {}) {
  const userId = toSafeString(input.userId);
  if (!userId) {
    const err = new Error("Unauthorized");
    err.code = "UNAUTHORIZED";
    throw err;
  }

  const limit = Math.min(
    HISTORY_LIMIT,
    Math.max(1, Number(input.limit) || HISTORY_LIMIT)
  );

  const rows = await BehavioralCoachAttempt.find({ userId })
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();

  const chronological = [...rows].reverse();
  const evaluatedRows = chronological.filter((row) => isCoachAttemptEvaluated(row));
  const scores = evaluatedRows.map((r) => Number(r.score)).filter(Number.isFinite);

  const starTotals = {
    situation: [],
    task: [],
    action: [],
    result: [],
    reflection: [],
  };
  const labelToId = {
    situation: "situation",
    task: "task",
    action: "action",
    result: "result",
    reflection: "reflection",
    motivation: "situation",
    fit: "action",
    evidence: "result",
    aspiration: "reflection",
  };
  for (const row of evaluatedRows) {
    for (const dim of row.starBreakdown || []) {
      const fromId = dim?.id && Array.isArray(starTotals[dim.id]) ? dim.id : null;
      const fromLabel = labelToId[toSafeString(dim?.label).toLowerCase()] || null;
      const bucket = fromId || fromLabel;
      if (!bucket || !Array.isArray(starTotals[bucket])) continue;
      const n = Number(dim.score);
      if (Number.isFinite(n)) starTotals[bucket].push(n);
    }
  }

  const byFocusMap = new Map();
  for (const row of evaluatedRows) {
    const focus = normalizeFocus(row.focus);
    const cur = byFocusMap.get(focus) || { focus, count: 0, scoreSum: 0 };
    cur.count += 1;
    cur.scoreSum += Number(row.score) || 0;
    byFocusMap.set(focus, cur);
  }

  const byFocus = [...byFocusMap.values()]
    .map((row) => ({
      focus: row.focus,
      label: THEME_QUESTION_GUIDANCE[row.focus]?.label || row.focus,
      count: row.count,
      avgScore: row.count ? Math.round((row.scoreSum / row.count) * 10) / 10 : null,
    }))
    .sort((a, b) => b.count - a.count);

  const serializeAttempt = (row) => {
    const evaluated = isCoachAttemptEvaluated(row);
    return {
      id: String(row._id),
      practiceId: row.practiceId,
      focus: row.focus,
      question: row.question,
      evaluated,
      answer: evaluated ? row.answer : "",
      score: evaluated ? row.score : null,
      feedback: evaluated ? row.feedback : "",
      verdict: evaluated ? row.verdict : "",
      starBreakdown: evaluated ? row.starBreakdown || [] : [],
      coachingHints: evaluated ? row.coachingHints || [] : [],
      createdAt: row.createdAt,
      evaluatedAt: evaluated ? row.evaluatedAt || row.updatedAt || null : null,
    };
  };

  const pendingAttempts = rows.filter((row) => !isCoachAttemptEvaluated(row)).map(serializeAttempt);

  return {
    summary: {
      totalAttempts: rows.length,
      evaluatedAttempts: evaluatedRows.length,
      pendingAttempts: pendingAttempts.length,
      averageScore: avg(scores),
      latestScore: scores.length ? scores[scores.length - 1] : null,
      averageStar: {
        situation: avg(starTotals.situation),
        task: avg(starTotals.task),
        action: avg(starTotals.action),
        result: avg(starTotals.result),
        reflection: avg(starTotals.reflection),
      },
    },
    byFocus,
    progress: evaluatedRows.map((row) => ({
      practiceId: row.practiceId,
      focus: row.focus,
      score: row.score,
      createdAt: row.evaluatedAt || row.createdAt,
    })),
    pendingAttempts,
    attempts: rows.map(serializeAttempt),
  };
}

/**
 * DPDP: permanently delete one behavioural coach attempt owned by the user.
 * Does not modify any other documents.
 */
export async function deleteBehavioralCoachAttemptForUser(userId, attemptId) {
  const uid = toSafeString(userId);
  const id = toSafeString(attemptId);
  if (!uid || !id) {
    return { deleted: false, deletedCount: 0, attemptId: null };
  }
  const existing = await BehavioralCoachAttempt.findOne({ _id: id, userId: uid })
    .select("practiceId")
    .lean();
  const result = await BehavioralCoachAttempt.deleteOne({ _id: id, userId: uid });
  const deletedCount = Number(result?.deletedCount) || 0;
  if (deletedCount > 0 && existing?.practiceId) {
    await deletePractice(existing.practiceId);
  }
  return {
    deleted: deletedCount > 0,
    deletedCount,
    attemptId: id,
  };
}

export const BEHAVIORAL_COACH_STAR_KEYS = STAR_KEYS;
