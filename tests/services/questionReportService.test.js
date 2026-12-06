import CompanyPlatformContent from "../../models/CompanyPlatformContent.js";
import QuestionReport from "../../models/QuestionReport.js";
import {
  attachMyQuestionReports,
  createQuestionReport,
  getQuestionReport,
  getReportQuota,
  listMyQuestionReports,
  listQuestionReports,
  undoMyQuestionReport,
  updateQuestionReportStatus,
} from "../../services/questionReportService.js";
import { seedApprovedSplitCompany } from "../helpers/seedSplitCompany.js";

const student = (n = 1) => ({
  userId: `u${n}`,
  username: `Student ${n}`,
  email: `student${n}@example.com`,
});
const admin = { userId: "a1", username: "Admin", email: "admin@example.com" };

async function seed() {
  const { staticRow } = await seedApprovedSplitCompany({ name: "Report Co" });
  const content = await CompanyPlatformContent.create({
    companyId: staticRow._id,
    onlineQuestions: [{ kind: "coding", status: "approved", question: "Two Sum" }],
    interviewQuestions: [
      { kind: "non_coding", status: "approved", question: "What is REST?" },
      { kind: "non_coding", status: "pending", question: "Hidden pending" },
    ],
  });
  return {
    companyId: String(staticRow._id),
    oaId: String(content.onlineQuestions[0]._id),
    iqId: String(content.interviewQuestions[0]._id),
    pendingId: String(content.interviewQuestions[1]._id),
  };
}

describe("questionReportService", () => {
  it("stores a report with a snapshot of the question", async () => {
    const { companyId, oaId } = await seed();
    const out = await createQuestionReport({
      companyId,
      field: "onlineQuestions",
      questionId: oaId,
      reason: "wrong_answer",
      message: "ignored free text",
      user: student(),
    });
    expect(out.alreadyReported).toBe(false);

    const row = await QuestionReport.findById(out.reportId).lean();
    expect(row.companyName).toBe("Report Co");
    expect(row.questionSnapshot).toBe("Two Sum");
    expect(row.message).toBeUndefined();
    expect(row.status).toBe("open");
    expect(row.reportedBy.email).toBe("student1@example.com");
  });

  it("rejects unknown reasons and unknown questions, and accepts 'other' without text", async () => {
    const { companyId, oaId, pendingId } = await seed();
    const base = { companyId, field: "onlineQuestions", questionId: oaId, user: student() };

    await expect(createQuestionReport({ ...base, reason: "nope" })).rejects.toMatchObject({
      status: 400,
    });
    expect((await createQuestionReport({ ...base, reason: "other" })).alreadyReported).toBe(false);
    await expect(
      createQuestionReport({
        ...base,
        reason: "unclear",
        questionId: "64b000000000000000000000",
      })
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      createQuestionReport({
        ...base,
        field: "interviewQuestions",
        questionId: pendingId,
        reason: "unclear",
      })
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      createQuestionReport({ ...base, field: "mustDoTopics", reason: "unclear" })
    ).rejects.toMatchObject({ status: 400 });
  });

  it("keeps one open report per student per question", async () => {
    const { companyId, iqId } = await seed();
    const args = {
      companyId,
      field: "interviewQuestions",
      questionId: iqId,
      reason: "unclear",
      user: student(),
    };
    expect((await createQuestionReport(args)).alreadyReported).toBe(false);
    expect((await createQuestionReport(args)).alreadyReported).toBe(true);
    expect(await QuestionReport.countDocuments({})).toBe(1);

    const other = await createQuestionReport({ ...args, user: student(2) });
    expect(other.alreadyReported).toBe(false);
    expect(await QuestionReport.countDocuments({})).toBe(2);
  });

  it("lists by status with counts and the open total for the same question", async () => {
    const { companyId, iqId, oaId } = await seed();
    const mk = (questionId, field, n) =>
      createQuestionReport({
        companyId,
        field,
        questionId,
        reason: "wrong_answer",
        user: student(n),
      });
    const first = await mk(iqId, "interviewQuestions", 1);
    await mk(iqId, "interviewQuestions", 2);
    await mk(oaId, "onlineQuestions", 3);

    await updateQuestionReportStatus(first.reportId, { action: "ignore" }, admin);

    const open = await listQuestionReports({ status: "open" });
    expect(open.total).toBe(2);
    expect(open.counts).toEqual({ open: 2, resolved: 0, ignored: 1 });
    const iqRow = open.reports.find((r) => r.questionId === iqId);
    expect(iqRow.sameQuestionOpenCount).toBe(1);

    const ignored = await listQuestionReports({ status: "ignored" });
    expect(ignored.reports).toHaveLength(1);
  });

  it("resolves a report and, on request, the other open reports on that question", async () => {
    const { companyId, iqId } = await seed();
    const args = { companyId, field: "interviewQuestions", questionId: iqId, reason: "unclear" };
    const a = await createQuestionReport({ ...args, user: student(1) });
    const b = await createQuestionReport({ ...args, user: student(2) });

    await updateQuestionReportStatus(a.reportId, { action: "resolve", note: "Fixed" }, admin);
    expect((await getQuestionReport(a.reportId)).status).toBe("resolved");
    expect((await getQuestionReport(b.reportId)).status).toBe("open");

    const done = await updateQuestionReportStatus(
      b.reportId,
      { action: "resolve", resolveSimilar: true },
      admin
    );
    expect(done.updated).toBe(1);
    const closed = await getQuestionReport(b.reportId);
    expect(closed.status).toBe("resolved");
    expect(closed.resolvedBy.email).toBe("admin@example.com");
    expect(closed.questionExists).toBe(true);
  });

  it("reopens a closed report and flags deleted questions", async () => {
    const { companyId, iqId } = await seed();
    const r = await createQuestionReport({
      companyId,
      field: "interviewQuestions",
      questionId: iqId,
      reason: "duplicate",
      user: student(),
    });
    await updateQuestionReportStatus(r.reportId, { action: "ignore" }, admin);
    await updateQuestionReportStatus(r.reportId, { action: "reopen" }, admin);
    expect((await getQuestionReport(r.reportId)).status).toBe("open");

    await CompanyPlatformContent.updateOne(
      { companyId },
      { $pull: { interviewQuestions: { _id: iqId } } }
    );
    expect((await getQuestionReport(r.reportId)).questionExists).toBe(false);

    await expect(
      updateQuestionReportStatus(r.reportId, { action: "bogus" }, admin)
    ).rejects.toMatchObject({ status: 400 });
  });

  it("never lets a student report the same question twice, even after it is closed", async () => {
    const { companyId, iqId } = await seed();
    const args = {
      companyId,
      field: "interviewQuestions",
      questionId: iqId,
      reason: "wrong_answer",
      user: student(),
    };
    const first = await createQuestionReport(args);
    await updateQuestionReportStatus(first.reportId, { action: "resolve" }, admin);

    const again = await createQuestionReport(args);
    expect(again.alreadyReported).toBe(true);
    expect(again.status).toBe("resolved");
    expect(await QuestionReport.countDocuments({})).toBe(1);
  });

  it("shows ignored reports to the student as resolved", async () => {
    const { companyId, iqId, oaId } = await seed();
    const a = await createQuestionReport({
      companyId,
      field: "interviewQuestions",
      questionId: iqId,
      reason: "unclear",
      user: student(),
    });
    await createQuestionReport({
      companyId,
      field: "onlineQuestions",
      questionId: oaId,
      reason: "other",
      user: student(),
    });
    await createQuestionReport({
      companyId,
      field: "onlineQuestions",
      questionId: oaId,
      reason: "other",
      user: student(2),
    });
    await updateQuestionReportStatus(a.reportId, { action: "ignore", note: "private" }, admin);

    const mine = await listMyQuestionReports("Student1@Example.com");
    expect(mine).toHaveLength(2);
    expect(mine.find((r) => r.questionId === iqId)).toMatchObject({
      status: "resolved",
      field: "interviewQuestions",
      companyName: "Report Co",
    });
    expect(mine.find((r) => r.questionId === oaId).status).toBe("open");
    expect(JSON.stringify(mine)).not.toContain("private");
    expect(JSON.stringify(mine)).not.toContain("ignored");

    const attached = await attachMyQuestionReports(
      { _id: companyId },
      "student1@example.com"
    );
    expect(attached.myQuestionReports[iqId].status).toBe("resolved");
    expect(attached.myQuestionReports[oaId].status).toBe("open");
    expect(Object.keys(attached.myQuestionReports)).toHaveLength(2);
  });

  it("lets a student undo only their own open report, then report again", async () => {
    const { companyId, iqId } = await seed();
    const args = {
      companyId,
      field: "interviewQuestions",
      questionId: iqId,
      reason: "duplicate",
    };
    const mine = await createQuestionReport({ ...args, user: student(1) });
    const theirs = await createQuestionReport({ ...args, user: student(2) });

    await expect(
      undoMyQuestionReport(mine.reportId, "student2@example.com")
    ).rejects.toMatchObject({ status: 404 });

    await undoMyQuestionReport(mine.reportId, "student1@example.com");
    // Hidden from the student, but kept so it still counts toward the weekly limit.
    expect((await QuestionReport.findById(mine.reportId).lean()).status).toBe("withdrawn");
    expect(await listMyQuestionReports("student1@example.com")).toEqual([]);
    expect((await listQuestionReports({ status: "all" })).reports.map((r) => r._id)).not.toContain(
      mine.reportId
    );

    const again = await createQuestionReport({ ...args, user: student(1) });
    expect(again.alreadyReported).toBe(false);

    await updateQuestionReportStatus(theirs.reportId, { action: "resolve" }, admin);
    await expect(
      undoMyQuestionReport(theirs.reportId, "student2@example.com")
    ).rejects.toMatchObject({ status: 409 });
  });

  it("caps a student at 5 reports per week, counting resolved and undone ones", async () => {
    const { companyId } = await seed();
    const content = await CompanyPlatformContent.findOne({ companyId });
    const extra = Array.from({ length: 6 }, (_, i) => ({
      kind: "non_coding",
      status: "approved",
      question: `Extra ${i}`,
    }));
    content.interviewQuestions.push(...extra);
    await content.save();
    const ids = content.interviewQuestions.slice(-6).map((q) => String(q._id));
    const report = (i, n = 1) =>
      createQuestionReport({
        companyId,
        field: "interviewQuestions",
        questionId: ids[i],
        reason: "wrong_answer",
        user: student(n),
      });

    const first = await report(0);
    const second = await report(1);
    await report(2);
    await report(3);
    await report(4);
    expect((await getReportQuota("student1@example.com")).remaining).toBe(0);

    // Resolving or undoing earlier reports does not free up a slot.
    await updateQuestionReportStatus(first.reportId, { action: "resolve" }, admin);
    await undoMyQuestionReport(second.reportId, "student1@example.com");
    await expect(report(5)).rejects.toMatchObject({
      status: 429,
      code: "WEEKLY_REPORT_LIMIT",
      details: { limit: 5, used: 5, remaining: 0 },
    });

    // Other students are unaffected.
    await expect(report(5, 2)).resolves.toMatchObject({ alreadyReported: false });

    // Reports older than 7 days stop counting.
    await QuestionReport.updateOne(
      { _id: first.reportId },
      { $set: { createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000) } },
      { timestamps: false }
    );
    const quota = await getReportQuota("student1@example.com");
    expect(quota.used).toBe(4);
    await expect(report(5)).resolves.toMatchObject({ alreadyReported: false });
  });
});
