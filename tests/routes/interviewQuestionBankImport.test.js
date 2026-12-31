import express from "express";
import request from "supertest";
import CompanyStatic from "../../models/CompanyStatic.js";
import InterviewQuestion from "../../models/InterviewQuestion.js";
import interviewQuestionBankRouter from "../../routes/interviewQuestionBankRoutes.js";
import { signInTestUser } from "../helpers/sessionAuth.js";

const app = express();
app.use(express.json());
app.use("/api/interview-question-bank", interviewQuestionBankRouter);

let token;
let studentToken;
let campusAdminToken;

const rubric = JSON.stringify([
  {
    text: "Covers the essential concept",
    category: "coverage",
    importance: "mustHave",
    expectedAnswerMode: "conceptual",
  },
]).replace(/"/g, '""');

const csv = [
  "questionId,title,question,companyTags,rubric",
  `csv-import-1,Cache basics,How would you explain caching?,Acme,"${rubric}"`,
].join("\n");

describe("interview question-bank access", () => {
  beforeEach(async () => {
    ({ cookie: token } = await signInTestUser(
      { email: "owner@example.com", googleId: "csv-import-test-user", username: "Owner" },
      { isAdminSession: true, adminScope: "platform", isSuperAdmin: true }
    ));
    token = token.replace(/^token=/, "");
    ({ cookie: studentToken } = await signInTestUser({
      email: "student@example.com",
      googleId: "csv-import-student",
    }));
    studentToken = studentToken.replace(/^token=/, "");
    ({ cookie: campusAdminToken } = await signInTestUser(
      { email: "placement@rvce.edu.in", googleId: "csv-import-campus", username: "Campus" },
      { isAdminSession: true, adminScope: "campus" }
    ));
    campusAdminToken = campusAdminToken.replace(/^token=/, "");
  });

  it("rejects unauthenticated reads", async () => {
    await request(app).get("/api/interview-question-bank").expect(401);
  });

  it("rejects signed-in students", async () => {
    const response = await request(app)
      .get("/api/interview-question-bank")
      .set("Authorization", `Bearer ${studentToken}`)
      .expect(403);
    expect(response.body.error).toMatch(/platform admin/i);
  });

  it("rejects campus admins who are not platform owners", async () => {
    const response = await request(app)
      .get("/api/interview-question-bank")
      .set("Authorization", `Bearer ${campusAdminToken}`)
      .expect(403);
    expect(response.body.error).toMatch(/platform admin/i);
  });
});

describe("interview question-bank CSV import", () => {
  beforeEach(async () => {
    ({ cookie: token } = await signInTestUser(
      { email: "owner@example.com", googleId: "csv-import-test-user", username: "Owner" },
      { isAdminSession: true, adminScope: "platform", isSuperAdmin: true }
    ));
    token = token.replace(/^token=/, "");
    await CompanyStatic.create({ name: "Acme", nameKey: "acme" });
  });

  it("inserts new rows and skips duplicate IDs without changing existing questions", async () => {
    const sendImport = () =>
      request(app)
        .post("/api/interview-question-bank/import")
        .set("Authorization", `Bearer ${token}`)
        .field("roleTags", JSON.stringify(["Backend Engineer"]))
        .field("roundType", "CS Fundamentals")
        .field("difficulty", "medium")
        .field("evaluationStrategy", "rubric_llm")
        .attach("file", Buffer.from(csv), {
          filename: "questions.csv",
          contentType: "text/csv",
        });

    const first = await sendImport().expect(201);
    expect(first.body).toMatchObject({
      totalRows: 1,
      inserted: 1,
      duplicates: 0,
      existingQuestionsChanged: 0,
    });

    const second = await sendImport().expect(200);
    expect(second.body).toMatchObject({
      inserted: 0,
      duplicates: 1,
      existingQuestionsChanged: 0,
    });
    expect(await InterviewQuestion.countDocuments({ questionId: "csv-import-1" })).toBe(1);
  });
});
