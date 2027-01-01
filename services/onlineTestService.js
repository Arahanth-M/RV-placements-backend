/**
 * Online MCQ hiring tests: students take timed tests from /general Student Corner;
 * only platform admins can see scores, rank attempts, and shortlist candidates.
 *
 * Reads/writes only the online_test_* collections.
 */
import crypto from "crypto";
import mongoose from "mongoose";
import OnlineTest, {
  ACCESS_CODE_RE,
  ONLINE_TEST_DEFAULT_MAX_VIOLATIONS,
  ONLINE_TEST_DISCONNECT_GRACE_MS,
  ONLINE_TEST_DURATION_MINUTES,
  ONLINE_TEST_LAST_START_LEAD_MINUTES,
  ONLINE_TEST_MAX_QUESTIONS,
  ONLINE_TEST_MIN_PYTHON_QUESTIONS,
  ONLINE_TEST_MIN_QUESTIONS,
  ONLINE_TEST_PYTHON_TOPIC,
} from "../models/OnlineTest.js";
import OnlineTestQuestion from "../models/OnlineTestQuestion.js";
import OnlineTestAttempt, { VIOLATION_TYPES } from "../models/OnlineTestAttempt.js";

export const ONLINE_TEST_CONSENT_VERSION = "2027-01-v2";
export { ONLINE_TEST_DISCONNECT_GRACE_MS, ONLINE_TEST_LAST_START_LEAD_MINUTES };

/**
 * The declaration checklist a student must tick in full before starting.
 * The exact wording shown is stored on the attempt, so change the version when it changes.
 */
export function consentItemsFor(test) {
  const limit = test?.maxViolations ?? ONLINE_TEST_DEFAULT_MAX_VIOLATIONS;
  return [
    {
      id: "own_work",
      text:
        "The details above are correct, and I will attempt this test on my own, without help from any " +
        "person, website, or AI tool.",
    },
    {
      id: "laptop_only",
      text:
        "I will take this test only on a laptop, preferably in Safari or Chrome. I understand that " +
        "mobile phones, tablets, and iPads are not allowed, and attempts from those devices will not " +
        "be considered for evaluation.",
    },
    {
      id: "fullscreen",
      text: "I will stay in full-screen mode for the whole test.",
    },
    {
      id: "no_switching",
      text:
        "I will not switch tabs, windows, or applications, or minimise the browser. I understand that each " +
        `time I do, a violation is recorded, and the test is submitted automatically after ${limit} violations.`,
    },
    {
      id: "stay_on_test",
      text:
        "I will stay on the test page with a working internet connection. If I leave, close, or refresh the page, " +
        "or if I stay disconnected for more than 30 seconds, the test is submitted automatically and I cannot resume it.",
    },
    {
      id: "admin_review",
      text: "I agree that the platform admins can see my submitted answers, my score, and my violation log.",
    },
    {
      id: "recruitment",
      text:
        "I agree that my results can be used to shortlist me for recruitment and can be shared with the " +
        "hiring team.",
    },
  ];
}

function appError(message, code, status = 400) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

function str(value) {
  return typeof value === "string" ? value.trim() : "";
}

function toObjectId(raw, label = "id") {
  const value = str(String(raw ?? ""));
  if (!mongoose.Types.ObjectId.isValid(value)) {
    throw appError(`Invalid ${label}.`, "INVALID_ID", 400);
  }
  return new mongoose.Types.ObjectId(value);
}

function actorFromUser(user = {}) {
  const userId = str(user.userId);
  const email = str(user.email).toLowerCase();
  if (!userId || !email) throw appError("You must log in!", "UNAUTHORIZED", 401);
  return { userId, email, name: str(user.username) || email.split("@")[0] };
}

function shuffled(items) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function sameIdSet(a = [], b = []) {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((id) => set.has(id));
}

function isPythonQuestion(question) {
  return String(question?.topic || "").trim().toLowerCase() === ONLINE_TEST_PYTHON_TOPIC;
}

/**
 * Picks the frozen question IDs for a new hiring test.
 * Banks with Python questions always contribute at least 10 of them.
 */
export function drawHiringTestQuestionIds(pool, wanted) {
  const python = pool.filter(isPythonQuestion);
  if (python.length === 0) {
    return shuffled(pool).slice(0, wanted).map((q) => q._id);
  }
  if (python.length < ONLINE_TEST_MIN_PYTHON_QUESTIONS) {
    throw appError(
      `This bank has only ${python.length} active Python questions; ${ONLINE_TEST_MIN_PYTHON_QUESTIONS} needed.`,
      "PYTHON_BANK_TOO_SMALL"
    );
  }
  const pickedPython = shuffled(python).slice(0, ONLINE_TEST_MIN_PYTHON_QUESTIONS);
  const pickedIds = new Set(pickedPython.map((q) => String(q._id)));
  const rest = pool.filter((q) => !pickedIds.has(String(q._id)));
  const remaining = wanted - ONLINE_TEST_MIN_PYTHON_QUESTIONS;
  if (rest.length < remaining) {
    throw appError(
      `Bank has only ${pool.length} active questions; ${wanted} needed.`,
      "BANK_TOO_SMALL"
    );
  }
  return shuffled([...pickedPython, ...shuffled(rest).slice(0, remaining)]).map((q) => q._id);
}

export function lastStartAt(test) {
  return new Date(new Date(test.closesAt).getTime() - ONLINE_TEST_LAST_START_LEAD_MINUTES * 60 * 1000);
}

function assertWindowLongEnough(opensAt, closesAt) {
  if (closesAt.getTime() - opensAt.getTime() <= ONLINE_TEST_LAST_START_LEAD_MINUTES * 60 * 1000) {
    throw appError(
      `The test window must be longer than ${ONLINE_TEST_LAST_START_LEAD_MINUTES} minutes so students have time to start.`,
      "INVALID_WINDOW"
    );
  }
}

function testWindowState(test, now = new Date()) {
  if (test.status !== "published") return "unavailable";
  if (now < test.opensAt) return "upcoming";
  if (now > lastStartAt(test)) return "closed";
  return "open";
}

function questionCount(test) {
  return Array.isArray(test.questionIds) ? test.questionIds.length : 0;
}

// ---------------------------------------------------------------------------
// Test + question cache
// ---------------------------------------------------------------------------

/**
 * Per-process cache of a test and its questions (including correct answers, which
 * never leave the server). Admin edits clear the entry; the TTL bounds staleness
 * for changes made elsewhere (other instances, import scripts).
 */
const BUNDLE_TTL_MS = 60 * 1000;
const BUNDLE_CACHE_MAX = 200;
const bundleCache = new Map();

async function loadTestBundle(id) {
  const test = await OnlineTest.findById(id).lean();
  if (!test) return { test: null, questionsById: new Map() };
  const questions = await OnlineTestQuestion.find({ _id: { $in: test.questionIds } })
    .select({ text: 1, options: 1, correctOptionIds: 1 })
    .lean();
  return { test, questionsById: new Map(questions.map((q) => [String(q._id), q])) };
}

function pruneBundleCache(now) {
  if (bundleCache.size < BUNDLE_CACHE_MAX) return;
  for (const [key, entry] of bundleCache) {
    if (entry.expiresAt <= now) bundleCache.delete(key);
  }
}

/** Callers must treat the returned test and questions as read-only. */
function getTestBundle(testId) {
  const key = String(testId);
  const now = Date.now();
  const hit = bundleCache.get(key);
  if (hit && hit.expiresAt > now) return hit.promise;

  pruneBundleCache(now);
  const promise = loadTestBundle(key).then(
    (bundle) => {
      // Unknown ids are not cached, so random ids cannot grow the map.
      if (!bundle.test && bundleCache.get(key)?.promise === promise) bundleCache.delete(key);
      return bundle;
    },
    (err) => {
      if (bundleCache.get(key)?.promise === promise) bundleCache.delete(key);
      throw err;
    }
  );
  bundleCache.set(key, { promise, expiresAt: now + BUNDLE_TTL_MS });
  return promise;
}

function forgetTestBundle(testId) {
  bundleCache.delete(String(testId));
}

// ---------------------------------------------------------------------------
// Grading / finalization
// ---------------------------------------------------------------------------

/** Fields needed to grade an attempt and answer the student after it closes. */
const FINALIZE_FIELDS = {
  testId: 1,
  status: 1,
  startedAt: 1,
  deadlineAt: 1,
  submittedAt: 1,
  submitReason: 1,
  lastSeenAt: 1,
  answers: 1,
  violationCount: 1,
  score: 1,
  timeTakenSeconds: 1,
};

function gradeAnswers(answers, questionsById) {
  let score = 0;
  for (const answer of answers || []) {
    const correct = questionsById.get(String(answer.questionId))?.correctOptionIds;
    const selected = answer.selectedOptionIds || [];
    if (correct?.length && selected.length && sameIdSet(selected, correct)) score += 1;
  }
  return score;
}

async function scoreAttempt(attempt) {
  const { questionsById } = await getTestBundle(attempt.testId);
  const score = gradeAnswers(attempt.answers, questionsById);
  const timeTakenSeconds = Math.max(
    0,
    Math.round((new Date(attempt.submittedAt).getTime() - new Date(attempt.startedAt).getTime()) / 1000)
  );
  await OnlineTestAttempt.updateOne({ _id: attempt._id }, { $set: { score, timeTakenSeconds } });
  return { ...attempt, score, timeTakenSeconds };
}

/**
 * Locks the attempt (no more answer saves), then scores the answers returned by the lock.
 * Safe to call concurrently: only the first caller flips status.
 * `reason: "auto"` picks "time_up" or "manual" from the deadline.
 */
async function finalizeAttempt(filter, reason, now = new Date()) {
  const submitReason =
    reason === "auto"
      ? { $cond: [{ $gte: [now, "$deadlineAt"] }, "time_up", "manual"] }
      : { $literal: reason };
  const locked = await OnlineTestAttempt.findOneAndUpdate(
    { ...filter, status: "in_progress" },
    [{ $set: { status: "submitted", submittedAt: { $min: [now, "$deadlineAt"] }, submitReason } }],
    { new: true, projection: FINALIZE_FIELDS }
  ).lean();
  if (!locked) return OnlineTestAttempt.findOne(filter).select(FINALIZE_FIELDS).lean();
  return scoreAttempt(locked);
}

async function finalizeIfExpired(attempt, now = new Date()) {
  if (attempt && attempt.status === "in_progress" && now >= new Date(attempt.deadlineAt)) {
    return finalizeAttempt({ _id: attempt._id }, "time_up", now);
  }
  return attempt;
}

function isDisconnected(attempt, now = new Date()) {
  if (!attempt?.lastSeenAt) return false;
  return now.getTime() - new Date(attempt.lastSeenAt).getTime() > ONLINE_TEST_DISCONNECT_GRACE_MS;
}

async function finalizeIfDisconnected(attempt, now = new Date()) {
  if (attempt && attempt.status === "in_progress" && isDisconnected(attempt, now)) {
    return finalizeAttempt({ _id: attempt._id }, "disconnected", now);
  }
  return attempt;
}

async function settleOpenAttempt(attempt, now = new Date()) {
  const afterExpiry = await finalizeIfExpired(attempt, now);
  return finalizeIfDisconnected(afterExpiry, now);
}

async function touchLastSeen(attemptId, now = new Date()) {
  await OnlineTestAttempt.updateOne(
    { _id: attemptId, status: "in_progress" },
    { $set: { lastSeenAt: now } }
  );
}

async function finalizeExpiredAttemptsForTest(testId, now = new Date()) {
  const expired = await OnlineTestAttempt.find({
    testId,
    status: "in_progress",
    deadlineAt: { $lte: now },
  })
    .select({ _id: 1 })
    .lean();
  for (const row of expired) {
    await finalizeAttempt({ _id: row._id }, "time_up", now);
  }
  const staleBefore = new Date(now.getTime() - ONLINE_TEST_DISCONNECT_GRACE_MS);
  const disconnected = await OnlineTestAttempt.find({
    testId,
    status: "in_progress",
    lastSeenAt: { $ne: null, $lte: staleBefore },
  })
    .select({ _id: 1 })
    .lean();
  for (const row of disconnected) {
    await finalizeAttempt({ _id: row._id }, "disconnected", now);
  }
  // Locked but never scored (e.g. the process stopped between the two writes).
  const unscored = await OnlineTestAttempt.find({ testId, status: "submitted", score: null })
    .select(FINALIZE_FIELDS)
    .lean();
  for (const attempt of unscored) {
    await scoreAttempt(attempt);
  }
}

// ---------------------------------------------------------------------------
// Student
// ---------------------------------------------------------------------------

function attemptSummary(attempt) {
  if (!attempt) return null;
  return {
    status: attempt.status,
    startedAt: attempt.startedAt,
    deadlineAt: attempt.deadlineAt,
    submittedAt: attempt.submittedAt,
    submitReason: attempt.submitReason || null,
    reviewUnlocked: Boolean(attempt.reviewUnlockedAt),
  };
}

function studentTestCard(test, attempt, now) {
  return {
    id: String(test._id),
    title: test.title,
    description: test.description || "",
    institutionName: test.institutionName || "",
    opensAt: test.opensAt,
    closesAt: test.closesAt,
    lastStartAt: lastStartAt(test),
    durationMinutes: test.durationMinutes,
    disconnectGraceSeconds: Math.round(ONLINE_TEST_DISCONNECT_GRACE_MS / 1000),
    questionCount: questionCount(test),
    maxViolations: test.maxViolations,
    windowState: testWindowState(test, now),
    attempt: attemptSummary(attempt),
  };
}

export async function listTestsForStudent(user) {
  const actor = actorFromUser(user);
  const now = new Date();
  const attempts = await OnlineTestAttempt.find({ userId: actor.userId })
    .select({
      testId: 1,
      status: 1,
      startedAt: 1,
      deadlineAt: 1,
      submittedAt: 1,
      lastSeenAt: 1,
      submitReason: 1,
      reviewUnlockedAt: 1,
    })
    .lean();
  const settledAttempts = [];
  for (const attempt of attempts) {
    settledAttempts.push(await settleOpenAttempt(attempt, now));
  }
  const attemptedIds = settledAttempts.map((a) => a.testId);
  const tests = await OnlineTest.find({
    $or: [
      { status: "published", closesAt: { $gt: now } },
      { _id: { $in: attemptedIds } },
    ],
  })
    .sort({ opensAt: 1 })
    .lean();
  const attemptByTest = new Map(settledAttempts.map((a) => [String(a.testId), a]));
  return tests.map((t) => studentTestCard(t, attemptByTest.get(String(t._id)), now));
}

async function loadTestBundleOr404(testId) {
  const bundle = await getTestBundle(toObjectId(testId, "test id"));
  if (!bundle.test) throw appError("Test not found.", "TEST_NOT_FOUND", 404);
  return bundle;
}

async function loadVisibleTest(testId) {
  const bundle = await loadTestBundleOr404(testId);
  if (bundle.test.status === "draft") throw appError("Test not found.", "TEST_NOT_FOUND", 404);
  return bundle;
}

export async function getTestForStudent(user, testId) {
  const actor = actorFromUser(user);
  const { test } = await loadVisibleTest(testId);
  let attempt = await OnlineTestAttempt.findOne({ testId: test._id, userId: actor.userId })
    .select({
      status: 1,
      startedAt: 1,
      deadlineAt: 1,
      submittedAt: 1,
      lastSeenAt: 1,
      submitReason: 1,
      reviewUnlockedAt: 1,
    })
    .lean();
  attempt = await settleOpenAttempt(attempt);
  return {
    test: studentTestCard(test, attempt, new Date()),
    profile: { name: actor.name, email: actor.email },
    consent: { version: ONLINE_TEST_CONSENT_VERSION, items: consentItemsFor(test) },
  };
}

/** `{ resumed: true }` for an open attempt, throws if it is submitted, null if there is none. */
async function resumeExistingAttempt(test, actor, now) {
  const existing = await OnlineTestAttempt.findOne({ testId: test._id, userId: actor.userId })
    .select({ status: 1, deadlineAt: 1, lastSeenAt: 1, submittedAt: 1, submitReason: 1 })
    .lean();
  if (!existing) return null;
  const settled = await settleOpenAttempt(existing, now);
  if (settled.status === "submitted") {
    throw appError("You have already submitted this test.", "ALREADY_SUBMITTED", 409);
  }
  return { resumed: true };
}

export async function startAttempt(user, testId, body = {}, meta = {}) {
  const actor = actorFromUser(user);
  const { test, questionsById } = await loadVisibleTest(testId);
  const now = new Date();

  let order;
  try {
    order = validatedStartOrder(test, questionsById, body, now);
  } catch (err) {
    // A student who already has an attempt resumes it even if the window has since closed.
    const resumed = await resumeExistingAttempt(test, actor, now);
    if (resumed) return resumed;
    throw err;
  }

  try {
    await OnlineTestAttempt.create({
      testId: test._id,
      userId: actor.userId,
      email: actor.email,
      nameEntered: str(body.name).slice(0, 120),
      institutionCode: test.accessCode,
      institutionName: test.institutionName,
      consent: {
        accepted: true,
        acceptedAt: now,
        version: ONLINE_TEST_CONSENT_VERSION,
        items: consentItemsFor(test).map((item) => ({ ...item, accepted: true })),
      },
      startedAt: now,
      deadlineAt: new Date(now.getTime() + test.durationMinutes * 60 * 1000),
      lastSeenAt: now,
      questionOrder: order,
      answers: order.map((q) => ({ questionId: q.questionId })),
      totalQuestions: order.length,
      userAgent: str(meta.userAgent).slice(0, 400),
    });
  } catch (err) {
    if (err?.code !== 11000) throw err;
    const resumed = await resumeExistingAttempt(test, actor, now);
    if (resumed) return resumed;
    throw err;
  }
  return { resumed: false };
}

/** Checks the start form and returns this student's shuffled question/option order. */
function validatedStartOrder(test, questionsById, body, now) {
  const state = testWindowState(test, now);
  if (state === "upcoming") throw appError("This test has not opened yet.", "TEST_NOT_OPEN", 409);
  if (state !== "open") {
    throw appError(
      "This test is closed for new starts. Students can start only until 30 minutes before the close time.",
      "TEST_CLOSED",
      409
    );
  }

  if (str(body.name).length < 2) throw appError("Please enter your full name.", "INVALID_NAME");
  const code = str(body.institutionCode);
  if (!ACCESS_CODE_RE.test(code)) {
    throw appError("Institution code must be exactly 6 digits.", "INVALID_INSTITUTION_CODE");
  }
  if (str(body.consentVersion) !== ONLINE_TEST_CONSENT_VERSION) {
    throw appError("The declaration has changed. Reload the page and try again.", "CONSENT_OUTDATED", 409);
  }
  const consentItems = consentItemsFor(test);
  const ticked = new Set(Array.isArray(body.consentItemIds) ? body.consentItemIds.map((id) => str(id)) : []);
  if (body.consentAccepted !== true || !consentItems.every((item) => ticked.has(item.id))) {
    throw appError("Tick every item in the declaration to start the test.", "CONSENT_REQUIRED");
  }
  if (!test.accessCode || code !== test.accessCode) {
    throw appError(
      "This code is not valid for this test. Check with your placement office.",
      "WRONG_INSTITUTION_CODE",
      400
    );
  }

  const questions = (test.questionIds || [])
    .map((id) => questionsById.get(String(id)))
    .filter(Boolean);
  if (questions.length !== questionCount(test)) {
    throw appError("This test is not ready yet. Please contact the organisers.", "TEST_INCOMPLETE", 409);
  }

  return shuffled(questions).map((q) => ({
    questionId: q._id,
    optionOrder: shuffled(q.options.map((o) => o.id)),
    multipleCorrect: (q.correctOptionIds || []).length > 1,
  }));
}

async function loadOwnAttempt(actor, testId, select) {
  let query = OnlineTestAttempt.findOne({
    testId: toObjectId(testId, "test id"),
    userId: actor.userId,
  });
  if (select) query = query.select(select);
  const attempt = await query.lean();
  if (!attempt) throw appError("You have not started this test.", "ATTEMPT_NOT_FOUND", 404);
  return attempt;
}

/**
 * Explains why a conditional write on an attempt matched nothing:
 * 404 if there is no attempt, otherwise the attempt is closed (finalized here if time ran out).
 */
async function closedAttemptState(actor, testId, now) {
  const attempt = await loadOwnAttempt(actor, testId, FINALIZE_FIELDS);
  return settleOpenAttempt(attempt, now);
}

function closedAttemptResponse(attempt) {
  return {
    status: "submitted",
    submittedAt: attempt.submittedAt,
    submitReason: attempt.submitReason,
  };
}

export async function getAttemptView(user, testId) {
  const actor = actorFromUser(user);
  const { test, questionsById } = await loadVisibleTest(testId);
  let attempt = await loadOwnAttempt(actor, testId, { violations: 0, consent: 0 });
  attempt = await settleOpenAttempt(attempt);
  if (attempt.status === "submitted") {
    return { test: { id: String(test._id), title: test.title }, attempt: closedAttemptResponse(attempt) };
  }
  await touchLastSeen(attempt._id);

  const items = attempt.questionOrder.map((entry) => {
    const q = questionsById.get(String(entry.questionId));
    const optionById = new Map((q?.options || []).map((o) => [o.id, o.text]));
    return {
      questionId: String(entry.questionId),
      text: q?.text || "",
      multipleCorrect: entry.multipleCorrect === true,
      options: entry.optionOrder
        .filter((id) => optionById.has(id))
        .map((id) => ({ id, text: optionById.get(id) })),
    };
  });
  const answers = attempt.answers.map((a) => ({
    questionId: String(a.questionId),
    selectedOptionIds: a.selectedOptionIds || [],
    visited: a.visited === true,
    markedForReview: a.markedForReview === true,
  }));

  return {
    test: { id: String(test._id), title: test.title },
    attempt: {
      status: attempt.status,
      nameEntered: attempt.nameEntered,
      email: attempt.email,
      institutionName: attempt.institutionName,
      startedAt: attempt.startedAt,
      deadlineAt: attempt.deadlineAt,
      serverNow: new Date(),
      violationCount: attempt.violationCount,
      maxViolations: test.maxViolations,
      disconnectGraceSeconds: Math.round(ONLINE_TEST_DISCONNECT_GRACE_MS / 1000),
      questions: items,
      answers,
    },
  };
}

export async function heartbeatAttempt(user, testId) {
  const actor = actorFromUser(user);
  const now = new Date();
  let attempt = await OnlineTestAttempt.findOne({
    testId: toObjectId(testId, "test id"),
    userId: actor.userId,
  })
    .select({ status: 1, deadlineAt: 1, lastSeenAt: 1, submittedAt: 1, submitReason: 1 })
    .lean();
  if (!attempt) throw appError("You have not started this test.", "ATTEMPT_NOT_FOUND", 404);
  attempt = await settleOpenAttempt(attempt, now);
  if (attempt.status === "submitted") return closedAttemptResponse(attempt);
  await touchLastSeen(attempt._id, now);
  return { status: "in_progress", lastSeenAt: now };
}

/**
 * One conditional write per save. Options are checked against the cached question;
 * the write itself only matches an open attempt that is still before its deadline.
 */
export async function saveAnswer(user, testId, questionIdRaw, body = {}) {
  const actor = actorFromUser(user);
  const questionId = toObjectId(questionIdRaw, "question id");
  const { test, questionsById } = await loadTestBundleOr404(testId);
  const question = questionsById.get(String(questionId));
  if (!question) {
    throw appError("Question is not part of this test.", "QUESTION_NOT_IN_TEST", 400);
  }
  const now = new Date();
  const open = await OnlineTestAttempt.findOne({ testId: test._id, userId: actor.userId })
    .select({ status: 1, deadlineAt: 1, lastSeenAt: 1, submittedAt: 1, submitReason: 1 })
    .lean();
  if (!open) throw appError("You have not started this test.", "ATTEMPT_NOT_FOUND", 404);
  const settled = await settleOpenAttempt(open, now);
  if (settled.status === "submitted") {
    throw appError("This test has already been submitted.", "ATTEMPT_CLOSED", 409);
  }

  const set = { "answers.$.updatedAt": now };
  if (body.selectedOptionIds !== undefined) {
    const selected = [...new Set((body.selectedOptionIds || []).map((id) => str(String(id))))];
    const allowed = new Set((question.options || []).map((o) => o.id));
    if (!selected.every((id) => allowed.has(id))) {
      throw appError("Invalid option selected.", "INVALID_OPTION", 400);
    }
    if ((question.correctOptionIds || []).length <= 1 && selected.length > 1) {
      throw appError("Only one option can be selected for this question.", "SINGLE_CHOICE", 400);
    }
    set["answers.$.selectedOptionIds"] = selected;
    set["answers.$.visited"] = true;
  }
  if (body.markedForReview !== undefined) set["answers.$.markedForReview"] = body.markedForReview === true;
  if (body.visited === true) set["answers.$.visited"] = true;

  const result = await OnlineTestAttempt.updateOne(
    {
      testId: test._id,
      userId: actor.userId,
      status: "in_progress",
      deadlineAt: { $gt: now },
      "answers.questionId": questionId,
    },
    { $set: set }
  );
  if (!result.matchedCount) {
    await closedAttemptState(actor, testId, now);
    throw appError("This test has already been submitted.", "ATTEMPT_CLOSED", 409);
  }
  await touchLastSeen(settled._id, now);
  return { saved: true, savedAt: now };
}

export async function recordViolation(user, testId, body = {}) {
  const actor = actorFromUser(user);
  const type = str(body.type);
  if (!VIOLATION_TYPES.includes(type)) throw appError("Invalid violation type.", "INVALID_VIOLATION");
  const { test } = await loadVisibleTest(testId);
  const now = new Date();
  const open = await OnlineTestAttempt.findOne({ testId: test._id, userId: actor.userId })
    .select({ status: 1, deadlineAt: 1, lastSeenAt: 1, submittedAt: 1, submitReason: 1, violationCount: 1 })
    .lean();
  if (open) {
    const settled = await settleOpenAttempt(open, now);
    if (settled.status === "submitted") {
      return {
        violationCount: settled.violationCount,
        maxViolations: test.maxViolations,
        submitted: true,
        submitReason: settled.submitReason,
      };
    }
  }

  const updated = await OnlineTestAttempt.findOneAndUpdate(
    { testId: test._id, userId: actor.userId, status: "in_progress", deadlineAt: { $gt: now } },
    {
      $push: { violations: { type, at: now, detail: str(body.detail).slice(0, 200) } },
      $inc: { violationCount: 1 },
    },
    { new: true, projection: { _id: 1, violationCount: 1 } }
  ).lean();
  if (!updated) {
    const settled = await closedAttemptState(actor, testId, now);
    return {
      violationCount: settled.violationCount,
      maxViolations: test.maxViolations,
      submitted: true,
      submitReason: settled.submitReason,
    };
  }
  if (updated.violationCount >= test.maxViolations) {
    const done = await finalizeAttempt({ _id: updated._id }, "violations", now);
    return {
      violationCount: updated.violationCount,
      maxViolations: test.maxViolations,
      submitted: true,
      submitReason: done?.submitReason || "violations",
    };
  }
  return { violationCount: updated.violationCount, maxViolations: test.maxViolations, submitted: false };
}

function studentReviewOffer() {
  return {
    compareAtInr: 129,
    payableInr: 49,
    taxInclusive: true,
    offerLabel: "New Year offer",
  };
}

export async function getStudentReview(user, testId) {
  const actor = actorFromUser(user);
  const { test } = await loadVisibleTest(testId);
  let attempt = await OnlineTestAttempt.findOne({ testId: test._id, userId: actor.userId }).lean();
  if (!attempt) throw appError("You have not started this test.", "ATTEMPT_NOT_FOUND", 404);
  attempt = await settleOpenAttempt(attempt);
  if (attempt.status !== "submitted") {
    throw appError("Submit the test before viewing the score and explanations.", "ATTEMPT_OPEN", 409);
  }
  const offer = studentReviewOffer();
  if (!attempt.reviewUnlockedAt) {
    return {
      unlocked: false,
      offer,
      test: { id: String(test._id), title: test.title },
    };
  }

  const ids = attempt.questionOrder.map((q) => q.questionId);
  const questions = await OnlineTestQuestion.find({ _id: { $in: ids } })
    .select({ text: 1, options: 1, correctOptionIds: 1, explanation: 1 })
    .lean();
  const byId = new Map(questions.map((q) => [String(q._id), q]));
  const answerById = new Map(attempt.answers.map((a) => [String(a.questionId), a]));
  const review = attempt.questionOrder.map((entry, index) => {
    const q = byId.get(String(entry.questionId)) || {};
    const answer = answerById.get(String(entry.questionId)) || {};
    const selected = answer.selectedOptionIds || [];
    const correct = q.correctOptionIds || [];
    const optionById = new Map((q.options || []).map((o) => [o.id, o]));
    return {
      number: index + 1,
      questionId: String(entry.questionId),
      text: q.text || "(question removed)",
      multipleCorrect: entry.multipleCorrect === true,
      options: (entry.optionOrder || [])
        .filter((id) => optionById.has(id))
        .map((id) => ({ id, text: optionById.get(id).text })),
      selectedOptionIds: selected,
      correctOptionIds: correct,
      isCorrect: selected.length > 0 && sameIdSet(selected, correct),
      explanation: String(q.explanation || "").trim(),
    };
  });

  return {
    unlocked: true,
    offer,
    test: { id: String(test._id), title: test.title },
    score: attempt.score,
    totalQuestions: attempt.totalQuestions,
    timeTakenSeconds: attempt.timeTakenSeconds,
    review,
  };
}

export async function submitAttempt(user, testId, body = {}) {
  const actor = actorFromUser(user);
  const filter = { testId: toObjectId(testId, "test id"), userId: actor.userId };
  const reason = str(body.reason) === "left" ? "left" : "auto";
  const done = await finalizeAttempt(filter, reason, new Date());
  if (!done) throw appError("You have not started this test.", "ATTEMPT_NOT_FOUND", 404);
  return closedAttemptResponse(done);
}

// ---------------------------------------------------------------------------
// Platform admin
// ---------------------------------------------------------------------------

function normalizeInstitutionName(raw) {
  return str(raw).replace(/\s+/g, " ");
}

/** Names already used on earlier tests, for autocomplete in the create form. */
export async function listInstitutionNames() {
  const names = await OnlineTest.distinct("institutionName");
  return names.filter(Boolean).sort((a, b) => a.localeCompare(b));
}

async function generateAccessCode() {
  for (let i = 0; i < 25; i += 1) {
    const code = String(crypto.randomInt(100000, 1000000));
    const taken = await OnlineTest.exists({ accessCode: code });
    if (!taken) return code;
  }
  throw appError("Could not generate a unique code. Try again.", "CODE_GENERATION_FAILED", 500);
}

export async function listQuestionBanks() {
  const rows = await OnlineTestQuestion.aggregate([
    { $match: { isActive: true } },
    {
      $group: {
        _id: "$bankTag",
        count: { $sum: 1 },
        multipleCorrectCount: {
          $sum: { $cond: [{ $gt: [{ $size: "$correctOptionIds" }, 1] }, 1, 0] },
        },
        pythonCount: {
          $sum: { $cond: [{ $eq: ["$topic", ONLINE_TEST_PYTHON_TOPIC] }, 1, 0] },
        },
        updatedAt: { $max: "$updatedAt" },
      },
    },
    { $sort: { _id: 1 } },
  ]);
  return rows.map((r) => ({
    bankTag: r._id,
    count: r.count,
    multipleCorrectCount: r.multipleCorrectCount,
    pythonCount: r.pythonCount || 0,
    updatedAt: r.updatedAt,
  }));
}

function adminTestRow(test, counts = {}) {
  return {
    id: String(test._id),
    title: test.title,
    description: test.description || "",
    institutionName: test.institutionName || "",
    accessCode: test.accessCode || "",
    opensAt: test.opensAt,
    closesAt: test.closesAt,
    lastStartAt: lastStartAt(test),
    durationMinutes: test.durationMinutes,
    bankTag: test.bankTag || "",
    questionCount: questionCount(test),
    maxViolations: test.maxViolations,
    status: test.status,
    windowState: testWindowState(test),
    attemptCount: counts.total || 0,
    submittedCount: counts.submitted || 0,
    createdAt: test.createdAt,
  };
}

export async function listTestsForAdmin() {
  const tests = await OnlineTest.find({}).sort({ opensAt: -1 }).lean();
  const counts = await OnlineTestAttempt.aggregate([
    { $group: { _id: { testId: "$testId", status: "$status" }, n: { $sum: 1 } } },
  ]);
  const byTest = new Map();
  for (const row of counts) {
    const key = String(row._id.testId);
    const entry = byTest.get(key) || { total: 0, submitted: 0 };
    entry.total += row.n;
    if (row._id.status === "submitted") entry.submitted += row.n;
    byTest.set(key, entry);
  }
  return tests.map((t) => adminTestRow(t, byTest.get(String(t._id))));
}

function parseDate(raw, label) {
  const d = new Date(raw);
  if (raw == null || raw === "" || Number.isNaN(d.getTime())) {
    throw appError(`${label} is not a valid date.`, "INVALID_DATE");
  }
  return d;
}

export async function createTest(body = {}, adminEmail = "") {
  const title = str(body.title);
  if (title.length < 3) throw appError("Title is required.", "INVALID_TITLE");
  const opensAt = parseDate(body.opensAt, "Open time");
  const closesAt = parseDate(body.closesAt, "Close time");
  if (closesAt <= opensAt) throw appError("Close time must be after open time.", "INVALID_WINDOW");
  assertWindowLongEnough(opensAt, closesAt);

  const institutionName = normalizeInstitutionName(body.institutionName);
  if (institutionName.length < 2) {
    throw appError("Institution name is required.", "INVALID_INSTITUTION_NAME");
  }
  let accessCode = str(body.accessCode);
  if (accessCode && !ACCESS_CODE_RE.test(accessCode)) {
    throw appError("Institution code must be exactly 6 digits.", "INVALID_INSTITUTION_CODE");
  }
  if (accessCode && (await OnlineTest.exists({ accessCode }))) {
    throw appError("That code is already used by another test.", "CODE_TAKEN", 409);
  }

  const bankTag = str(body.bankTag).toLowerCase();
  if (!bankTag) throw appError("Choose a question bank.", "INVALID_BANK");
  const pool = await OnlineTestQuestion.find({ bankTag, isActive: true }).select({ _id: 1, topic: 1 }).lean();
  const wanted = body.questionCount != null
    ? Number(body.questionCount)
    : Math.min(ONLINE_TEST_MAX_QUESTIONS, pool.length);
  if (!Number.isInteger(wanted) || wanted < ONLINE_TEST_MIN_QUESTIONS || wanted > ONLINE_TEST_MAX_QUESTIONS) {
    throw appError(
      `Number of questions must be between ${ONLINE_TEST_MIN_QUESTIONS} and ${ONLINE_TEST_MAX_QUESTIONS}.`,
      "INVALID_QUESTION_COUNT"
    );
  }
  if (pool.length < wanted) {
    throw appError(
      `Bank "${bankTag}" has only ${pool.length} active questions; ${wanted} needed.`,
      "BANK_TOO_SMALL"
    );
  }

  const maxViolations =
    body.maxViolations != null ? Number(body.maxViolations) : ONLINE_TEST_DEFAULT_MAX_VIOLATIONS;
  const status = body.status === "published" ? "published" : "draft";
  if (!accessCode) accessCode = await generateAccessCode();
  try {
    const doc = await OnlineTest.create({
      title,
      description: str(body.description),
      institutionName,
      accessCode,
      opensAt,
      closesAt,
      durationMinutes: ONLINE_TEST_DURATION_MINUTES,
      bankTag,
      questionIds: drawHiringTestQuestionIds(pool, wanted),
      maxViolations,
      status,
      createdByEmail: str(adminEmail),
    });
    return adminTestRow(doc.toObject());
  } catch (err) {
    if (err?.code === 11000) throw appError("That code is already used by another test.", "CODE_TAKEN", 409);
    throw err;
  }
}

export async function updateTest(id, body = {}) {
  if (body.institutionName !== undefined || body.accessCode !== undefined) {
    throw appError(
      "The institution and its code cannot be changed after the test is created.",
      "INSTITUTION_LOCKED",
      400
    );
  }
  const test = await OnlineTest.findById(toObjectId(id, "test id"));
  if (!test) throw appError("Test not found.", "TEST_NOT_FOUND", 404);
  if (body.title !== undefined) {
    const title = str(body.title);
    if (title.length < 3) throw appError("Title is required.", "INVALID_TITLE");
    test.title = title;
  }
  if (body.description !== undefined) test.description = str(body.description);
  if (body.opensAt !== undefined) test.opensAt = parseDate(body.opensAt, "Open time");
  if (body.closesAt !== undefined) test.closesAt = parseDate(body.closesAt, "Close time");
  if (test.closesAt <= test.opensAt) {
    throw appError("Close time must be after open time.", "INVALID_WINDOW");
  }
  assertWindowLongEnough(test.opensAt, test.closesAt);
  if (body.maxViolations !== undefined) test.maxViolations = Number(body.maxViolations);
  if (body.status !== undefined) test.status = body.status;
  await test.save();
  forgetTestBundle(test._id);
  return adminTestRow(test.toObject());
}

/** Permanently removes a test and every attempt made on it. Questions stay in their bank. */
export async function deleteTest(id) {
  const testId = toObjectId(id, "test id");
  const test = await OnlineTest.findById(testId).select({ _id: 1 }).lean();
  if (!test) throw appError("Test not found.", "TEST_NOT_FOUND", 404);
  const { deletedCount: attemptsDeleted } = await OnlineTestAttempt.deleteMany({ testId });
  await OnlineTest.deleteOne({ _id: testId });
  forgetTestBundle(testId);
  return { deleted: true, attemptsDeleted };
}

function rankAttempts(submitted) {
  const sorted = [...submitted].sort((a, b) => {
    if ((b.score ?? 0) !== (a.score ?? 0)) return (b.score ?? 0) - (a.score ?? 0);
    if ((a.timeTakenSeconds ?? 0) !== (b.timeTakenSeconds ?? 0)) {
      return (a.timeTakenSeconds ?? 0) - (b.timeTakenSeconds ?? 0);
    }
    return new Date(a.submittedAt) - new Date(b.submittedAt);
  });
  const ranks = new Map();
  sorted.forEach((row, index) => {
    const prev = sorted[index - 1];
    const tied =
      prev && prev.score === row.score && prev.timeTakenSeconds === row.timeTakenSeconds;
    ranks.set(String(row._id), tied ? ranks.get(String(prev._id)) : index + 1);
  });
  return { sorted, ranks };
}

function resultRow(attempt, rank) {
  return {
    attemptId: String(attempt._id),
    rank: rank ?? null,
    name: attempt.nameEntered,
    email: attempt.email,
    institutionName: attempt.institutionName,
    institutionCode: attempt.institutionCode,
    status: attempt.status,
    score: attempt.score,
    totalQuestions: attempt.totalQuestions,
    timeTakenSeconds: attempt.timeTakenSeconds,
    startedAt: attempt.startedAt,
    deadlineAt: attempt.deadlineAt,
    submittedAt: attempt.submittedAt,
    submitReason: attempt.submitReason,
    violationCount: attempt.violationCount,
    isShortlisted: attempt.isShortlisted === true,
  };
}

export async function getTestResults(testId) {
  const test = await OnlineTest.findById(toObjectId(testId, "test id")).lean();
  if (!test) throw appError("Test not found.", "TEST_NOT_FOUND", 404);
  await finalizeExpiredAttemptsForTest(test._id);

  const attempts = await OnlineTestAttempt.find({ testId: test._id })
    .select({ questionOrder: 0, answers: 0, violations: 0 })
    .lean();
  const submitted = attempts.filter((a) => a.status === "submitted");
  const { sorted, ranks } = rankAttempts(submitted);
  const inProgress = attempts
    .filter((a) => a.status === "in_progress")
    .sort((a, b) => new Date(a.startedAt) - new Date(b.startedAt));

  return {
    test: adminTestRow(test, { total: attempts.length, submitted: submitted.length }),
    results: sorted.map((a) => resultRow(a, ranks.get(String(a._id)))),
    inProgress: inProgress.map((a) => resultRow(a, null)),
  };
}

export async function getAttemptDetail(testId, attemptId) {
  const attempt = await OnlineTestAttempt.findOne({
    _id: toObjectId(attemptId, "attempt id"),
    testId: toObjectId(testId, "test id"),
  }).lean();
  if (!attempt) throw appError("Attempt not found.", "ATTEMPT_NOT_FOUND", 404);

  const ids = attempt.questionOrder.map((q) => q.questionId);
  const questions = await OnlineTestQuestion.find({ _id: { $in: ids } }).lean();
  const byId = new Map(questions.map((q) => [String(q._id), q]));
  const answerById = new Map(attempt.answers.map((a) => [String(a.questionId), a]));

  const breakdown = attempt.questionOrder.map((entry, index) => {
    const q = byId.get(String(entry.questionId)) || {};
    const answer = answerById.get(String(entry.questionId)) || {};
    const selected = answer.selectedOptionIds || [];
    const correct = q.correctOptionIds || [];
    return {
      number: index + 1,
      questionId: String(entry.questionId),
      text: q.text || "(question removed)",
      options: q.options || [],
      correctOptionIds: correct,
      selectedOptionIds: selected,
      isCorrect: selected.length > 0 && sameIdSet(selected, correct),
      visited: answer.visited === true,
      markedForReview: answer.markedForReview === true,
    };
  });

  return {
    ...resultRow(attempt, null),
    consent: attempt.consent,
    userAgent: attempt.userAgent,
    violations: attempt.violations || [],
    breakdown,
  };
}

export async function setShortlisted(testId, attemptId, isShortlisted, adminEmail = "") {
  const flag = isShortlisted === true;
  const doc = await OnlineTestAttempt.findOneAndUpdate(
    { _id: toObjectId(attemptId, "attempt id"), testId: toObjectId(testId, "test id") },
    {
      $set: {
        isShortlisted: flag,
        shortlistedAt: flag ? new Date() : null,
        shortlistedByEmail: flag ? str(adminEmail) : "",
      },
    },
    { new: true }
  ).lean();
  if (!doc) throw appError("Attempt not found.", "ATTEMPT_NOT_FOUND", 404);
  return { attemptId: String(doc._id), isShortlisted: doc.isShortlisted };
}
