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
  ONLINE_TEST_DURATION_MINUTES,
  ONLINE_TEST_MAX_QUESTIONS,
  ONLINE_TEST_MIN_QUESTIONS,
} from "../models/OnlineTest.js";
import OnlineTestQuestion from "../models/OnlineTestQuestion.js";
import OnlineTestAttempt, { VIOLATION_TYPES } from "../models/OnlineTestAttempt.js";

export const ONLINE_TEST_CONSENT_VERSION = "2026-12-v2";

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

function testWindowState(test, now = new Date()) {
  if (test.status !== "published") return "unavailable";
  if (now < test.opensAt) return "upcoming";
  if (now >= test.closesAt) return "closed";
  return "open";
}

function questionCount(test) {
  return Array.isArray(test.questionIds) ? test.questionIds.length : 0;
}

// ---------------------------------------------------------------------------
// Grading / finalization
// ---------------------------------------------------------------------------

async function gradeAnswers(attempt) {
  const ids = attempt.questionOrder.map((q) => q.questionId);
  const questions = await OnlineTestQuestion.find({ _id: { $in: ids } })
    .select({ correctOptionIds: 1 })
    .lean();
  const correctById = new Map(questions.map((q) => [String(q._id), q.correctOptionIds || []]));
  let score = 0;
  for (const answer of attempt.answers) {
    const correct = correctById.get(String(answer.questionId));
    const selected = answer.selectedOptionIds || [];
    if (correct && selected.length && sameIdSet(selected, correct)) score += 1;
  }
  return score;
}

/**
 * Locks the attempt (no more answer saves) and then scores it.
 * Safe to call concurrently: only the first caller flips status.
 */
async function finalizeAttempt(attemptId, reason, now = new Date()) {
  const current = await OnlineTestAttempt.findById(attemptId).select({ deadlineAt: 1, status: 1 }).lean();
  if (!current) return null;
  if (current.status === "submitted") return OnlineTestAttempt.findById(attemptId);

  const submittedAt = now > current.deadlineAt ? current.deadlineAt : now;
  const locked = await OnlineTestAttempt.findOneAndUpdate(
    { _id: attemptId, status: "in_progress" },
    { $set: { status: "submitted", submittedAt, submitReason: reason } },
    { new: true }
  );
  if (!locked) return OnlineTestAttempt.findById(attemptId);

  const score = await gradeAnswers(locked);
  const timeTakenSeconds = Math.max(
    0,
    Math.round((submittedAt.getTime() - new Date(locked.startedAt).getTime()) / 1000)
  );
  return OnlineTestAttempt.findByIdAndUpdate(
    attemptId,
    { $set: { score, timeTakenSeconds } },
    { new: true }
  );
}

async function finalizeIfExpired(attempt, now = new Date()) {
  if (attempt && attempt.status === "in_progress" && now >= new Date(attempt.deadlineAt)) {
    return finalizeAttempt(attempt._id, "time_up", now);
  }
  return attempt;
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
    await finalizeAttempt(row._id, "time_up", now);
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
    durationMinutes: test.durationMinutes,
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
    .select({ testId: 1, status: 1, startedAt: 1, deadlineAt: 1, submittedAt: 1 })
    .lean();
  const attemptedIds = attempts.map((a) => a.testId);
  const tests = await OnlineTest.find({
    $or: [
      { status: "published", closesAt: { $gt: now } },
      { _id: { $in: attemptedIds } },
    ],
  })
    .sort({ opensAt: 1 })
    .lean();
  const attemptByTest = new Map(attempts.map((a) => [String(a.testId), a]));
  return tests.map((t) => studentTestCard(t, attemptByTest.get(String(t._id)), now));
}

async function loadVisibleTest(testId) {
  const test = await OnlineTest.findById(toObjectId(testId, "test id")).lean();
  if (!test || test.status === "draft") {
    throw appError("Test not found.", "TEST_NOT_FOUND", 404);
  }
  return test;
}

export async function getTestForStudent(user, testId) {
  const actor = actorFromUser(user);
  const test = await loadVisibleTest(testId);
  let attempt = await OnlineTestAttempt.findOne({ testId: test._id, userId: actor.userId });
  attempt = await finalizeIfExpired(attempt);
  return {
    test: studentTestCard(test, attempt, new Date()),
    profile: { name: actor.name, email: actor.email },
    consent: { version: ONLINE_TEST_CONSENT_VERSION, items: consentItemsFor(test) },
  };
}

export async function startAttempt(user, testId, body = {}, meta = {}) {
  const actor = actorFromUser(user);
  const test = await loadVisibleTest(testId);
  const now = new Date();

  const existing = await OnlineTestAttempt.findOne({ testId: test._id, userId: actor.userId })
    .select({ status: 1, deadlineAt: 1 })
    .lean();
  if (existing) {
    const settled = await finalizeIfExpired(existing, now);
    if (settled.status === "submitted") {
      throw appError("You have already submitted this test.", "ALREADY_SUBMITTED", 409);
    }
    return { resumed: true };
  }

  const state = testWindowState(test, now);
  if (state === "upcoming") throw appError("This test has not opened yet.", "TEST_NOT_OPEN", 409);
  if (state !== "open") throw appError("This test is closed.", "TEST_CLOSED", 409);

  const name = str(body.name);
  if (name.length < 2) throw appError("Please enter your full name.", "INVALID_NAME");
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

  const questions = await OnlineTestQuestion.find({ _id: { $in: test.questionIds } })
    .select({ options: 1, correctOptionIds: 1 })
    .lean();
  if (questions.length !== questionCount(test)) {
    throw appError("This test is not ready yet. Please contact the organisers.", "TEST_INCOMPLETE", 409);
  }

  const order = shuffled(questions).map((q) => ({
    questionId: q._id,
    optionOrder: shuffled(q.options.map((o) => o.id)),
    multipleCorrect: (q.correctOptionIds || []).length > 1,
  }));

  try {
    await OnlineTestAttempt.create({
      testId: test._id,
      userId: actor.userId,
      email: actor.email,
      nameEntered: name.slice(0, 120),
      institutionCode: test.accessCode,
      institutionName: test.institutionName,
      consent: {
        accepted: true,
        acceptedAt: now,
        version: ONLINE_TEST_CONSENT_VERSION,
        items: consentItems.map((item) => ({ ...item, accepted: true })),
      },
      startedAt: now,
      deadlineAt: new Date(now.getTime() + test.durationMinutes * 60 * 1000),
      questionOrder: order,
      answers: order.map((q) => ({ questionId: q.questionId })),
      totalQuestions: order.length,
      userAgent: str(meta.userAgent).slice(0, 400),
    });
  } catch (err) {
    if (err?.code === 11000) return { resumed: true };
    throw err;
  }
  return { resumed: false };
}

async function loadOwnAttempt(actor, testId) {
  const attempt = await OnlineTestAttempt.findOne({
    testId: toObjectId(testId, "test id"),
    userId: actor.userId,
  });
  if (!attempt) throw appError("You have not started this test.", "ATTEMPT_NOT_FOUND", 404);
  return attempt;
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
  const test = await loadVisibleTest(testId);
  let attempt = await loadOwnAttempt(actor, testId);
  attempt = await finalizeIfExpired(attempt);
  if (attempt.status === "submitted") {
    return { test: { id: String(test._id), title: test.title }, attempt: closedAttemptResponse(attempt) };
  }

  const ids = attempt.questionOrder.map((q) => q.questionId);
  const questions = await OnlineTestQuestion.find({ _id: { $in: ids } })
    .select({ text: 1, options: 1 })
    .lean();
  const byId = new Map(questions.map((q) => [String(q._id), q]));

  const items = attempt.questionOrder.map((entry) => {
    const q = byId.get(String(entry.questionId));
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
      questions: items,
      answers,
    },
  };
}

export async function saveAnswer(user, testId, questionIdRaw, body = {}) {
  const actor = actorFromUser(user);
  const questionId = toObjectId(questionIdRaw, "question id");
  const attempt = await loadOwnAttempt(actor, testId);
  const now = new Date();
  const settled = await finalizeIfExpired(attempt, now);
  if (settled.status === "submitted") {
    throw appError("This test has already been submitted.", "ATTEMPT_CLOSED", 409);
  }

  const entry = attempt.questionOrder.find((q) => String(q.questionId) === String(questionId));
  if (!entry) throw appError("Question is not part of this test.", "QUESTION_NOT_IN_TEST", 400);

  const set = { "answers.$.updatedAt": now };
  if (body.selectedOptionIds !== undefined) {
    const selected = [...new Set((body.selectedOptionIds || []).map((id) => str(String(id))))];
    const allowed = new Set(entry.optionOrder);
    if (!selected.every((id) => allowed.has(id))) {
      throw appError("Invalid option selected.", "INVALID_OPTION", 400);
    }
    if (!entry.multipleCorrect && selected.length > 1) {
      throw appError("Only one option can be selected for this question.", "SINGLE_CHOICE", 400);
    }
    set["answers.$.selectedOptionIds"] = selected;
    set["answers.$.visited"] = true;
  }
  if (body.markedForReview !== undefined) set["answers.$.markedForReview"] = body.markedForReview === true;
  if (body.visited === true) set["answers.$.visited"] = true;

  const result = await OnlineTestAttempt.updateOne(
    {
      _id: attempt._id,
      status: "in_progress",
      deadlineAt: { $gt: now },
      "answers.questionId": questionId,
    },
    { $set: set }
  );
  if (!result.matchedCount) {
    throw appError("This test has already been submitted.", "ATTEMPT_CLOSED", 409);
  }
  return { saved: true, savedAt: now };
}

export async function recordViolation(user, testId, body = {}) {
  const actor = actorFromUser(user);
  const type = str(body.type);
  if (!VIOLATION_TYPES.includes(type)) throw appError("Invalid violation type.", "INVALID_VIOLATION");
  const test = await loadVisibleTest(testId);
  const attempt = await loadOwnAttempt(actor, testId);
  const now = new Date();
  const settled = await finalizeIfExpired(attempt, now);
  if (settled.status === "submitted") {
    return {
      violationCount: settled.violationCount,
      maxViolations: test.maxViolations,
      submitted: true,
      submitReason: settled.submitReason,
    };
  }

  const updated = await OnlineTestAttempt.findOneAndUpdate(
    { _id: attempt._id, status: "in_progress" },
    {
      $push: { violations: { type, at: now, detail: str(body.detail).slice(0, 200) } },
      $inc: { violationCount: 1 },
    },
    { new: true }
  );
  if (!updated) {
    return { violationCount: attempt.violationCount, maxViolations: test.maxViolations, submitted: true };
  }
  if (updated.violationCount >= test.maxViolations) {
    const done = await finalizeAttempt(updated._id, "violations", now);
    return {
      violationCount: updated.violationCount,
      maxViolations: test.maxViolations,
      submitted: true,
      submitReason: done?.submitReason || "violations",
    };
  }
  return { violationCount: updated.violationCount, maxViolations: test.maxViolations, submitted: false };
}

export async function submitAttempt(user, testId) {
  const actor = actorFromUser(user);
  const attempt = await loadOwnAttempt(actor, testId);
  const now = new Date();
  const reason = now >= new Date(attempt.deadlineAt) ? "time_up" : "manual";
  const done = await finalizeAttempt(attempt._id, reason, now);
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
        updatedAt: { $max: "$updatedAt" },
      },
    },
    { $sort: { _id: 1 } },
  ]);
  return rows.map((r) => ({
    bankTag: r._id,
    count: r.count,
    multipleCorrectCount: r.multipleCorrectCount,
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
  const pool = await OnlineTestQuestion.find({ bankTag, isActive: true }).select({ _id: 1 }).lean();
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
      questionIds: shuffled(pool).slice(0, wanted).map((q) => q._id),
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
  if (body.maxViolations !== undefined) test.maxViolations = Number(body.maxViolations);
  if (body.status !== undefined) test.status = body.status;
  await test.save();
  return adminTestRow(test.toObject());
}

/** Permanently removes a test and every attempt made on it. Questions stay in their bank. */
export async function deleteTest(id) {
  const testId = toObjectId(id, "test id");
  const test = await OnlineTest.findById(testId).select({ _id: 1 }).lean();
  if (!test) throw appError("Test not found.", "TEST_NOT_FOUND", 404);
  const { deletedCount: attemptsDeleted } = await OnlineTestAttempt.deleteMany({ testId });
  await OnlineTest.deleteOne({ _id: testId });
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
