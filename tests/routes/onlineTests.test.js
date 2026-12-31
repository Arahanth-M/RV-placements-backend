import request from "supertest";
import app from "../../server.js";
import OnlineTestQuestion from "../../models/OnlineTestQuestion.js";
import OnlineTestAttempt from "../../models/OnlineTestAttempt.js";
import User1 from "../../models/User1.js";
import { ONLINE_TEST_CONSENT_VERSION, consentItemsFor } from "../../services/onlineTestService.js";
import { signSessionCookie } from "../helpers/sessionAuth.js";

const ALL_CONSENT_IDS = consentItemsFor({ maxViolations: 3 }).map((item) => item.id);

const ADMIN_ID = "507f1f77bcf86cd79943aa01";
const CAMPUS_ADMIN_ID = "507f1f77bcf86cd79943aa02";
const studentId = (n) => `507f1f77bcf86cd79943${String(n).padStart(4, "0")}`;

let adminCookie;
let campusAdminCookie;
const studentUsers = new Map();

const studentCookie = (n) => signSessionCookie(studentUsers.get(n));

const BASE = "/api/online-tests";
const ADMIN = "/api/admin/platform/online-tests";

async function seedBank(count = 45) {
  const docs = Array.from({ length: count }, (_, i) => ({
    text: `Q${i}`,
    options: [
      { id: "a", text: "A" },
      { id: "b", text: "B" },
      { id: "c", text: "C" },
      { id: "d", text: "D" },
    ],
    correctOptionIds: i === 0 ? ["a", "c"] : ["b"],
    bankTag: "unit",
  }));
  return OnlineTestQuestion.insertMany(docs);
}

function postTest(overrides = {}) {
  const now = Date.now();
  return request(app)
    .post(`${ADMIN}/tests`)
    .set("Cookie", [adminCookie])
    .send({
      title: "Hiring test",
      institutionName: "Test College",
      accessCode: "123456",
      opensAt: new Date(now - 60_000).toISOString(),
      closesAt: new Date(now + 3_600_000).toISOString(),
      bankTag: "unit",
      questionCount: 45,
      status: "published",
      ...overrides,
    });
}

async function createOpenTest(overrides = {}) {
  const { body } = await postTest(overrides).expect(201);
  return body.test;
}

function start(cookie, testId, overrides = {}) {
  return request(app)
    .post(`${BASE}/${testId}/start`)
    .set("Cookie", [cookie])
    .send({
      name: "Student",
      institutionCode: "123456",
      consentAccepted: true,
      consentVersion: ONLINE_TEST_CONSENT_VERSION,
      consentItemIds: ALL_CONSENT_IDS,
      ...overrides,
    });
}

describe("online tests", () => {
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

  it("blocks students and campus admins from admin routes", async () => {
    await request(app).get(`${ADMIN}/tests`).set("Cookie", [studentCookie(1)]).expect(403);
    await request(app).get(`${ADMIN}/tests`).set("Cookie", [campusAdminCookie]).expect(403);
  });

  it("requires the institution code, name and consent to start", async () => {
    await seedBank();
    const test = await createOpenTest();

    await start(studentCookie(1), test.id, { consentAccepted: false }).expect(400);
    await start(studentCookie(1), test.id, { consentItemIds: ALL_CONSENT_IDS.slice(0, -1) }).expect(400);
    await start(studentCookie(1), test.id, { consentItemIds: undefined }).expect(400);
    await start(studentCookie(1), test.id, { institutionCode: "12345" }).expect(400);
    await start(studentCookie(1), test.id, { institutionCode: "999999" }).expect(400);
    await start(studentCookie(1), test.id, { name: "" }).expect(400);
    await start(studentCookie(1), test.id).expect(201);
    await start(studentCookie(1), test.id).expect(200);

    const saved = await OnlineTestAttempt.findOne({ userId: "student-1" }).lean();
    expect(saved.institutionName).toBe("Test College");
    expect(saved.institutionCode).toBe("123456");
    expect(saved.consent.version).toBe(ONLINE_TEST_CONSENT_VERSION);
    expect(saved.consent.items.map((item) => item.id)).toEqual(ALL_CONSENT_IDS);
    expect(saved.consent.items.every((item) => item.accepted && item.text)).toBe(true);
  });

  it("ties each test to one institution code", async () => {
    await seedBank();
    const a = await createOpenTest();
    const b = await createOpenTest({ institutionName: "  Other   College ", accessCode: "" });
    expect(b.accessCode).toMatch(/^\d{6}$/);
    expect(b.accessCode).not.toBe("123456");
    expect(b.institutionName).toBe("Other College");

    await postTest({ accessCode: "123456" }).expect(409);
    await postTest({ institutionName: "" }).expect(400);

    const list = await request(app).get(BASE).set("Cookie", [studentCookie(5)]).expect(200);
    expect(list.body.tests.map((t) => t.institutionName).sort()).toEqual(["Other College", "Test College"]);
    expect(JSON.stringify(list.body)).not.toMatch(/accessCode|123456/);

    const wrong = await start(studentCookie(5), b.id, { institutionCode: "123456" }).expect(400);
    expect(wrong.body.code).toBe("WRONG_INSTITUTION_CODE");
    await start(studentCookie(5), b.id, { institutionCode: b.accessCode }).expect(201);
    await start(studentCookie(5), a.id).expect(201);

    await request(app)
      .patch(`${ADMIN}/tests/${a.id}`)
      .set("Cookie", [adminCookie])
      .send({ accessCode: "654321" })
      .expect(400);
    await request(app)
      .patch(`${ADMIN}/tests/${a.id}`)
      .set("Cookie", [adminCookie])
      .send({ institutionName: "Renamed" })
      .expect(400);

    const names = await request(app)
      .get(`${ADMIN}/institution-names`)
      .set("Cookie", [adminCookie])
      .expect(200);
    expect(names.body.names).toEqual(["Other College", "Test College"]);
  });

  it("never sends answers or scores to students and grades multi-correct all-or-nothing", async () => {
    const [multi] = await seedBank();
    const test = await createOpenTest();
    await start(studentCookie(1), test.id).expect(201);

    const { body } = await request(app)
      .get(`${BASE}/${test.id}/attempt`)
      .set("Cookie", [studentCookie(1)])
      .expect(200);
    expect(body.attempt.questions).toHaveLength(45);
    expect(JSON.stringify(body)).not.toMatch(/correctOptionIds|score|explanation/);
    const multiView = body.attempt.questions.find((q) => q.questionId === String(multi._id));
    expect(multiView.multipleCorrect).toBe(true);

    const single = body.attempt.questions.find((q) => !q.multipleCorrect);
    await request(app)
      .put(`${BASE}/${test.id}/attempt/answers/${single.questionId}`)
      .set("Cookie", [studentCookie(1)])
      .send({ selectedOptionIds: ["a", "b"] })
      .expect(400);
    await request(app)
      .put(`${BASE}/${test.id}/attempt/answers/${single.questionId}`)
      .set("Cookie", [studentCookie(1)])
      .send({ selectedOptionIds: ["b"] })
      .expect(200);
    await request(app)
      .put(`${BASE}/${test.id}/attempt/answers/${multi._id}`)
      .set("Cookie", [studentCookie(1)])
      .send({ selectedOptionIds: ["a"], markedForReview: true })
      .expect(200);

    const submit = await request(app)
      .post(`${BASE}/${test.id}/attempt/submit`)
      .set("Cookie", [studentCookie(1)])
      .expect(200);
    expect(submit.body).not.toHaveProperty("score");

    await request(app)
      .put(`${BASE}/${test.id}/attempt/answers/${single.questionId}`)
      .set("Cookie", [studentCookie(1)])
      .send({ selectedOptionIds: ["c"] })
      .expect(409);

    const saved = await OnlineTestAttempt.findOne({ userId: "student-1" }).lean();
    expect(saved.score).toBe(1);
    expect(saved.submitReason).toBe("manual");
    expect(saved.answers.find((a) => String(a.questionId) === String(multi._id)).markedForReview).toBe(true);
  });

  it("auto-submits after the allowed violations and records each one", async () => {
    await seedBank();
    const test = await createOpenTest();
    await start(studentCookie(2), test.id).expect(201);

    const types = ["fullscreen_exit", "tab_hidden", "window_blur"];
    let last;
    for (const type of types) {
      last = await request(app)
        .post(`${BASE}/${test.id}/attempt/violations`)
        .set("Cookie", [studentCookie(2)])
        .send({ type })
        .expect(200);
    }
    expect(last.body.submitted).toBe(true);
    const saved = await OnlineTestAttempt.findOne({ userId: "student-2" }).lean();
    expect(saved.status).toBe("submitted");
    expect(saved.submitReason).toBe("violations");
    expect(saved.violations.map((v) => v.type)).toEqual(types);
  });

  it("finalizes expired attempts and ranks by score then time", async () => {
    await seedBank();
    const test = await createOpenTest();
    await start(studentCookie(3), test.id).expect(201);
    await start(studentCookie(4), test.id).expect(201);

    const view = await request(app)
      .get(`${BASE}/${test.id}/attempt`)
      .set("Cookie", [studentCookie(4)])
      .expect(200);
    const single = view.body.attempt.questions.find((q) => !q.multipleCorrect);
    await request(app)
      .put(`${BASE}/${test.id}/attempt/answers/${single.questionId}`)
      .set("Cookie", [studentCookie(4)])
      .send({ selectedOptionIds: ["b"] })
      .expect(200);
    await request(app).post(`${BASE}/${test.id}/attempt/submit`).set("Cookie", [studentCookie(4)]).expect(200);

    await OnlineTestAttempt.updateOne(
      { userId: "student-3" },
      { $set: { deadlineAt: new Date(Date.now() - 1000) } }
    );

    const { body } = await request(app)
      .get(`${ADMIN}/tests/${test.id}/results`)
      .set("Cookie", [adminCookie])
      .expect(200);
    expect(body.inProgress).toHaveLength(0);
    expect(body.results.map((r) => [r.email, r.rank, r.score])).toEqual([
      ["student4@gmail.com", 1, 1],
      ["student3@gmail.com", 2, 0],
    ]);
    expect(body.results[1].submitReason).toBe("time_up");

    const attemptId = body.results[0].attemptId;
    await request(app)
      .patch(`${ADMIN}/tests/${test.id}/attempts/${attemptId}/shortlist`)
      .set("Cookie", [adminCookie])
      .send({ isShortlisted: true })
      .expect(200);
    const detail = await request(app)
      .get(`${ADMIN}/tests/${test.id}/attempts/${attemptId}`)
      .set("Cookie", [adminCookie])
      .expect(200);
    expect(detail.body.attempt.isShortlisted).toBe(true);
    expect(detail.body.attempt.breakdown).toHaveLength(45);
  });

  it("deletes a test with its attempts but keeps the question bank", async () => {
    await seedBank();
    const test = await createOpenTest();
    const other = await createOpenTest({ accessCode: "222222" });
    await start(studentCookie(6), test.id).expect(201);
    await start(studentCookie(6), other.id, { institutionCode: "222222" }).expect(201);

    await request(app).delete(`${ADMIN}/tests/${test.id}`).set("Cookie", [studentCookie(6)]).expect(403);
    const res = await request(app).delete(`${ADMIN}/tests/${test.id}`).set("Cookie", [adminCookie]).expect(200);
    expect(res.body.attemptsDeleted).toBe(1);
    await request(app).delete(`${ADMIN}/tests/${test.id}`).set("Cookie", [adminCookie]).expect(404);

    await request(app).get(`${BASE}/${test.id}/attempt`).set("Cookie", [studentCookie(6)]).expect(404);
    expect(await OnlineTestAttempt.countDocuments({ userId: "student-6" })).toBe(1);
    expect(await OnlineTestQuestion.countDocuments({ bankTag: "unit" })).toBe(45);
    await createOpenTest({ title: "Reuse", accessCode: "123456" });
  });

  it("closes late saves, blocks restarts after submit and drops cached tests on edit", async () => {
    await seedBank();
    const test = await createOpenTest();
    await start(studentCookie(7), test.id).expect(201);
    await start(studentCookie(8), test.id).expect(201);
    const view = await request(app)
      .get(`${BASE}/${test.id}/attempt`)
      .set("Cookie", [studentCookie(7)])
      .expect(200);
    const single = view.body.attempt.questions.find((q) => !q.multipleCorrect);
    const save = (cookie, ids) =>
      request(app)
        .put(`${BASE}/${test.id}/attempt/answers/${single.questionId}`)
        .set("Cookie", [cookie])
        .send({ selectedOptionIds: ids });

    await save(studentCookie(9), ["b"]).expect(404);
    await save(studentCookie(7), ["z"]).expect(400);
    await save(studentCookie(7), ["b"]).expect(200);

    const deadlineAt = new Date(Date.now() - 1000);
    await OnlineTestAttempt.updateOne({ userId: "student-7" }, { $set: { deadlineAt } });
    await save(studentCookie(7), ["c"]).expect(409);
    const expired = await OnlineTestAttempt.findOne({ userId: "student-7" }).lean();
    expect(expired.status).toBe("submitted");
    expect(expired.submitReason).toBe("time_up");
    expect(expired.submittedAt.getTime()).toBe(deadlineAt.getTime());
    expect(expired.score).toBe(1);

    const again = await start(studentCookie(7), test.id).expect(409);
    expect(again.body.code).toBe("ALREADY_SUBMITTED");

    await OnlineTestAttempt.updateOne(
      { userId: "student-8" },
      { $set: { status: "submitted", submittedAt: new Date(), submitReason: "manual", score: null } }
    );
    const results = await request(app)
      .get(`${ADMIN}/tests/${test.id}/results`)
      .set("Cookie", [adminCookie])
      .expect(200);
    expect(results.body.results.find((r) => r.email === "student8@gmail.com").score).toBe(0);

    await request(app)
      .patch(`${ADMIN}/tests/${test.id}`)
      .set("Cookie", [adminCookie])
      .send({ status: "draft" })
      .expect(200);
    await request(app).get(`${BASE}/${test.id}`).set("Cookie", [studentCookie(10)]).expect(404);
  });

  it("rejects tests outside the 45-60 question range", async () => {
    await seedBank(44);
    const res = await postTest({ title: "Too small", questionCount: undefined }).expect(400);
    expect(res.body.code).toBe("INVALID_QUESTION_COUNT");
  });
});
