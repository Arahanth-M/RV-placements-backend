/**
 * Daily / weekly DSA practice challenges + platform practice leaderboard.
 */
import PracticeChallenge from "../models/PracticeChallenge.js";
import PracticeChallengeAttempt from "../models/PracticeChallengeAttempt.js";
import UserPracticeStats from "../models/UserPracticeStats.js";
import InterviewQuestion from "../models/InterviewQuestion.js";
import User1 from "../models/User1.js";
import {
  executeCode,
  normalizeExecutionLanguage,
} from "./codeExecution/executeCode.js";
import {
  buildFailedVisibleTestsFromRows,
  buildHiddenTestResultsFromRows,
  normalizeIsHidden,
} from "./codeExecution/executionUtils.js";
import { deleteKey, getJSON, setJSON } from "../src/utils/redisHelpers.js";
import redis from "../src/utils/redisClient.js";

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAILY_PROBLEM_COUNT = 1;
const WEEKLY_PROBLEM_COUNT = 3;
const BOARD_TOP_N = 50;
const BOARD_CACHE_TTL_SEC = 60;
const PREVIEW_COOLDOWN_MS = 4 * 1000;
const RUN_LIMIT_PER_HOUR = 2;
const RUN_WINDOW_MS = 60 * 60 * 1000;
const RUN_LOG_TTL_SEC = 2 * 60 * 60;
const CHALLENGE_LANGUAGE = "python";

const previewCooldown = new Map();
const runLogMemory = new Map();

function toSafeString(value, fallback = "") {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function problemMaxPoints(problem) {
  const n = Number(problem?.points);
  return Number.isFinite(n) && n > 0 ? n : 100;
}

function awardedPointsFromScore(score, problem) {
  const pct = Math.max(0, Math.min(100, Number(score) || 0));
  return Math.round((pct / 100) * problemMaxPoints(problem));
}

function assertChallengeLanguage(raw) {
  const lang = normalizeExecutionLanguage(raw || CHALLENGE_LANGUAGE);
  if (lang !== CHALLENGE_LANGUAGE) {
    throw appError("Challenges support Python only.", "LANGUAGE_NOT_ALLOWED", 400);
  }
  return CHALLENGE_LANGUAGE;
}

function runLogKey(userId, challengeId, questionId) {
  return `rv:practice-run:${userId}:${challengeId}:${questionId}`;
}

function pruneRunStamps(stamps, now = Date.now()) {
  return (Array.isArray(stamps) ? stamps : [])
    .map((t) => Number(t))
    .filter((t) => Number.isFinite(t) && now - t < RUN_WINDOW_MS);
}

async function readRunStamps(key) {
  try {
    const raw = await redis.get(key);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return pruneRunStamps(parsed);
    }
  } catch {
    // Redis unavailable — fall back to process memory.
  }
  return pruneRunStamps(runLogMemory.get(key) || []);
}

async function writeRunStamps(key, stamps) {
  const next = pruneRunStamps(stamps);
  runLogMemory.set(key, next);
  try {
    await redis.set(key, JSON.stringify(next), { EX: RUN_LOG_TTL_SEC });
  } catch {
    // Memory fallback already stored.
  }
  return next;
}

async function remainingRunsForProblem(userId, challengeId, questionId) {
  const stamps = await readRunStamps(runLogKey(userId, challengeId, questionId));
  return Math.max(0, RUN_LIMIT_PER_HOUR - stamps.length);
}

async function consumeRunForProblem(userId, challengeId, questionId) {
  const key = runLogKey(userId, challengeId, questionId);
  const now = Date.now();
  const stamps = pruneRunStamps(await readRunStamps(key), now);
  if (stamps.length >= RUN_LIMIT_PER_HOUR) {
    throw appError(
      "You can run this problem up to 2 times per hour. Try again later.",
      "RUN_LIMIT",
      429
    );
  }
  stamps.push(now);
  const next = await writeRunStamps(key, stamps);
  return Math.max(0, RUN_LIMIT_PER_HOUR - next.length);
}

function appError(message, code, status = 400) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

function resolveDisplayName(user = {}) {
  const fromUsername = toSafeString(user.username);
  const fromName = toSafeString(user.name);
  const fromDisplay = toSafeString(user.displayName);
  const email = toSafeString(user.email).toLowerCase();
  const fromEmail = email.includes("@") ? email.split("@")[0] : "";
  const picked = fromUsername || fromName || fromDisplay || fromEmail;
  if (!picked || picked.toLowerCase() === "student") {
    return fromEmail || picked || "Student";
  }
  return picked;
}

function actorFromUser(user = {}) {
  const userId = toSafeString(user.userId);
  if (!userId) throw appError("Unauthorized", "UNAUTHORIZED", 401);
  return {
    userId,
    // JWT claims use `username` (see jwtUserClaims) — not `name`.
    name: resolveDisplayName(user),
    email: toSafeString(user.email).toLowerCase(),
  };
}

function istParts(date = new Date()) {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    // Mon=0 .. Sun=6 in ISO-ish for week calc from UTC after shift
    dow: (shifted.getUTCDay() + 6) % 7,
  };
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

/** IST calendar day key YYYY-MM-DD */
export function istDayKey(date = new Date()) {
  const p = istParts(date);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

/** Previous IST day key */
function prevIstDayKey(dayKey) {
  const [y, m, d] = String(dayKey).split("-").map(Number);
  const utcApprox = Date.UTC(y, m - 1, d, 12, 0, 0) - IST_OFFSET_MS;
  return istDayKey(new Date(utcApprox - 24 * 60 * 60 * 1000));
}

/**
 * ISO week key in IST: YYYY-Www (week starts Monday IST).
 */
export function istWeekKey(date = new Date()) {
  const p = istParts(date);
  // Thursday of this week determines ISO week year
  const dayUtc = Date.UTC(p.year, p.month - 1, p.day) - p.dow * 24 * 60 * 60 * 1000;
  const thursday = new Date(dayUtc + 3 * 24 * 60 * 60 * 1000);
  const weekYear = thursday.getUTCFullYear();
  const jan4 = Date.UTC(weekYear, 0, 4);
  const jan4Dow = (new Date(jan4).getUTCDay() + 6) % 7;
  const week1Monday = jan4 - jan4Dow * 24 * 60 * 60 * 1000;
  const week = Math.floor((dayUtc - week1Monday) / (7 * 24 * 60 * 60 * 1000)) + 1;
  return `${weekYear}-W${pad2(week)}`;
}

function istDayWindow(dayKey) {
  const [y, m, d] = String(dayKey).split("-").map(Number);
  const opensAt = new Date(Date.UTC(y, m - 1, d, 0, 0, 0) - IST_OFFSET_MS);
  const closesAt = new Date(opensAt.getTime() + 24 * 60 * 60 * 1000 - 1);
  return { opensAt, closesAt };
}

function istWeekWindow(weekKey) {
  const m = String(weekKey).match(/^(\d{4})-W(\d{2})$/);
  if (!m) {
    const dayKey = istDayKey();
    return istDayWindow(dayKey);
  }
  const weekYear = Number(m[1]);
  const week = Number(m[2]);
  const jan4 = Date.UTC(weekYear, 0, 4);
  const jan4Dow = (new Date(jan4).getUTCDay() + 6) % 7;
  const week1MondayUtcDate = jan4 - jan4Dow * 24 * 60 * 60 * 1000;
  // week1MondayUtcDate is midnight UTC of the Monday in "shifted" calendar space —
  // convert to real UTC by treating that as IST midnight.
  const mondayIstMidnightAsUtcParts = new Date(week1MondayUtcDate + (week - 1) * 7 * 24 * 60 * 60 * 1000);
  const y = mondayIstMidnightAsUtcParts.getUTCFullYear();
  const mo = mondayIstMidnightAsUtcParts.getUTCMonth() + 1;
  const d = mondayIstMidnightAsUtcParts.getUTCDate();
  const opensAt = new Date(Date.UTC(y, mo - 1, d, 0, 0, 0) - IST_OFFSET_MS);
  const closesAt = new Date(opensAt.getTime() + 7 * 24 * 60 * 60 * 1000 - 1);
  return { opensAt, closesAt };
}

function boardCacheKey(period, periodKey) {
  return `rv:practice-board:${period}:${periodKey || "all"}:v2`;
}

export async function invalidatePracticeBoardCache() {
  const day = istDayKey();
  const week = istWeekKey();
  await Promise.all([
    deleteKey(boardCacheKey("daily", day)),
    deleteKey(boardCacheKey("weekly", week)),
    deleteKey(boardCacheKey("all", "all")),
  ]);
}

async function recentlyUsedQuestionIds(limit = 40) {
  const rows = await PracticeChallenge.find({})
    .sort({ createdAt: -1 })
    .limit(limit)
    .select("problems.questionId")
    .lean();
  const ids = new Set();
  for (const row of rows) {
    for (const p of row.problems || []) {
      if (p?.questionId) ids.add(String(p.questionId));
    }
  }
  return ids;
}

async function pickBankProblems(count) {
  const used = await recentlyUsedQuestionIds(60);
  const filter = {
    evaluationStrategy: "code_execution",
    "testCases.0": { $exists: true },
  };
  let candidates = await InterviewQuestion.find(filter)
    .select("questionId title difficulty topics testCases dsaMetadata")
    .limit(200)
    .lean();

  candidates = candidates.filter((q) => {
    if (used.has(String(q.questionId))) return false;
    const cases = Array.isArray(q.testCases) ? q.testCases : [];
    return cases.length > 0;
  });

  if (candidates.length < count) {
    candidates = await InterviewQuestion.find(filter)
      .select("questionId title difficulty topics testCases dsaMetadata")
      .limit(200)
      .lean();
    candidates = candidates.filter((q) => (q.testCases || []).length > 0);
  }

  // Shuffle lightly
  for (let i = candidates.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
  }

  const picked = candidates.slice(0, count);
  if (picked.length < count) {
    throw appError(
      "Not enough DSA coding questions in the bank to build a challenge",
      "BANK_EMPTY",
      503
    );
  }

  return picked.map((q) => ({
    questionId: String(q.questionId),
    title: String(q.title || "Coding problem").slice(0, 200),
    difficulty: ["easy", "medium", "hard"].includes(q.difficulty) ? q.difficulty : "medium",
    points: q.difficulty === "hard" ? 150 : q.difficulty === "easy" ? 80 : 100,
    topics: Array.isArray(q.topics) ? q.topics.slice(0, 8) : [],
  }));
}

async function ensureChallenge(kind) {
  const periodKey = kind === "weekly" ? istWeekKey() : istDayKey();
  let doc = await PracticeChallenge.findOne({ kind, periodKey });
  if (doc) {
    const now = Date.now();
    if (doc.status !== "closed" && now > new Date(doc.closesAt).getTime()) {
      doc.status = "closed";
      await doc.save();
    } else if (doc.status === "scheduled" && now >= new Date(doc.opensAt).getTime()) {
      doc.status = "active";
      await doc.save();
    }
    return doc;
  }

  const count = kind === "weekly" ? WEEKLY_PROBLEM_COUNT : DAILY_PROBLEM_COUNT;
  const problems = await pickBankProblems(count);
  const window = kind === "weekly" ? istWeekWindow(periodKey) : istDayWindow(periodKey);

  try {
    doc = await PracticeChallenge.create({
      kind,
      periodKey,
      opensAt: window.opensAt,
      closesAt: window.closesAt,
      problems,
      status: "active",
    });
  } catch (err) {
    if (err?.code === 11000) {
      doc = await PracticeChallenge.findOne({ kind, periodKey });
      if (doc) return doc;
    }
    throw err;
  }
  return doc;
}

function visibleTestCasesFromQuestion(testCases) {
  return (Array.isArray(testCases) ? testCases : [])
    .filter((testcase) => testcase && testcase.isHidden !== true)
    .map((testcase) => ({
      input: testcase.input ?? null,
      expectedOutput: testcase.expectedOutput ?? null,
      weight: Number(testcase.weight) || 1,
    }));
}

function publicProblem(p, attempt = null, questionDoc = null, extras = {}) {
  const langs = [CHALLENGE_LANGUAGE];
  const starter = questionDoc?.dsaMetadata?.starterCode || null;
  const complexity = questionDoc?.complexity;
  const hasComplexity = Boolean(
    complexity && (String(complexity.time || "").trim() || String(complexity.space || "").trim())
  );
  const passScore = attempt ? Number(attempt.score) || 0 : null;
  const awarded = attempt == null ? null : awardedForAttempt(attempt, p);
  return {
    questionId: p.questionId,
    title: p.title,
    difficulty: p.difficulty,
    points: problemMaxPoints(p),
    topics: p.topics || [],
    question: questionDoc?.question || "",
    questionUrl: String(questionDoc?.url || "").trim(),
    functionSignature: questionDoc?.dsaMetadata?.functionSignature || "",
    supportedLanguages: langs,
    starterCode: starter,
    visibleTestCases: visibleTestCasesFromQuestion(questionDoc?.testCases),
    complexity: hasComplexity
      ? {
          time: String(complexity.time || "").trim(),
          space: String(complexity.space || "").trim(),
        }
      : null,
    myPassScore: passScore,
    myBestScore: awarded,
    myAwardedPoints: awarded,
    submitted: Boolean(attempt),
    mySubmittedAt: attempt?.submittedAt || null,
    myLanguage: attempt?.language || null,
    runsRemaining: extras.runsRemaining ?? RUN_LIMIT_PER_HOUR,
    runLimitPerHour: RUN_LIMIT_PER_HOUR,
  };
}

async function loadQuestionDocs(questionIds) {
  const ids = [...new Set(questionIds.map(String))];
  const docs = await InterviewQuestion.find({ questionId: { $in: ids } }).lean();
  const map = new Map();
  for (const d of docs) map.set(String(d.questionId), d);
  return map;
}

/** First submitted solution is the counted attempt. */
function pickFirstAttempt(attempts = []) {
  if (!attempts.length) return null;
  return attempts.reduce((first, cur) => {
    if (!first) return cur;
    const ft = new Date(first.submittedAt || first.createdAt || 0).getTime();
    const ct = new Date(cur.submittedAt || cur.createdAt || 0).getTime();
    return ct < ft ? cur : first;
  }, null);
}

let attemptIndexesReady = false;
async function ensureAttemptIndexes() {
  if (attemptIndexesReady) return;
  attemptIndexesReady = true;
  try {
    // Legacy unique index blocked storing every re-submit.
    await PracticeChallengeAttempt.collection.dropIndex(
      "challengeId_1_questionId_1_userId_1"
    );
  } catch {
    // already dropped / never existed
  }
  try {
    await PracticeChallengeAttempt.syncIndexes();
  } catch (err) {
    console.warn("[practice-challenges] syncIndexes:", err?.message || err);
  }
}

async function enrichChallengeForUser(doc, userId) {
  const qids = (doc.problems || []).map((p) => p.questionId);
  const [qmap, attempts] = await Promise.all([
    loadQuestionDocs(qids),
    userId
      ? PracticeChallengeAttempt.find({
          challengeId: doc._id,
          userId,
          status: "submitted",
        }).lean()
      : Promise.resolve([]),
  ]);
  const byQuestion = new Map();
  for (const a of attempts) {
    const qid = String(a.questionId);
    if (!byQuestion.has(qid)) byQuestion.set(qid, []);
    byQuestion.get(qid).push(a);
  }

  const problems = await Promise.all(
    (doc.problems || []).map(async (p) => {
      const runsRemaining = userId
        ? await remainingRunsForProblem(userId, String(doc._id), String(p.questionId))
        : RUN_LIMIT_PER_HOUR;
      return publicProblem(
        p,
        pickFirstAttempt(byQuestion.get(String(p.questionId)) || []),
        qmap.get(String(p.questionId)),
        { runsRemaining }
      );
    })
  );
  const solvedCount = problems.filter((p) => p.submitted && Number(p.myAwardedPoints) > 0).length;
  const myPoints = problems.reduce((s, p) => s + (Number(p.myAwardedPoints) || 0), 0);

  return {
    id: String(doc._id),
    kind: doc.kind,
    periodKey: doc.periodKey,
    opensAt: doc.opensAt,
    closesAt: doc.closesAt,
    status: doc.status,
    problems,
    problemCount: problems.length,
    mySolvedCount: solvedCount,
    myPoints,
  };
}

export async function getTodayChallenge(input = {}) {
  const actor = actorFromUser(input.user);
  const doc = await ensureChallenge("daily");
  return enrichChallengeForUser(doc, actor.userId);
}

export async function getWeekChallenge(input = {}) {
  const actor = actorFromUser(input.user);
  const doc = await ensureChallenge("weekly");
  return enrichChallengeForUser(doc, actor.userId);
}

export async function getChallengeById(input = {}) {
  const actor = actorFromUser(input.user);
  const id = toSafeString(input.challengeId);
  if (!id) throw appError("challengeId is required", "INVALID_ID");
  const doc = await PracticeChallenge.findById(id);
  if (!doc) throw appError("Challenge not found", "NOT_FOUND", 404);
  return enrichChallengeForUser(doc, actor.userId);
}

export async function ensureChallengesNow() {
  const [daily, weekly] = await Promise.all([
    ensureChallenge("daily"),
    ensureChallenge("weekly"),
  ]);
  return {
    daily: { id: String(daily._id), periodKey: daily.periodKey, problems: daily.problems.length },
    weekly: { id: String(weekly._id), periodKey: weekly.periodKey, problems: weekly.problems.length },
  };
}

function visibleCases(testCases) {
  return (Array.isArray(testCases) ? testCases : []).filter((t) => t?.isHidden !== true);
}

function allCases(testCases) {
  return Array.isArray(testCases) ? testCases : [];
}

async function loadChallengeProblem(challengeId, questionId) {
  const doc = await PracticeChallenge.findById(challengeId);
  if (!doc) throw appError("Challenge not found", "NOT_FOUND", 404);
  const now = Date.now();
  if (now < new Date(doc.opensAt).getTime()) {
    throw appError("This challenge is not open yet", "NOT_OPEN");
  }
  if (now > new Date(doc.closesAt).getTime() || doc.status === "closed") {
    throw appError("This challenge has closed", "CLOSED");
  }
  const problem = (doc.problems || []).find((p) => String(p.questionId) === String(questionId));
  if (!problem) throw appError("Problem not part of this challenge", "INVALID_PROBLEM");
  const question = await InterviewQuestion.findOne({ questionId: String(questionId) }).lean();
  if (!question) throw appError("Question missing from bank", "QUESTION_MISSING", 404);
  if (question.evaluationStrategy !== "code_execution") {
    throw appError("Only coding problems are supported", "INVALID_STRATEGY");
  }
  return { challenge: doc, problem, question };
}

function scoreFromExecution(execution) {
  const rate = Number(execution?.weightedPassRate);
  if (Number.isFinite(rate) && rate >= 0) {
    return Math.max(0, Math.min(100, Math.round(rate * 100)));
  }
  const results = Array.isArray(execution?.results) ? execution.results : [];
  if (results.length === 0) return 0;
  const passed = results.filter((r) => r?.passed === true).length;
  return Math.round((passed / results.length) * 100);
}

export async function runChallengePreview(input = {}) {
  const actor = actorFromUser(input.user);
  const challengeId = toSafeString(input.challengeId);
  const questionId = toSafeString(input.questionId);
  const code = toSafeString(input.code);
  const language = assertChallengeLanguage(input.language || CHALLENGE_LANGUAGE);

  if (!code) throw appError("Code is required", "CODE_REQUIRED");

  const cooldownKey = `${actor.userId}:${challengeId}:${questionId}`;
  const last = Number(previewCooldown.get(cooldownKey) || 0);
  if (last && Date.now() - last < PREVIEW_COOLDOWN_MS) {
    throw appError("Please wait before running another preview", "COOLDOWN", 429);
  }

  const { challenge, problem, question } = await loadChallengeProblem(challengeId, questionId);
  const cases = visibleCases(question.testCases);
  if (cases.length === 0) {
    throw appError("No visible test cases for preview", "NO_TESTS");
  }

  const runsRemaining = await consumeRunForProblem(actor.userId, String(challenge._id), questionId);
  previewCooldown.set(cooldownKey, Date.now());

  const execution = await executeCode({
    language,
    code,
    testCases: cases,
    functionSignature: question.dsaMetadata?.functionSignature || "",
  });
  const passScore = scoreFromExecution(execution);

  return {
    success: true,
    mode: "preview",
    language,
    score: awardedPointsFromScore(passScore, problem),
    passScore,
    maxPoints: problemMaxPoints(problem),
    runsRemaining,
    runLimitPerHour: RUN_LIMIT_PER_HOUR,
    execution: {
      status: execution.status,
      passedCount: execution.passedCount,
      failedCount: execution.failedCount,
      visiblePassedCount: execution.visiblePassedCount,
      results: (execution.results || []).map((r) => ({
        passed: r.passed,
        isHidden: false,
        input: r.input,
        expectedOutput: r.expectedOutput,
        actualOutput: r.actualOutput,
        error: r.error,
      })),
      error: execution.error || "",
      executionTime: execution.executionTime,
    },
  };
}

async function updateUserStatsAfterSubmit({
  actor,
  challenge,
  questionId,
  newScore,
  previousScore,
}) {
  const dayKey = istDayKey();
  const weekKey = istWeekKey();
  let stats = await UserPracticeStats.findOne({ userId: actor.userId });
  if (!stats) {
    stats = new UserPracticeStats({
      userId: actor.userId,
      displayName: actor.name,
      email: actor.email,
    });
  } else {
    const nextName = actor.name || "";
    if (nextName && nextName.toLowerCase() !== "student") {
      stats.displayName = nextName;
    } else if (!stats.displayName) {
      stats.displayName = nextName || "Student";
    }
    stats.email = actor.email || stats.email;
  }

  if (stats.dailyPeriodKey !== dayKey) {
    stats.dailyPeriodKey = dayKey;
    stats.dailyPoints = 0;
  }
  if (stats.weeklyPeriodKey !== weekKey) {
    stats.weeklyPeriodKey = weekKey;
    stats.weeklyPoints = 0;
  }

  const delta = Math.max(0, Number(newScore) - Number(previousScore || 0));
  if (delta > 0) {
    stats.pointsTotal = (stats.pointsTotal || 0) + delta;
    if (challenge.kind === "daily") {
      stats.dailyPoints = (stats.dailyPoints || 0) + delta;
      stats.weeklyPoints = (stats.weeklyPoints || 0) + delta;
    } else if (challenge.kind === "weekly") {
      stats.weeklyPoints = (stats.weeklyPoints || 0) + delta;
    }
  }

  if (Number(newScore) > 0 && Number(previousScore || 0) <= 0) {
    stats.solvesTotal = (stats.solvesTotal || 0) + 1;
  }

  // Streak on daily challenge with score > 0
  if (challenge.kind === "daily" && Number(newScore) > 0) {
    const last = stats.lastSolveDayKey || "";
    if (last !== dayKey) {
      if (last && last === prevIstDayKey(dayKey)) {
        stats.currentStreak = (stats.currentStreak || 0) + 1;
      } else {
        stats.currentStreak = 1;
      }
      stats.lastSolveDayKey = dayKey;
      stats.longestStreak = Math.max(stats.longestStreak || 0, stats.currentStreak || 0);
    }
  }

  await stats.save();
  return stats;
}

export async function submitChallengeSolution(input = {}) {
  const actor = actorFromUser(input.user);
  const challengeId = toSafeString(input.challengeId);
  const questionId = toSafeString(input.questionId);
  const code = toSafeString(input.code);
  const language = assertChallengeLanguage(input.language || CHALLENGE_LANGUAGE);
  if (!code) throw appError("Code is required", "CODE_REQUIRED");

  await ensureAttemptIndexes();

  const { challenge, problem, question } = await loadChallengeProblem(challengeId, questionId);
  const existing = await PracticeChallengeAttempt.findOne({
    challengeId: challenge._id,
    questionId,
    userId: actor.userId,
    status: "submitted",
  })
    .sort({ submittedAt: 1 })
    .lean();
  if (existing) {
    throw appError(
      "This problem is already submitted. Only the first submitted solution is counted.",
      "ALREADY_SUBMITTED",
      409
    );
  }

  const cases = allCases(question.testCases);
  if (cases.length === 0) throw appError("No test cases for this problem", "NO_TESTS");

  const started = Date.now();
  const execution = await executeCode({
    language,
    code,
    testCases: cases,
    functionSignature: question.dsaMetadata?.functionSignature || "",
  });
  const timeMs = Date.now() - started;
  const score = scoreFromExecution(execution);
  const awardedPoints = awardedPointsFromScore(score, problem);

  const attempt = await PracticeChallengeAttempt.create({
    challengeId: challenge._id,
    questionId,
    userId: actor.userId,
    language,
    code,
    score,
    awardedPoints,
    weightedPassRate: Number(execution.weightedPassRate) || 0,
    passedVisible: Number(execution.visiblePassedCount) || 0,
    passedHidden: Number(execution.hiddenPassedCount) || 0,
    totalVisible: (execution.results || []).filter((r) => r?.isHidden !== true).length,
    totalHidden: (execution.results || []).filter((r) => r?.isHidden === true).length,
    status: "submitted",
    timeMs,
    executionStatus: String(execution.status || ""),
    submittedAt: new Date(),
  });

  await updateUserStatsAfterSubmit({
    actor,
    challenge,
    questionId,
    newScore: awardedPoints,
    previousScore: 0,
  });
  await invalidatePracticeBoardCache();

  const resultRows = Array.isArray(execution.results) ? execution.results : [];
  const publicResults = resultRows.map((r) => {
    if (normalizeIsHidden(r?.isHidden)) {
      return { passed: r.passed, isHidden: true };
    }
    return {
      passed: r.passed,
      isHidden: false,
      input: r.input,
      expectedOutput: r.expectedOutput,
      actualOutput: r.actualOutput,
      error: r.error,
    };
  });
  const hiddenTestResults = buildHiddenTestResultsFromRows(resultRows);
  const failedTests = buildFailedVisibleTestsFromRows(resultRows);
  const visibleTotalCount = resultRows.filter((r) => normalizeIsHidden(r?.isHidden) !== true).length;
  const hiddenTotalCount = resultRows.filter((r) => normalizeIsHidden(r?.isHidden) === true).length;

  return {
    success: true,
    mode: "submit",
    language,
    /** Awarded challenge points for this first (and only) submission. */
    score: awardedPoints,
    passScore: score,
    maxPoints: problemMaxPoints(problem),
    bestScore: awardedPoints,
    attemptId: String(attempt._id),
    improved: awardedPoints > 0,
    keptBest: false,
    submitted: true,
    execution: {
      status: execution.status,
      passedCount: execution.passedCount,
      failedCount: execution.failedCount,
      totalCount: resultRows.length,
      visiblePassedCount: execution.visiblePassedCount,
      visibleTotalCount,
      hiddenPassedCount: execution.hiddenPassedCount,
      hiddenTotalCount,
      weightedPassRate: execution.weightedPassRate,
      results: publicResults,
      /** Same shape as mock-interview post-submit: pass/fail per hidden case, details only on failures. */
      hiddenTestResults,
      failedTests,
      error: execution.error || "",
      executionTime: execution.executionTime,
      userDebugOutput:
        typeof execution.userDebugOutput === "string" ? execution.userDebugOutput : "",
    },
    challenge: await enrichChallengeForUser(challenge, actor.userId),
  };
}

function problemPointsLookup(challenges) {
  const map = new Map();
  for (const ch of challenges || []) {
    for (const p of ch.problems || []) {
      map.set(`${String(ch._id)}:${String(p.questionId)}`, p);
    }
  }
  return map;
}

function awardedForAttempt(attempt, problem) {
  const stored = Number(attempt?.awardedPoints);
  if (attempt && attempt.awardedPoints != null && Number.isFinite(stored)) {
    return Math.max(0, stored);
  }
  return awardedPointsFromScore(attempt?.score, problem);
}

/** First submission per user/problem, scored against the problem's assigned points. */
async function firstSubmissionPointsByUser(challenges, { limit = BOARD_TOP_N } = {}) {
  const ids = (challenges || []).map((c) => c._id).filter(Boolean);
  if (ids.length === 0) return [];
  const lookup = problemPointsLookup(challenges);
  const attempts = await PracticeChallengeAttempt.find({
    challengeId: { $in: ids },
    status: "submitted",
  })
    .sort({ submittedAt: 1, createdAt: 1 })
    .select("userId challengeId questionId score awardedPoints submittedAt createdAt")
    .lean();

  const seen = new Set();
  const totals = new Map();
  for (const attempt of attempts) {
    const key = `${attempt.userId}:${String(attempt.challengeId)}:${String(attempt.questionId)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const problem = lookup.get(`${String(attempt.challengeId)}:${String(attempt.questionId)}`);
    const pts = awardedForAttempt(attempt, problem);
    totals.set(attempt.userId, (totals.get(attempt.userId) || 0) + pts);
  }

  return [...totals.entries()]
    .map(([userId, points]) => ({ userId, points }))
    .sort((a, b) => b.points - a.points)
    .slice(0, Math.max(1, Number(limit) || BOARD_TOP_N));
}

async function periodPointsForBoard(period) {
  const dayKey = istDayKey();
  const weekKey = istWeekKey();
  if (period === "daily") {
    const daily = await PracticeChallenge.findOne({ kind: "daily", periodKey: dayKey }).lean();
    if (!daily) return { periodKey: dayKey, rows: [] };
    const rows = await firstSubmissionPointsByUser([daily]);
    return { periodKey: dayKey, rows };
  }
  if (period === "weekly") {
    const weekWindow = istWeekWindow(weekKey);
    const challenges = await PracticeChallenge.find({
      $or: [
        { kind: "weekly", periodKey: weekKey },
        {
          kind: "daily",
          opensAt: { $gte: weekWindow.opensAt, $lte: weekWindow.closesAt },
        },
      ],
    })
      .select("_id problems")
      .lean();
    if (challenges.length === 0) return { periodKey: weekKey, rows: [] };
    const rows = await firstSubmissionPointsByUser(challenges);
    return { periodKey: weekKey, rows };
  }

  const challengeIds = await PracticeChallengeAttempt.distinct("challengeId", {
    status: "submitted",
  });
  const challenges = challengeIds.length
    ? await PracticeChallenge.find({ _id: { $in: challengeIds } })
        .select("_id problems")
        .lean()
    : [];
  const pointRows = await firstSubmissionPointsByUser(challenges, { limit: BOARD_TOP_N });
  const stats = await UserPracticeStats.find({
    userId: { $in: pointRows.map((r) => r.userId) },
  })
    .select("userId displayName email currentStreak solvesTotal")
    .lean();
  const statsMap = new Map(stats.map((s) => [s.userId, s]));
  return {
    periodKey: "all",
    rows: pointRows.map((r) => {
      const s = statsMap.get(r.userId);
      return {
        userId: r.userId,
        points: r.points,
        displayName: s?.displayName,
        email: s?.email,
        currentStreak: s?.currentStreak,
        solvesTotal: s?.solvesTotal,
      };
    }),
  };
}

function isBlankOrGenericName(name) {
  const n = toSafeString(name);
  return !n || n.toLowerCase() === "student";
}

async function attachDisplayNames(rows) {
  const allIds = [...new Set(rows.map((r) => r.userId).filter(Boolean))];
  if (allIds.length === 0) return rows;

  const needUserLookup = rows.some((r) => isBlankOrGenericName(r.displayName));
  const [stats, users] = await Promise.all([
    UserPracticeStats.find({ userId: { $in: allIds } })
      .select("userId displayName email currentStreak solvesTotal")
      .lean(),
    needUserLookup
      ? User1.find({ googleId: { $in: allIds } })
          .select("googleId username email")
          .lean()
      : Promise.resolve([]),
  ]);

  const statsMap = new Map(stats.map((s) => [s.userId, s]));
  const userById = new Map(users.map((u) => [String(u.googleId), u]));

  return rows.map((r) => {
    const s = statsMap.get(r.userId);
    const u = userById.get(r.userId);
    const fromUser =
      toSafeString(u?.username) ||
      (toSafeString(u?.email).includes("@") ? String(u.email).split("@")[0] : "");
    const fromStats = toSafeString(s?.displayName);
    let displayName = toSafeString(r.displayName);
    if (isBlankOrGenericName(displayName)) displayName = fromStats;
    if (isBlankOrGenericName(displayName)) displayName = fromUser;
    if (isBlankOrGenericName(displayName)) displayName = "Student";

    return {
      ...r,
      displayName,
      email: r.email || s?.email || u?.email || "",
      currentStreak: r.currentStreak ?? s?.currentStreak ?? 0,
      solvesTotal: r.solvesTotal ?? s?.solvesTotal ?? 0,
    };
  });
}

export async function getPracticeLeaderboard(input = {}) {
  actorFromUser(input.user);
  const period = ["daily", "weekly", "all"].includes(input.period) ? input.period : "weekly";
  const { periodKey, rows: rawRows } = await periodPointsForBoard(period);
  const cacheKey = boardCacheKey(period, periodKey);
  const cached = await getJSON(cacheKey);
  if (cached?.entries) return cached;

  const named = await attachDisplayNames(rawRows);
  const entries = named.map((r, i) => ({
    rank: i + 1,
    userId: r.userId,
    displayName: r.displayName || "Student",
    points: r.points || 0,
    currentStreak: r.currentStreak || 0,
    solvesTotal: r.solvesTotal || 0,
  }));

  const payload = {
    success: true,
    period,
    periodKey,
    entries,
    updatedAt: new Date().toISOString(),
  };
  await setJSON(cacheKey, payload, BOARD_CACHE_TTL_SEC);
  return payload;
}

export async function getMyPracticeRank(input = {}) {
  const actor = actorFromUser(input.user);
  const period = ["daily", "weekly", "all"].includes(input.period) ? input.period : "weekly";
  const board = await getPracticeLeaderboard({ user: input.user, period });
  const mine = (board.entries || []).find((e) => e.userId === actor.userId);

  let points = mine?.points || 0;
  let rank = mine?.rank || null;

  if (!mine) {
    const { rows } = await periodPointsForBoard(period);
    const row = rows.find((r) => r.userId === actor.userId);
    points = row?.points || 0;
    if (points > 0) {
      const idx = rows.findIndex((r) => r.userId === actor.userId);
      rank = idx >= 0 ? idx + 1 : null;
    }
  }

  const stats = await UserPracticeStats.findOne({ userId: actor.userId }).lean();
  const totalPlayers =
    period === "all"
      ? await UserPracticeStats.countDocuments({ pointsTotal: { $gt: 0 } })
      : Math.max(board.entries?.length || 0, rank || 0);

  let percentile = null;
  if (rank && totalPlayers > 0) {
    percentile = Math.max(0, Math.round((1 - (rank - 1) / totalPlayers) * 100));
  }

  return {
    success: true,
    period,
    periodKey: board.periodKey,
    me: {
      userId: actor.userId,
      displayName: stats?.displayName || actor.name,
      points,
      rank,
      percentile,
      currentStreak: stats?.currentStreak || 0,
      longestStreak: stats?.longestStreak || 0,
      solvesTotal: stats?.solvesTotal || 0,
    },
  };
}

/**
 * Past daily/weekly submissions for the signed-in user.
 * Only the first submitted solution is counted for each problem.
 * @param {{ user: object, kind?: string, limit?: number }} input
 */
export async function getMyPracticeHistory(input = {}) {
  const actor = actorFromUser(input.user);
  await ensureAttemptIndexes();

  const kind = ["daily", "weekly"].includes(String(input.kind || "").toLowerCase())
    ? String(input.kind).toLowerCase()
    : "";
  const limit = Math.min(40, Math.max(1, Number(input.limit) || 20));

  const attempts = await PracticeChallengeAttempt.find({
    userId: actor.userId,
    status: "submitted",
  })
    .sort({ submittedAt: 1, createdAt: 1 })
    .lean();

  if (attempts.length === 0) {
    return { success: true, kind: kind || "all", entries: [] };
  }

  const challengeIds = [
    ...new Map(attempts.map((a) => [String(a.challengeId), a.challengeId])).values(),
  ];
  const challengeFilter = { _id: { $in: challengeIds } };
  if (kind) challengeFilter.kind = kind;

  const challenges = await PracticeChallenge.find(challengeFilter).lean();
  const challengeMap = new Map(challenges.map((c) => [String(c._id), c]));

  const byChallenge = new Map();
  for (const attempt of attempts) {
    const cid = String(attempt.challengeId);
    const ch = challengeMap.get(cid);
    if (!ch) continue;

    if (!byChallenge.has(cid)) {
      byChallenge.set(cid, {
        challengeId: cid,
        kind: ch.kind,
        periodKey: ch.periodKey,
        opensAt: ch.opensAt,
        closesAt: ch.closesAt,
        problemMap: new Map(),
      });
    }

    const entry = byChallenge.get(cid);
    const qid = String(attempt.questionId);
    if (!entry.problemMap.has(qid)) {
      const meta = (ch.problems || []).find((p) => p.questionId === attempt.questionId);
      entry.problemMap.set(qid, {
        questionId: attempt.questionId,
        title: meta?.title || attempt.questionId,
        difficulty: meta?.difficulty || "",
        points: problemMaxPoints(meta || { points: 100 }),
        meta: meta || { points: 100 },
        submissions: [],
      });
    }

    const problemEntry = entry.problemMap.get(qid);
    problemEntry.submissions.push({
      attemptId: String(attempt._id),
      language: attempt.language || "python",
      code: attempt.code || "",
      passScore: attempt.score ?? 0,
      score: awardedForAttempt(attempt, problemEntry.meta),
      awardedPoints: awardedForAttempt(attempt, problemEntry.meta),
      submittedAt: attempt.submittedAt || attempt.updatedAt || null,
      weightedPassRate: attempt.weightedPassRate ?? null,
      passedVisible: attempt.passedVisible ?? 0,
      passedHidden: attempt.passedHidden ?? 0,
      totalVisible: attempt.totalVisible ?? 0,
      totalHidden: attempt.totalHidden ?? 0,
    });
  }

  const entries = [...byChallenge.values()]
    .map((entry) => {
      const problems = [...entry.problemMap.values()].map((p) => {
        const submissions = [...p.submissions].sort(
          (a, b) => new Date(a.submittedAt || 0) - new Date(b.submittedAt || 0)
        );
        const first = submissions[0] || null;
        const counted = first
          ? [{ ...first, counted: true }]
          : [];
        const bestScore = Number(first?.awardedPoints) || 0;
        return {
          questionId: p.questionId,
          title: p.title,
          difficulty: p.difficulty,
          points: p.points,
          bestScore,
          submissionCount: counted.length,
          submissions: counted,
        };
      });
      problems.sort((a, b) => {
        const at = a.submissions[0]?.submittedAt || 0;
        const bt = b.submissions[0]?.submittedAt || 0;
        return new Date(bt) - new Date(at);
      });
      return {
        challengeId: entry.challengeId,
        kind: entry.kind,
        periodKey: entry.periodKey,
        opensAt: entry.opensAt,
        closesAt: entry.closesAt,
        problems,
        myPoints: problems.reduce((sum, p) => sum + (Number(p.bestScore) || 0), 0),
      };
    })
    .sort((a, b) => new Date(b.closesAt || 0) - new Date(a.closesAt || 0))
    .slice(0, limit);

  return { success: true, kind: kind || "all", entries };
}
