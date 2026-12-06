import mongoose from "mongoose";
import CompanyPlatformContent from "../models/CompanyPlatformContent.js";
import CompanyStatic from "../models/CompanyStatic.js";
import QuestionReport, {
  QUESTION_REPORT_FIELDS,
  QUESTION_REPORT_REASONS,
  QUESTION_REPORT_STATUSES,
} from "../models/QuestionReport.js";

/** Each student can report at most this many questions per rolling 7 days (resolved ones included). */
export const QUESTION_REPORTS_PER_WEEK = 5;
export const QUESTION_REPORT_WINDOW_DAYS = 7;
const WINDOW_MS = QUESTION_REPORT_WINDOW_DAYS * 24 * 60 * 60 * 1000;

/** Statuses an admin can see and filter by (withdrawn reports are private to the student). */
const ADMIN_STATUSES = ["open", "resolved", "ignored"];

const SNAPSHOT_MAX = 2000;

function httpError(status, message, code, details) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  if (details) err.details = details;
  return err;
}

function asObjectId(value, label) {
  try {
    return new mongoose.Types.ObjectId(String(value || ""));
  } catch {
    throw httpError(400, `Invalid ${label}`);
  }
}

function isApproved(item) {
  return !item?.status || item.status === "approved";
}

function questionText(value) {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object" && value.question != null) {
    return String(value.question).trim();
  }
  return "";
}

function personFromUser(user) {
  const email = String(user?.email || "").trim().toLowerCase();
  return {
    userId: String(user?.userId || user?._id || ""),
    name:
      String(user?.username || user?.name || "").trim() || email.split("@")[0] || "Student",
    email,
  };
}

/** Finds one question subdocument by `_id`. Returns null when it is gone or not approved. */
async function findQuestion(companyOid, field, questionOid) {
  const doc = await CompanyPlatformContent.findOne(
    { companyId: companyOid, [field]: { $elemMatch: { _id: questionOid } } },
    { [`${field}.$`]: 1 }
  ).lean();
  const item = doc?.[field]?.[0];
  if (!item || !isApproved(item)) return null;
  return item;
}

export async function createQuestionReport({
  companyId,
  field,
  questionId,
  reason,
  user,
}) {
  if (!QUESTION_REPORT_FIELDS.includes(field)) {
    throw httpError(400, "Invalid question type");
  }
  if (!QUESTION_REPORT_REASONS.includes(reason)) {
    throw httpError(400, "Pick a reason for the report");
  }
  const reporter = personFromUser(user);
  if (!reporter.email) {
    throw httpError(401, "You must be logged in to report a question");
  }

  const companyOid = asObjectId(companyId, "company");
  const questionOid = asObjectId(questionId, "question");

  const [question, company] = await Promise.all([
    findQuestion(companyOid, field, questionOid),
    CompanyStatic.findById(companyOid).select("name").lean(),
  ]);
  if (!company) throw httpError(404, "Company not found");
  if (!question) throw httpError(404, "This question no longer exists");

  // A student reports a question once. They can only report it again after undoing the report.
  const existing = await QuestionReport.findOne({
    questionId: questionOid,
    "reportedBy.email": reporter.email,
    status: { $ne: "withdrawn" },
  })
    .select("_id status")
    .lean();
  if (existing) {
    return {
      alreadyReported: true,
      reportId: String(existing._id),
      status: studentFacingStatus(existing.status),
    };
  }

  const quota = await getReportQuota(reporter.email);
  if (quota.remaining <= 0) {
    throw httpError(
      429,
      `You can report up to ${quota.limit} questions per week. Please try again later.`,
      "WEEKLY_REPORT_LIMIT",
      quota
    );
  }

  try {
    const report = await QuestionReport.create({
      companyId: companyOid,
      companyName: String(company.name || "").trim(),
      field,
      questionId: questionOid,
      questionSnapshot: questionText(question.question).slice(0, SNAPSHOT_MAX),
      prepRoleKey: String(question.prepRoleKey || "").trim(),
      reason,
      reportedBy: reporter,
    });
    return { alreadyReported: false, reportId: String(report._id), status: "open" };
  } catch (error) {
    // Two taps at once: the partial unique index catches the second one.
    if (error?.code === 11000) return { alreadyReported: true, status: "open" };
    throw error;
  }
}

/**
 * Students see two states: still being looked at, or resolved.
 * An ignored report reads as resolved so nobody is left waiting on it.
 */
export function studentFacingStatus(status) {
  return status === "open" ? "open" : "resolved";
}

function mapMyReportRow(row) {
  return {
    _id: String(row._id),
    companyId: String(row.companyId),
    companyName: row.companyName || "",
    field: row.field,
    questionId: String(row.questionId),
    questionSnapshot: row.questionSnapshot || "",
    reason: row.reason,
    status: studentFacingStatus(row.status),
    createdAt: row.createdAt,
    resolvedAt: row.status === "open" ? null : row.resolvedAt || null,
  };
}

function reporterEmail(email) {
  const value = String(email || "").trim().toLowerCase();
  if (!value) throw httpError(401, "You must be logged in");
  return value;
}

export async function listMyQuestionReports(email) {
  const rows = await QuestionReport.find({
    "reportedBy.email": reporterEmail(email),
    status: { $ne: "withdrawn" },
  })
    .sort({ createdAt: -1, _id: -1 })
    .limit(500)
    .lean();
  return rows.map(mapMyReportRow);
}

/**
 * Takes back a report. Only the student who made it can, and only while it is still open.
 * The report is hidden from everyone but keeps counting toward the weekly limit.
 */
export async function undoMyQuestionReport(reportId, email) {
  const reportOid = asObjectId(reportId, "report");
  const report = await QuestionReport.findOne({
    _id: reportOid,
    "reportedBy.email": reporterEmail(email),
  })
    .select("status")
    .lean();
  if (!report) throw httpError(404, "Report not found");
  if (report.status !== "open") {
    throw httpError(409, "This report has already been reviewed, so it can no longer be undone");
  }
  // Kept (not deleted) so it still counts toward this week's report limit.
  await QuestionReport.updateOne({ _id: reportOid, status: "open" }, { $set: { status: "withdrawn" } });
  return { undone: true };
}

/** Adds `myQuestionReports` ({ [questionId]: { reportId, status } }) to a company detail payload. */
export async function attachMyQuestionReports(payload, email) {
  const value = String(email || "").trim().toLowerCase();
  if (!payload || !value || !payload._id) return payload;
  const rows = await QuestionReport.find({
    companyId: payload._id,
    "reportedBy.email": value,
    status: { $ne: "withdrawn" },
  })
    .select("questionId status")
    .lean();
  const myQuestionReports = {};
  for (const row of rows) {
    myQuestionReports[String(row.questionId)] = {
      reportId: String(row._id),
      status: studentFacingStatus(row.status),
    };
  }
  return { ...payload, myQuestionReports };
}

/**
 * How many reports a student has used in the last 7 days. Resolved, ignored and withdrawn
 * reports all count, so the weekly cap cannot be dodged by undoing.
 */
export async function getReportQuota(email) {
  const value = String(email || "").trim().toLowerCase();
  const since = new Date(Date.now() - WINDOW_MS);
  const recent = await QuestionReport.find({
    "reportedBy.email": value,
    createdAt: { $gte: since },
  })
    .select("createdAt")
    .sort({ createdAt: 1 })
    .lean();
  const used = recent.length;
  // The oldest report in the window ages out first, which frees up a slot.
  const resetAt = used > 0 ? new Date(new Date(recent[0].createdAt).getTime() + WINDOW_MS) : null;
  return {
    limit: QUESTION_REPORTS_PER_WEEK,
    used,
    remaining: Math.max(0, QUESTION_REPORTS_PER_WEEK - used),
    resetAt,
  };
}

function parseStatusFilter(status) {
  const value = String(status || "open").trim().toLowerCase();
  if (value === "all") return null;
  return ADMIN_STATUSES.includes(value) ? value : "open";
}

async function openCountsByQuestion(questionIds) {
  if (!questionIds.length) return new Map();
  const rows = await QuestionReport.aggregate([
    { $match: { questionId: { $in: questionIds }, status: "open" } },
    { $group: { _id: "$questionId", count: { $sum: 1 } } },
  ]);
  return new Map(rows.map((row) => [String(row._id), row.count]));
}

function mapReportRow(doc, openCounts) {
  const row = doc.toObject ? doc.toObject() : { ...doc };
  return {
    ...row,
    _id: String(row._id),
    companyId: String(row.companyId),
    questionId: String(row.questionId),
    sameQuestionOpenCount: openCounts?.get(String(row.questionId)) ?? 0,
  };
}

export async function listQuestionReports({ status, page = 1, limit = 25 }) {
  const filter = {};
  const statusFilter = parseStatusFilter(status);
  filter.status = statusFilter ? statusFilter : { $ne: "withdrawn" };

  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 25));

  const [docs, total, grouped] = await Promise.all([
    QuestionReport.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit),
    QuestionReport.countDocuments(filter),
    QuestionReport.aggregate([
      { $match: { status: { $in: ADMIN_STATUSES } } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
  ]);

  const counts = { open: 0, resolved: 0, ignored: 0 };
  for (const row of grouped) {
    if (row?._id in counts) counts[row._id] = row.count;
  }
  const openCounts = await openCountsByQuestion(docs.map((doc) => doc.questionId));

  return {
    reports: docs.map((doc) => mapReportRow(doc, openCounts)),
    total,
    page: safePage,
    limit: safeLimit,
    counts,
  };
}

export async function getQuestionReport(reportId) {
  const doc = await QuestionReport.findById(asObjectId(reportId, "report"));
  if (!doc || doc.status === "withdrawn") {
    throw httpError(404, "Report not found. The student may have withdrawn it.");
  }
  const [openCounts, question] = await Promise.all([
    openCountsByQuestion([doc.questionId]),
    findQuestion(doc.companyId, doc.field, doc.questionId),
  ]);
  return { ...mapReportRow(doc, openCounts), questionExists: Boolean(question) };
}

const ACTION_TO_STATUS = {
  resolve: "resolved",
  ignore: "ignored",
  reopen: "open",
};

export async function updateQuestionReportStatus(
  reportId,
  { action, note, resolveSimilar },
  admin
) {
  const status = ACTION_TO_STATUS[String(action || "").trim().toLowerCase()];
  if (!status) throw httpError(400, "Action must be resolve, ignore or reopen");

  const reportOid = asObjectId(reportId, "report");
  const report = await QuestionReport.findById(reportOid);
  if (!report || report.status === "withdrawn") {
    throw httpError(404, "Report not found. The student may have withdrawn it.");
  }

  const adminNote = String(note || "").trim().slice(0, 1000);
  const person = personFromUser(admin);

  if (status === "open") {
    try {
      report.status = "open";
      report.resolvedBy = undefined;
      report.resolvedAt = null;
      await report.save();
    } catch (error) {
      if (error?.code === 11000) {
        throw httpError(409, "This student already has another open report on this question");
      }
      throw error;
    }
    return { updated: 1 };
  }

  const patch = {
    status,
    resolvedBy: person,
    resolvedAt: new Date(),
    adminNote,
  };
  const filter =
    resolveSimilar === true
      ? { questionId: report.questionId, status: "open" }
      : { _id: reportOid };
  const result = await QuestionReport.updateMany(filter, { $set: patch });
  // Reports already closed keep their original outcome, but the clicked one always updates.
  if (resolveSimilar === true && report.status !== "open") {
    await QuestionReport.updateOne({ _id: reportOid }, { $set: patch });
    return { updated: result.modifiedCount + 1 };
  }
  return { updated: result.modifiedCount };
}

export function countOpenQuestionReports() {
  return QuestionReport.countDocuments({ status: "open" });
}
