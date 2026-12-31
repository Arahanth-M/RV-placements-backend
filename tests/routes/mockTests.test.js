import request from "supertest";
import app from "../../server.js";
import OnlineTestQuestion from "../../models/OnlineTestQuestion.js";
import MockTest from "../../models/MockTest.js";
import MockTestAttempt from "../../models/MockTestAttempt.js";
import Entitlement from "../../models/Entitlement.js";
import User1 from "../../models/User1.js";
import { PLAN_IDS } from "../../config/billingPlans.js";
import {
  MOCK_TEST_CONSENT_VERSION,
  ensureMockTests,
  mockConsentItemsFor,
} from "../../services/mockTestService.js";
import { signSessionCookie } from "../helpers/sessionAuth.js";

const ALL_CONSENT_IDS = mockConsentItemsFor({ maxViolations: 3 }).map((item) => item.id);

const ADMIN_ID = "507f1f77bcf86cd79943aa01";
const CAMPUS_ADMIN_ID = "507f1f77bcf86cd79943aa02";
const studentId = (n) => `507f1f77bcf86cd79943${String(n).padStart(4, "0")}`;

let adminCookie;
let campusAdminCookie;
const studentUsers = new Map();

const studentCookie = (n) => signSessionCookie(studentUsers.get(n));

const BASE = "/api/mock-tests";
const ADMIN = "/api/admin/platform/mock-tests";

async function seedBank(bankTag, count = 40) {
  const docs = Array.from({ length: count }, (_, i) => ({
    text: `${bankTag}-Q${i}`,
    options: [
      { id: "a", text: "A" },
      { id: "b", text: "B" },
      { id: "c", text: "C" },
      { id: "d", text: "D" },
    ],
    correctOptionIds: i === 0 ? ["a", "c"] : ["b"],
    explanation: `Explanation for ${bankTag}-Q${i}.`,
    bankTag,
  }));
  return OnlineTestQuestion.insertMany(docs);
}

function start(cookie, testId, overrides = {}) {
  return request(app)
    .post(`${BASE}/${testId}/start`)
    .set("Cookie", [cookie])
    .send({
      name: "Student",
      consentAccepted: true,
      consentVersion: MOCK_TEST_CONSENT_VERSION,
      consentItemIds: ALL_CONSENT_IDS,
      ...overrides,
    });
}

async function firstMock() {
  await ensureMockTests();
  const { body } = await request(app).get(BASE).set("Cookie", [studentCookie(1)]).expect(200);
  return body.tests[0];
}

async function mockBySlug(slug, cookie = studentCookie(1)) {
  await ensureMockTests();
  const { body } = await request(app).get(BASE).set("Cookie", [cookie]).expect(200);
  return body.tests.find((test) => test.slug === slug);
}

async function grantPlan(userId, planId, grants) {
  await Entitlement.create({
    userId,
    planId,
    startsAt: new Date(),
    expiresAt: new Date(Date.now() + 86400000 * 30),
    grants,
  });
}

describe("mock tests", () => {
  beforeEach(async () => {
    studentUsers.clear();
    const admin = await User1.create({
      _id: ADMIN_ID,
      email: "owner@gmail.com",
      googleId: "owner-google",
      username: "Owner",
      tokenVersion: 0,
    });
    const campus = await User1.create({
      _id: CAMPUS_ADMIN_ID,
      email: "placement@rvce.edu.in",
      googleId: "campus-google",
      username: "Campus",
      tokenVersion: 0,
    });
    adminCookie = signSessionCookie(admin, {
      isAdminSession: true,
      adminScope: "platform",
      isSuperAdmin: true,
    });
    campusAdminCookie = signSessionCookie(campus, {
      isAdminSession: true,
      adminScope: "campus",
    });
    for (let n = 1; n <= 10; n += 1) {
      const user = await User1.create({
        _id: studentId(n),
        email: `student${n}@gmail.com`,
        googleId: `student-${n}`,
        username: `Student ${n}`,
        tokenVersion: 0,
      });
      studentUsers.set(n, user);
    }
  });

  it("lists the five seeded mocks and keeps them off the hiring-test list", async () => {
    const { body } = await request(app).get(BASE).set("Cookie", [studentCookie(1)]).expect(200);
    expect(body.tests.map((t) => t.slug)).toEqual(["mock-cs-1", "mock-cs-2", "mock-cs-3", "mock-cs-4", "mock-cs-5"]);
    expect(body.tests.every((t) => t.questionCount === 30 && t.durationMinutes === 45)).toBe(true);
    expect(body.tests.every((t) => t.ready === false)).toBe(true);
    expect(body.tests[0]).toMatchObject({ slug: "mock-cs-1", free: true, locked: false });
    expect(body.tests.slice(1).every((t) => t.free === false && t.locked === true)).toBe(true);

    const hiring = await request(app).get("/api/online-tests").set("Cookie", [studentCookie(1)]).expect(200);
    expect(hiring.body.tests).toEqual([]);
  });

  it("applies current sizing to older mock documents without rewriting them", async () => {
    await MockTest.create({
      slug: "mock-cs-1",
      title: "Mock Test 1",
      bankTag: "mock-cs-1",
      sortOrder: 1,
      durationMinutes: 15,
      questionsPerAttempt: 10,
      bankSize: 20,
    });
    const before = await MockTest.findOne({ slug: "mock-cs-1" }).lean();
    await seedBank("mock-cs-1");
    const mock = await firstMock();
    expect(mock).toMatchObject({ questionCount: 30, bankSize: 40, durationMinutes: 45, ready: true });
    await start(studentCookie(1), mock.id).expect(201);
    const saved = await MockTestAttempt.findOne({ userId: "student-1" }).lean();
    expect(saved.totalQuestions).toBe(30);
    expect(saved.deadlineAt - saved.startedAt).toBe(45 * 60 * 1000);
    expect(await MockTest.findOne({ slug: "mock-cs-1" }).lean()).toEqual(before);
  });

  it("blocks students and campus admins from admin routes", async () => {
    await request(app).get(`${ADMIN}/tests`).set("Cookie", [studentCookie(1)]).expect(403);
    await request(app).get(`${ADMIN}/tests`).set("Cookie", [campusAdminCookie]).expect(403);
  });

  it("refuses to start until the bank has 40 questions, then picks 30 at random", async () => {
    await seedBank("mock-cs-1", 39);
    const mock = await firstMock();
    const blocked = await start(studentCookie(1), mock.id).expect(409);
    expect(blocked.body.code).toBe("TEST_INCOMPLETE");

    await seedBank("mock-cs-1", 1);
    await start(studentCookie(1), mock.id, { consentAccepted: false }).expect(400);
    await start(studentCookie(1), mock.id, { name: "" }).expect(400);
    await start(studentCookie(1), mock.id).expect(201);
    await start(studentCookie(1), mock.id).expect(200);

    const view = await request(app)
      .get(`${BASE}/${mock.id}/attempt`)
      .set("Cookie", [studentCookie(1)])
      .expect(200);
    expect(view.body.attempt.questions).toHaveLength(30);
    expect(JSON.stringify(view.body)).not.toMatch(/correctOptionIds|score|explanation/);
    const saved = await MockTestAttempt.findOne({ userId: "student-1" }).lean();
    expect(saved.questionOrder).toHaveLength(30);
    expect(saved.totalQuestions).toBe(30);
  });

  it("gives each student their own 30-question draw and scores after submit", async () => {
    await seedBank("mock-cs-1", 40);
    const mock = await firstMock();
    await start(studentCookie(1), mock.id).expect(201);
    await start(studentCookie(2), mock.id).expect(201);

    const a = await MockTestAttempt.findOne({ userId: "student-1" }).lean();
    const b = await MockTestAttempt.findOne({ userId: "student-2" }).lean();
    const idsA = a.questionOrder.map((q) => String(q.questionId)).sort();
    const idsB = b.questionOrder.map((q) => String(q.questionId)).sort();
    expect(new Set(idsA).size).toBe(30);
    expect(new Set(idsB).size).toBe(30);
    const bankIds = new Set(
      (await OnlineTestQuestion.find({ bankTag: "mock-cs-1" }).select({ _id: 1 }).lean()).map((q) =>
        String(q._id)
      )
    );
    expect(idsA.every((id) => bankIds.has(id))).toBe(true);
    expect(idsB.every((id) => bankIds.has(id))).toBe(true);

    const view = await request(app)
      .get(`${BASE}/${mock.id}/attempt`)
      .set("Cookie", [studentCookie(1)])
      .expect(200);
    for (const question of view.body.attempt.questions) {
      await request(app)
        .put(`${BASE}/${mock.id}/attempt/answers/${question.questionId}`)
        .set("Cookie", [studentCookie(1)])
        .send({ selectedOptionIds: question.multipleCorrect ? ["a", "c"] : ["b"] })
        .expect(200);
    }

    const submit = await request(app)
      .post(`${BASE}/${mock.id}/attempt/submit`)
      .set("Cookie", [studentCookie(1)])
      .expect(200);
    expect(submit.body.score).toBe(30);
    expect(submit.body.totalQuestions).toBe(30);

    const review = await request(app)
      .get(`${BASE}/${mock.id}/attempt`)
      .set("Cookie", [studentCookie(1)])
      .expect(200);
    expect(review.body.attempt.score).toBe(submit.body.score);
    expect(review.body.attempt.review).toHaveLength(30);
    expect(review.body.attempt.review[0].correctOptionIds.length).toBeGreaterThan(0);
    expect(review.body.attempt.review.every((q) => String(q.explanation || "").length > 0)).toBe(true);

    const again = await start(studentCookie(1), mock.id).expect(409);
    expect(again.body.code).toBe("ALREADY_SUBMITTED");
  });

  it("lets admins see mock results without shortlist actions", async () => {
    await seedBank("mock-cs-1", 40);
    const mock = await firstMock();
    await start(studentCookie(3), mock.id).expect(201);
    await request(app).post(`${BASE}/${mock.id}/attempt/submit`).set("Cookie", [studentCookie(3)]).expect(200);

    const list = await request(app).get(`${ADMIN}/tests`).set("Cookie", [adminCookie]).expect(200);
    expect(list.body.tests).toHaveLength(5);
    expect(list.body.tests[0].ready).toBe(true);

    const { body } = await request(app)
      .get(`${ADMIN}/tests/${mock.id}/results`)
      .set("Cookie", [adminCookie])
      .expect(200);
    expect(body.results).toHaveLength(1);
    expect(body.results[0].email).toBe("student3@gmail.com");
    expect(body.results[0].isShortlisted).toBeUndefined();

    const detail = await request(app)
      .get(`${ADMIN}/tests/${mock.id}/attempts/${body.results[0].attemptId}`)
      .set("Cookie", [adminCookie])
      .expect(200);
    expect(detail.body.attempt.breakdown).toHaveLength(30);
  });

  it("keeps Mock Test 1 free and locks Mock Tests 2 to 5 until a ₹249 or higher plan", async () => {
    await seedBank("mock-cs-1", 40);
    await seedBank("mock-cs-2", 40);
    const free = await mockBySlug("mock-cs-1");
    const paid = await mockBySlug("mock-cs-2");

    await start(studentCookie(8), free.id).expect(201);

    const blocked = await start(studentCookie(8), paid.id).expect(402);
    expect(blocked.body.code).toBe("PAYWALL");
    expect(blocked.body.feature).toBe("cs_mock_tests");
    expect(blocked.body.suggestedPlans).toEqual(["category", "prep_path", "mocks", "all_premium"]);

    const lockedDetail = await request(app)
      .get(`${BASE}/${paid.id}`)
      .set("Cookie", [studentCookie(8)])
      .expect(200);
    expect(lockedDetail.body.test.locked).toBe(true);

    await grantPlan("student-8", PLAN_IDS.CATEGORY, { allCards: true, behavioralCoach: true });
    const unlocked = await mockBySlug("mock-cs-2", studentCookie(8));
    expect(unlocked.locked).toBe(false);
    await start(studentCookie(8), paid.id).expect(201);
  });

  it("lets a higher plan unlock Mock Tests 2 to 5", async () => {
    await seedBank("mock-cs-3", 40);
    const paid = await mockBySlug("mock-cs-3", studentCookie(9));
    await grantPlan("student-9", PLAN_IDS.PREP_PATH, {
      allCards: true,
      prepPath: true,
      behavioralCoach: true,
    });
    await start(studentCookie(9), paid.id).expect(201);
  });

  it("lets a student finish a paid mock they already started before the paywall", async () => {
    await seedBank("mock-cs-4", 40);
    const paid = await mockBySlug("mock-cs-4", studentCookie(10));
    await grantPlan("student-10", PLAN_IDS.CATEGORY, { allCards: true, behavioralCoach: true });
    await start(studentCookie(10), paid.id).expect(201);
    await Entitlement.deleteMany({ userId: "student-10" });

    const listed = await mockBySlug("mock-cs-4", studentCookie(10));
    expect(listed.locked).toBe(false);
    expect(listed.attempt.status).toBe("in_progress");

    const view = await request(app)
      .get(`${BASE}/${paid.id}/attempt`)
      .set("Cookie", [studentCookie(10)])
      .expect(200);
    expect(view.body.attempt.questions).toHaveLength(30);

    await request(app).post(`${BASE}/${paid.id}/attempt/submit`).set("Cookie", [studentCookie(10)]).expect(200);
    const review = await request(app)
      .get(`${BASE}/${paid.id}/attempt`)
      .set("Cookie", [studentCookie(10)])
      .expect(200);
    expect(review.body.attempt.review).toHaveLength(30);
    expect(review.body.attempt.review.every((q) => String(q.explanation || "").length > 0)).toBe(true);
  });
});
