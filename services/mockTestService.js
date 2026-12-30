/**
 * Fixed CS mock tests for /general Student Corner. Each student gets a random
 * 30 questions from that mock's 40-question bank, may attempt once, and sees
 * score + review after submit.
 *
 * Reuses online_test_questions. Attempts live in mock_test_attempts.
 */
import crypto from "crypto";
import mongoose from "mongoose";
import MockTest, {
  MOCK_TEST_BANK_SIZE,
  MOCK_TEST_DEFAULT_MAX_VIOLATIONS,
  MOCK_TEST_DURATION_MINUTES,
  MOCK_TEST_QUESTIONS_PER_ATTEMPT,
} from "../models/MockTest.js";
import MockTestAttempt from "../models/MockTestAttempt.js";
import OnlineTestQuestion from "../models/OnlineTestQuestion.js";
import { VIOLATION_TYPES } from "../models/OnlineTestAttempt.js";
import { evaluateCsMockTestAccess } from "./billing/accessService.js";

export const MOCK_TEST_CONSENT_VERSION = "2026-12-mock-v1";
export const FREE_MOCK_TEST_SLUG = "mock-cs-1";

export const SEEDED_MOCK_TESTS = [
  {
    slug: "mock-cs-1",
    title: "Mock Test 1",
    description: "",
    bankTag: "mock-cs-1",
    sortOrder: 1,
  },
  {
    slug: "mock-cs-2",
    title: "Mock Test 2",
    description: "",
    bankTag: "mock-cs-2",
    sortOrder: 2,
  },
  {
    slug: "mock-cs-3",
    title: "Mock Test 3",
    description: "",
    bankTag: "mock-cs-3",
    sortOrder: 3,
  },
  {
    slug: "mock-cs-4",
    title: "Mock Test 4",
    description: "",
    bankTag: "mock-cs-4",
    sortOrder: 4,
  },
  {
    slug: "mock-cs-5",
    title: "Mock Test 5",
    description: "",
    bankTag: "mock-cs-5",
    sortOrder: 5,
  },
];

export function mockConsentItemsFor(test) {
  const limit = test?.maxViolations ?? MOCK_TEST_DEFAULT_MAX_VIOLATIONS;
  return [
    {
      id: "own_work",
      text:
        "The details above are correct, and I will attempt this mock test on my own, without help from any " +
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
      id: "practice_results",
      text:
        "I understand this is a practice mock. After I submit, I will see my score and a review of my answers.",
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

const SEEDED_SLUGS = new Set(SEEDED_MOCK_TESTS.map((seed) => seed.slug));

// Fixed mocks take their sizing from code, so documents stored with older
// values pick up the current settings without being rewritten.
function questionsPerAttempt(test) {
  if (SEEDED_SLUGS.has(test.slug)) return MOCK_TEST_QUESTIONS_PER_ATTEMPT;
  return test.questionsPerAttempt || MOCK_TEST_QUESTIONS_PER_ATTEMPT;
}

function requiredBankSize(test) {
  if (SEEDED_SLUGS.has(test.slug)) return MOCK_TEST_BANK_SIZE;
  return test.bankSize || MOCK_TEST_BANK_SIZE;
}

function durationMinutes(test) {
  if (SEEDED_SLUGS.has(test.slug)) return MOCK_TEST_DURATION_MINUTES;
  return test.durationMinutes || MOCK_TEST_DURATION_MINUTES;
}

/** Insert any missing fixed mocks. Existing documents are never modified. */
export async function ensureMockTests() {
  const existing = await MockTest.find({ slug: { $in: [...SEEDED_SLUGS] } })
    .select({ slug: 1 })
    .lean();
  const present = new Set(existing.map((doc) => doc.slug));
  for (const seed of SEEDED_MOCK_TESTS) {
    if (present.has(seed.slug)) continue;
    const now = new Date();
    try {
      await MockTest.updateOne(
        { slug: seed.slug },
        {
          $setOnInsert: {
            ...seed,
            durationMinutes: MOCK_TEST_DURATION_MINUTES,
            questionsPerAttempt: MOCK_TEST_QUESTIONS_PER_ATTEMPT,
            bankSize: MOCK_TEST_BANK_SIZE,
            maxViolations: MOCK_TEST_DEFAULT_MAX_VIOLATIONS,
            status: "published",
            createdAt: now,
            updatedAt: now,
          },
        },
        { upsert: true, timestamps: false }
      );
    } catch (err) {
      if (err?.code !== 11000) throw err;
    }
  }
}

async function bankCount(bankTag) {
  return OnlineTestQuestion.countDocuments({ bankTag, isActive: true });
}

async function loadBankQuestions(bankTag) {
  return OnlineTestQuestion.find({ bankTag, isActive: true })
    .select({ text: 1, options: 1, correctOptionIds: 1 })
    .lean();
}

async function questionsByIds(ids) {
  const questions = await OnlineTestQuestion.find({ _id: { $in: ids } })
    .select({ text: 1, options: 1, correctOptionIds: 1, explanation: 1 })
    .lean();
  return new Map(questions.map((q) => [String(q._id), q]));
}

const FINALIZE_FIELDS = {
  mockTestId: 1,
  status: 1,
  startedAt: 1,
  deadlineAt: 1,
  submittedAt: 1,
  submitReason: 1,
  answers: 1,
  questionOrder: 1,
  violationCount: 1,
  score: 1,
  totalQuestions: 1,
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
  const ids = (attempt.questionOrder || []).map((q) => q.questionId);
  const questionsById = await questionsByIds(ids);
  const score = gradeAnswers(attempt.answers, questionsById);
  const timeTakenSeconds = Math.max(
    0,
    Math.round((new Date(attempt.submittedAt).getTime() - new Date(attempt.startedAt).getTime()) / 1000)
  );
  await MockTestAttempt.updateOne({ _id: attempt._id }, { $set: { score, timeTakenSeconds } });
  return { ...attempt, score, timeTakenSeconds };
}

async function finalizeAttempt(filter, reason, now = new Date()) {
  const submitReason =
    reason === "auto"
      ? { $cond: [{ $gte: [now, "$deadlineAt"] }, "time_up", "manual"] }
      : { $literal: reason };
  const locked = await MockTestAttempt.findOneAndUpdate(
    { ...filter, status: "in_progress" },
    [{ $set: { status: "submitted", submittedAt: { $min: [now, "$deadlineAt"] }, submitReason } }],
    { new: true, projection: FINALIZE_FIELDS }
  ).lean();
  if (!locked) return MockTestAttempt.findOne(filter).select(FINALIZE_FIELDS).lean();
  return scoreAttempt(locked);
}

async function finalizeIfExpired(attempt, now = new Date()) {
  if (attempt && attempt.status === "in_progress" && now >= new Date(attempt.deadlineAt)) {
    return finalizeAttempt({ _id: attempt._id }, "time_up", now);
  }
  return attempt;
}

async function finalizeExpiredAttemptsForTest(mockTestId, now = new Date()) {
  const expired = await MockTestAttempt.find({
    mockTestId,
    status: "in_progress",
    deadlineAt: { $lte: now },
  })
    .select({ _id: 1 })
    .lean();
  for (const row of expired) {
    await finalizeAttempt({ _id: row._id }, "time_up", now);
  }
  const unscored = await MockTestAttempt.find({ mockTestId, status: "submitted", score: null })
    .select(FINALIZE_FIELDS)
    .lean();
  for (const attempt of unscored) {
    await scoreAttempt(attempt);
  }
}

function attemptSummary(attempt) {
  if (!attempt) return null;
  return {
    status: attempt.status,
    startedAt: attempt.startedAt,
    deadlineAt: attempt.deadlineAt,
    submittedAt: attempt.submittedAt,
  };
}

function isFreeMock(test) {
  return String(test?.slug || "") === FREE_MOCK_TEST_SLUG;
}

function studentMockCard(test, attempt, count, { locked = false } = {}) {
  const needed = requiredBankSize(test);
  return {
    id: String(test._id),
    slug: test.slug,
    title: test.title,
    description: test.description || "",
    durationMinutes: durationMinutes(test),
    questionCount: questionsPerAttempt(test),
    bankSize: needed,
    maxViolations: test.maxViolations,
    ready: count >= needed,
    windowState: test.status === "published" ? "open" : "unavailable",
    free: isFreeMock(test),
    locked: locked === true,
    attempt: attemptSummary(attempt),
  };
}

async function paidCsMockAccess(user) {
  const actor = actorFromUser(user);
  return evaluateCsMockTestAccess({ userId: actor.userId, user });
}

async function assertPaidMockAccess(user, test, existingAttempt) {
  if (isFreeMock(test) || existingAttempt) return;
  const access = await paidCsMockAccess(user);
  if (!access.allowed) throw access.error;
}

async function loadVisibleMock(testId) {
  await ensureMockTests();
  const test = await MockTest.findById(toObjectId(testId, "test id")).lean();
  if (!test || test.status !== "published") throw appError("Test not found.", "TEST_NOT_FOUND", 404);
  return test;
}

export async function listMocksForStudent(user) {
  const actor = actorFromUser(user);
  await ensureMockTests();
  const tests = await MockTest.find({ status: "published" }).sort({ sortOrder: 1, title: 1 }).lean();
  const attempts = await MockTestAttempt.find({
    userId: actor.userId,
    mockTestId: { $in: tests.map((t) => t._id) },
  })
    .select({ mockTestId: 1, status: 1, startedAt: 1, deadlineAt: 1, submittedAt: 1 })
    .lean();
  const attemptByTest = new Map(attempts.map((a) => [String(a.mockTestId), a]));
  const counts = await Promise.all(tests.map((t) => bankCount(t.bankTag)));
  const access = await paidCsMockAccess(user);
  return tests.map((t, i) => {
    const attempt = attemptByTest.get(String(t._id));
    const locked = !isFreeMock(t) && !attempt && !access.allowed;
    return studentMockCard(t, attempt, counts[i], { locked });
  });
}

export async function getMockForStudent(user, testId) {
  const actor = actorFromUser(user);
  const test = await loadVisibleMock(testId);
  let attempt = await MockTestAttempt.findOne({ mockTestId: test._id, userId: actor.userId })
    .select({ status: 1, startedAt: 1, deadlineAt: 1, submittedAt: 1, submitReason: 1 })
    .lean();
  attempt = await finalizeIfExpired(attempt);
  const count = await bankCount(test.bankTag);
  const access = await paidCsMockAccess(user);
  const locked = !isFreeMock(test) && !attempt && !access.allowed;
  return {
    test: studentMockCard(test, attempt, count, { locked }),
    profile: { name: actor.name, email: actor.email },
    consent: { version: MOCK_TEST_CONSENT_VERSION, items: mockConsentItemsFor(test) },
  };
}

async function resumeExistingAttempt(test, actor, now) {
  const existing = await MockTestAttempt.findOne({ mockTestId: test._id, userId: actor.userId })
    .select({ status: 1, deadlineAt: 1 })
    .lean();
  if (!existing) return null;
  const settled = await finalizeIfExpired(existing, now);
  if (settled.status === "submitted") {
    throw appError("You have already submitted this test.", "ALREADY_SUBMITTED", 409);
  }
  return { resumed: true };
}

function validatedStart(test, body, pool) {
  if (str(body.name).length < 2) throw appError("Please enter your full name.", "INVALID_NAME");
  if (str(body.consentVersion) !== MOCK_TEST_CONSENT_VERSION) {
    throw appError("The declaration has changed. Reload the page and try again.", "CONSENT_OUTDATED", 409);
  }
  const consentItems = mockConsentItemsFor(test);
  const ticked = new Set(Array.isArray(body.consentItemIds) ? body.consentItemIds.map((id) => str(id)) : []);
  if (body.consentAccepted !== true || !consentItems.every((item) => ticked.has(item.id))) {
    throw appError("Tick every item in the declaration to start the test.", "CONSENT_REQUIRED");
  }
  const needed = requiredBankSize(test);
  const take = questionsPerAttempt(test);
  if (pool.length < needed) {
    throw appError("This mock test is not ready yet. Please check back later.", "TEST_INCOMPLETE", 409);
  }
  return shuffled(pool)
    .slice(0, take)
    .map((q) => ({
      questionId: q._id,
      optionOrder: shuffled(q.options.map((o) => o.id)),
      multipleCorrect: (q.correctOptionIds || []).length > 1,
    }));
}

export async function startMockAttempt(user, testId, body = {}, meta = {}) {
  const actor = actorFromUser(user);
  const test = await loadVisibleMock(testId);
  const existing = await MockTestAttempt.findOne({ mockTestId: test._id, userId: actor.userId })
    .select({ _id: 1 })
    .lean();
  await assertPaidMockAccess(user, test, existing);
  const now = new Date();
  const pool = await loadBankQuestions(test.bankTag);

  let order;
  try {
    order = validatedStart(test, body, pool);
  } catch (err) {
    const resumed = await resumeExistingAttempt(test, actor, now);
    if (resumed) return resumed;
    throw err;
  }

  try {
    await MockTestAttempt.create({
      mockTestId: test._id,
      userId: actor.userId,
      email: actor.email,
      nameEntered: str(body.name).slice(0, 120),
      consent: {
        accepted: true,
        acceptedAt: now,
        version: MOCK_TEST_CONSENT_VERSION,
        items: mockConsentItemsFor(test).map((item) => ({ ...item, accepted: true })),
      },
      startedAt: now,
      deadlineAt: new Date(now.getTime() + durationMinutes(test) * 60 * 1000),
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

async function loadOwnAttempt(actor, testId, select) {
  let query = MockTestAttempt.findOne({
    mockTestId: toObjectId(testId, "test id"),
    userId: actor.userId,
  });
  if (select) query = query.select(select);
  const attempt = await query.lean();
  if (!attempt) throw appError("You have not started this test.", "ATTEMPT_NOT_FOUND", 404);
  return attempt;
}

async function closedAttemptState(actor, testId, now) {
  const attempt = await loadOwnAttempt(actor, testId, FINALIZE_FIELDS);
  return finalizeIfExpired(attempt, now);
}

function closedAttemptResponse(attempt) {
  return {
    status: "submitted",
    submittedAt: attempt.submittedAt,
    submitReason: attempt.submitReason,
    score: attempt.score,
    totalQuestions: attempt.totalQuestions,
    timeTakenSeconds: attempt.timeTakenSeconds,
  };
}

async function studentReview(attempt) {
  const ids = (attempt.questionOrder || []).map((q) => q.questionId);
  const questionsById = await questionsByIds(ids);
  const answerById = new Map((attempt.answers || []).map((a) => [String(a.questionId), a]));
  return (attempt.questionOrder || []).map((entry, index) => {
    const q = questionsById.get(String(entry.questionId)) || {};
    const optionById = new Map((q.options || []).map((o) => [o.id, o]));
    const answer = answerById.get(String(entry.questionId)) || {};
    const selected = answer.selectedOptionIds || [];
    const correct = q.correctOptionIds || [];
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
}

export async function getMockAttemptView(user, testId) {
  const actor = actorFromUser(user);
  const test = await loadVisibleMock(testId);
  const existing = await MockTestAttempt.findOne({ mockTestId: test._id, userId: actor.userId })
    .select({ _id: 1 })
    .lean();
  await assertPaidMockAccess(user, test, existing);
  let attempt = await loadOwnAttempt(actor, testId, { violations: 0, consent: 0 });
  attempt = await finalizeIfExpired(attempt);
  if (attempt.status === "submitted") {
    if (attempt.score == null) attempt = await scoreAttempt(attempt);
    return {
      test: { id: String(test._id), title: test.title },
      attempt: {
        ...closedAttemptResponse(attempt),
        review: await studentReview(attempt),
      },
    };
  }

  const questionsById = await questionsByIds(attempt.questionOrder.map((q) => q.questionId));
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
      institutionName: "Practice mock",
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

export async function saveMockAnswer(user, testId, questionIdRaw, body = {}) {
  const actor = actorFromUser(user);
  const questionId = toObjectId(questionIdRaw, "question id");
  const test = await loadVisibleMock(testId);
  const attempt = await loadOwnAttempt(actor, testId, { questionOrder: 1, status: 1, deadlineAt: 1 });
  await assertPaidMockAccess(user, test, attempt);
  const inAttempt = (attempt.questionOrder || []).some((q) => String(q.questionId) === String(questionId));
  if (!inAttempt) throw appError("Question is not part of this test.", "QUESTION_NOT_IN_TEST", 400);

  const question = await OnlineTestQuestion.findById(questionId)
    .select({ options: 1, correctOptionIds: 1 })
    .lean();
  if (!question) throw appError("Question is not part of this test.", "QUESTION_NOT_IN_TEST", 400);

  const now = new Date();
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

  const result = await MockTestAttempt.updateOne(
    {
      mockTestId: test._id,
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
  return { saved: true, savedAt: now };
}

export async function recordMockViolation(user, testId, body = {}) {
  const actor = actorFromUser(user);
  const type = str(body.type);
  if (!VIOLATION_TYPES.includes(type)) throw appError("Invalid violation type.", "INVALID_VIOLATION");
  const test = await loadVisibleMock(testId);
  const existing = await MockTestAttempt.findOne({ mockTestId: test._id, userId: actor.userId })
    .select({ _id: 1 })
    .lean();
  await assertPaidMockAccess(user, test, existing);
  const now = new Date();

  const updated = await MockTestAttempt.findOneAndUpdate(
    { mockTestId: test._id, userId: actor.userId, status: "in_progress", deadlineAt: { $gt: now } },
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

export async function submitMockAttempt(user, testId) {
  const actor = actorFromUser(user);
  const test = await loadVisibleMock(testId);
  const existing = await MockTestAttempt.findOne({ mockTestId: test._id, userId: actor.userId })
    .select({ _id: 1 })
    .lean();
  await assertPaidMockAccess(user, test, existing);
  const filter = { mockTestId: toObjectId(testId, "test id"), userId: actor.userId };
  const done = await finalizeAttempt(filter, "auto", new Date());
  if (!done) throw appError("You have not started this test.", "ATTEMPT_NOT_FOUND", 404);
  return closedAttemptResponse(done);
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
    status: attempt.status,
    score: attempt.score,
    totalQuestions: attempt.totalQuestions,
    timeTakenSeconds: attempt.timeTakenSeconds,
    startedAt: attempt.startedAt,
    deadlineAt: attempt.deadlineAt,
    submittedAt: attempt.submittedAt,
    submitReason: attempt.submitReason,
    violationCount: attempt.violationCount,
  };
}

function adminMockRow(test, counts = {}, bank = 0) {
  return {
    id: String(test._id),
    slug: test.slug,
    title: test.title,
    description: test.description || "",
    bankTag: test.bankTag,
    durationMinutes: durationMinutes(test),
    questionCount: questionsPerAttempt(test),
    bankSize: requiredBankSize(test),
    bankCount: bank,
    ready: bank >= requiredBankSize(test),
    maxViolations: test.maxViolations,
    status: test.status,
    attemptCount: counts.total || 0,
    submittedCount: counts.submitted || 0,
  };
}

export async function listMocksForAdmin() {
  await ensureMockTests();
  const tests = await MockTest.find({}).sort({ sortOrder: 1 }).lean();
  const counts = await MockTestAttempt.aggregate([
    { $group: { _id: { mockTestId: "$mockTestId", status: "$status" }, n: { $sum: 1 } } },
  ]);
  const byTest = new Map();
  for (const row of counts) {
    const key = String(row._id.mockTestId);
    const entry = byTest.get(key) || { total: 0, submitted: 0 };
    entry.total += row.n;
    if (row._id.status === "submitted") entry.submitted += row.n;
    byTest.set(key, entry);
  }
  const banks = await Promise.all(tests.map((t) => bankCount(t.bankTag)));
  return tests.map((t, i) => adminMockRow(t, byTest.get(String(t._id)), banks[i]));
}

export async function getMockResults(testId) {
  await ensureMockTests();
  const test = await MockTest.findById(toObjectId(testId, "test id")).lean();
  if (!test) throw appError("Test not found.", "TEST_NOT_FOUND", 404);
  await finalizeExpiredAttemptsForTest(test._id);

  const attempts = await MockTestAttempt.find({ mockTestId: test._id })
    .select({ questionOrder: 0, answers: 0, violations: 0 })
    .lean();
  const submitted = attempts.filter((a) => a.status === "submitted");
  const { sorted, ranks } = rankAttempts(submitted);
  const inProgress = attempts
    .filter((a) => a.status === "in_progress")
    .sort((a, b) => new Date(a.startedAt) - new Date(b.startedAt));
  const bank = await bankCount(test.bankTag);

  return {
    test: adminMockRow(test, { total: attempts.length, submitted: submitted.length }, bank),
    results: sorted.map((a) => resultRow(a, ranks.get(String(a._id)))),
    inProgress: inProgress.map((a) => resultRow(a, null)),
  };
}

export async function getMockAttemptDetail(testId, attemptId) {
  const attempt = await MockTestAttempt.findOne({
    _id: toObjectId(attemptId, "attempt id"),
    mockTestId: toObjectId(testId, "test id"),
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
