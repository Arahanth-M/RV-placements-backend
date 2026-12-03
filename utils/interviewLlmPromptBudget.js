/**
 * Shared LLM prompt budgets for AI mock interviews.
 *
 * Caps apply ONLY to prompt construction — never truncate values before
 * Mongo persistence or UI responses.
 */

const toSafeString = (value, fallback = "") =>
  typeof value === "string" && value.trim() ? value.trim() : fallback;

const readPositiveInt = (envName, fallback) => {
  const n = Number(process.env[envName]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};

/** Grading-style field caps (chars). Overridable via EVAL_PROMPT_* env vars. */
export const PROMPT_BUDGET = Object.freeze({
  question: readPositiveInt("EVAL_PROMPT_QUESTION_CHARS", 320),
  /** Primary answer trim used in grading / reasoning / transcripts. */
  answer: readPositiveInt("EVAL_PROMPT_ANSWER_CHARS", 1400),
  /** Absolute ceiling for any answer/code string entering an LLM prompt (LLM-path only). */
  answerHardCap: readPositiveInt("EVAL_LLM_ANSWER_HARD_CAP_CHARS", 4000),
  codeHardCap: readPositiveInt("EVAL_LLM_CODE_HARD_CAP_CHARS", 8000),
  reasoning: readPositiveInt("EVAL_PROMPT_REASONING_CHARS", 260),
  company: readPositiveInt("EVAL_PROMPT_COMPANY_CHARS", 700),
  feedback: readPositiveInt("EVAL_PROMPT_FEEDBACK_CHARS", 800),
  transcriptQuestion: readPositiveInt("EVAL_PROMPT_TRANSCRIPT_QUESTION_CHARS", 320),
  transcriptAnswer: readPositiveInt("EVAL_PROMPT_TRANSCRIPT_ANSWER_CHARS", 1400),
  transcriptFeedback: readPositiveInt("EVAL_PROMPT_TRANSCRIPT_FEEDBACK_CHARS", 400),
  historyQuestion: readPositiveInt("EVAL_PROMPT_HISTORY_QUESTION_CHARS", 180),
  historyAnswer: readPositiveInt("EVAL_PROMPT_HISTORY_ANSWER_CHARS", 220),
  historyFeedback: readPositiveInt("EVAL_PROMPT_HISTORY_FEEDBACK_CHARS", 180),
  profileSummary: readPositiveInt("EVAL_PROMPT_PROFILE_SUMMARY_CHARS", 500),
  profileItem: readPositiveInt("EVAL_PROMPT_PROFILE_ITEM_CHARS", 120),
  profileMaxItems: readPositiveInt("EVAL_PROMPT_PROFILE_MAX_ITEMS", 5),
});

export const trimForPrompt = (value, maxChars) => {
  const text = toSafeString(value);
  if (!text) return "";
  if (!Number.isFinite(maxChars) || maxChars <= 0) return text;
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 3).trimEnd()}...`;
};

/**
 * Hard ceiling for answer/code entering any LLM prompt.
 * Does not mutate stored session data — call only when building messages.
 */
export const capTextForLlmPath = (value, { isCode = false } = {}) => {
  const hardCap = isCode ? PROMPT_BUDGET.codeHardCap : PROMPT_BUDGET.answerHardCap;
  return trimForPrompt(value, hardCap);
};

export const compactCompanyContextForPrompt = (companyContext, maxChars = PROMPT_BUDGET.company) => {
  if (!companyContext || typeof companyContext !== "object") return {};
  const compact = {
    name: companyContext?.name || companyContext?.companyName,
    role: companyContext?.role,
    domain: companyContext?.domain,
    techStack: companyContext?.techStack,
    interviewFocus: companyContext?.interviewFocus,
    skills: companyContext?.skills,
  };
  const serialized = trimForPrompt(JSON.stringify(compact), maxChars);
  if (!serialized) return {};
  try {
    return JSON.parse(serialized);
  } catch {
    return { snippet: serialized };
  }
};

/** Compact company blob for final-report style prompts (slightly richer, still capped). */
export const compactCompanyContextForFinalPrompt = (
  companyContext,
  maxChars = PROMPT_BUDGET.company
) => {
  if (!companyContext || typeof companyContext !== "object") return {};
  const compact = {
    name: companyContext?.name || companyContext?.companyName,
    role: companyContext?.role,
    rounds: Array.isArray(companyContext?.rounds)
      ? companyContext.rounds.slice(0, 6)
      : [],
    mustDoTopics: Array.isArray(companyContext?.mustDoTopics)
      ? companyContext.mustDoTopics.slice(0, 8)
      : [],
    interviewQuestions: Array.isArray(companyContext?.interviewQuestions)
      ? companyContext.interviewQuestions.slice(0, 3)
      : [],
    onlineQuestions: Array.isArray(companyContext?.onlineQuestions)
      ? companyContext.onlineQuestions.slice(0, 3)
      : [],
    prevCodingQuestions: Array.isArray(companyContext?.prevCodingQuestions)
      ? companyContext.prevCodingQuestions.slice(0, 3)
      : [],
  };
  const serialized = trimForPrompt(JSON.stringify(compact), maxChars);
  if (!serialized) return {};
  try {
    return JSON.parse(serialized);
  } catch {
    return { snippet: serialized };
  }
};

/**
 * Trim a transcript row for LLM prompts. Full rows stay in Mongo / UI.
 */
export const buildTranscriptRowForPrompt = (row = {}) => {
  const answerRaw = capTextForLlmPath(row?.answer || row?.answerPreview || "");
  const questionRaw = toSafeString(row?.question || row?.prompt || "");
  const feedbackRaw = toSafeString(row?.feedback || row?.feedbackPreview || "");
  return {
    roundNumber: row?.roundNumber,
    roundType: row?.roundType || undefined,
    difficulty: row?.difficulty || undefined,
    index: row?.index,
    question: trimForPrompt(questionRaw, PROMPT_BUDGET.transcriptQuestion),
    answer: trimForPrompt(answerRaw, PROMPT_BUDGET.transcriptAnswer),
    score: Number.isFinite(Number(row?.score)) ? Number(row.score) : null,
    feedback: trimForPrompt(feedbackRaw, PROMPT_BUDGET.transcriptFeedback),
  };
};

export const buildTranscriptForPrompt = (transcript = []) => {
  if (!Array.isArray(transcript)) return [];
  return transcript.map((row) => buildTranscriptRowForPrompt(row));
};

const normalizeStringList = (values, maxItems, maxItemChars) => {
  if (!Array.isArray(values)) return [];
  const out = [];
  const seen = new Set();
  for (const value of values) {
    const text = trimForPrompt(toSafeString(value), maxItemChars);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
};

const emptyCandidateProfile = () => ({
  strengths: [],
  gaps: [],
  topicsCovered: [],
  recentScores: [],
  summary: "",
  updatedAt: null,
});

/**
 * Build a compact profile object safe to embed in LLM prompts.
 */
export const formatCandidateProfileForPrompt = (profile) => {
  const src = profile && typeof profile === "object" ? profile : emptyCandidateProfile();
  return {
    strengths: normalizeStringList(
      src.strengths,
      PROMPT_BUDGET.profileMaxItems,
      PROMPT_BUDGET.profileItem
    ),
    gaps: normalizeStringList(src.gaps, PROMPT_BUDGET.profileMaxItems, PROMPT_BUDGET.profileItem),
    topicsCovered: normalizeStringList(
      src.topicsCovered,
      PROMPT_BUDGET.profileMaxItems,
      PROMPT_BUDGET.profileItem
    ),
    recentScores: (Array.isArray(src.recentScores) ? src.recentScores : [])
      .map((s) => Number(s))
      .filter((s) => Number.isFinite(s))
      .slice(-5),
    summary: trimForPrompt(src.summary, PROMPT_BUDGET.profileSummary),
  };
};

/**
 * Deterministically merge the latest evaluation into a rolling candidate profile.
 * No LLM call — uses score / rubric trace / round labels only.
 */
export const mergeCandidateProfile = (
  previousProfile,
  {
    roundType = "",
    roundAbout = "",
    score = null,
    evaluationTrace = null,
    feedback = "",
  } = {}
) => {
  const prev = formatCandidateProfileForPrompt(previousProfile);
  const maxItems = PROMPT_BUDGET.profileMaxItems;
  const maxItem = PROMPT_BUDGET.profileItem;

  const matched = Array.isArray(evaluationTrace?.matchedRubricPoints)
    ? evaluationTrace.matchedRubricPoints
    : [];
  const missing = [
    ...(Array.isArray(evaluationTrace?.criticalMisses) ? evaluationTrace.criticalMisses : []),
    ...(Array.isArray(evaluationTrace?.missingRubricPoints)
      ? evaluationTrace.missingRubricPoints
      : []),
  ];

  const strengths = normalizeStringList(
    [...matched, ...prev.strengths],
    maxItems,
    maxItem
  );
  const gaps = normalizeStringList([...missing, ...prev.gaps], maxItems, maxItem);

  const topicBits = [roundType, roundAbout]
    .map((t) => toSafeString(t))
    .filter(Boolean);
  const topicsCovered = normalizeStringList(
    [...topicBits, ...prev.topicsCovered],
    maxItems,
    maxItem
  );

  const numericScore = Number(score);
  const recentScores = [
    ...prev.recentScores,
    ...(Number.isFinite(numericScore) ? [Math.round(numericScore * 10) / 10] : []),
  ].slice(-5);

  const avg =
    recentScores.length > 0
      ? Math.round(
          (recentScores.reduce((a, b) => a + b, 0) / recentScores.length) * 10
        ) / 10
      : null;

  const gapHint = gaps[0] ? ` Focus next on: ${trimForPrompt(gaps[0], 80)}.` : "";
  const strengthHint = strengths[0]
    ? ` Strong on: ${trimForPrompt(strengths[0], 80)}.`
    : "";
  const scoreHint = avg != null ? `Recent avg ${avg}/10.` : "";
  const feedbackHint = feedback
    ? ` Last note: ${trimForPrompt(feedback, 120)}.`
    : "";

  const summary = trimForPrompt(
    `${scoreHint}${strengthHint}${gapHint}${feedbackHint}`.trim(),
    PROMPT_BUDGET.profileSummary
  );

  return {
    strengths,
    gaps,
    topicsCovered,
    recentScores,
    summary,
    updatedAt: new Date(),
  };
};

/** Rough token estimate (~4 chars/token) for budgeting comparisons. */
export const estimateTokensFromChars = (charCount) =>
  Math.max(0, Math.ceil(Number(charCount) / 4) || 0);
