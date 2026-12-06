import mongoose from "mongoose";

/** Question lists a student can report on (/general platform content only). */
export const QUESTION_REPORT_FIELDS = ["onlineQuestions", "interviewQuestions"];

/** Fixed reasons a student picks from (no free text). Keep in sync with the frontend list. */
export const QUESTION_REPORT_REASONS = [
  "wrong_answer",
  "wrong_question",
  "unclear",
  "duplicate",
  "wrong_category",
  "doubt",
  "other",
];

/**
 * `withdrawn` = the student undid their report. It is hidden everywhere but still counts toward
 * their weekly report limit, so undoing cannot be used to dodge the cap.
 */
export const QUESTION_REPORT_STATUSES = ["open", "resolved", "ignored", "withdrawn"];

const personSchema = new mongoose.Schema(
  {
    userId: { type: String, trim: true, default: "" },
    name: { type: String, trim: true, default: "" },
    email: { type: String, trim: true, lowercase: true, default: "" },
  },
  { _id: false }
);

const questionReportSchema = new mongoose.Schema(
  {
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CompanyStatic",
      required: true,
    },
    companyName: { type: String, trim: true, default: "" },
    /** Which list inside CompanyPlatformContent the question lives in. */
    field: { type: String, enum: QUESTION_REPORT_FIELDS, required: true },
    /** `_id` of the question subdocument (stable, unlike a list index). */
    questionId: { type: mongoose.Schema.Types.ObjectId, required: true },
    /** Question text when it was reported, so the report still reads well after edits. */
    questionSnapshot: { type: String, trim: true, default: "", maxlength: 2000 },
    prepRoleKey: { type: String, trim: true, default: "" },
    reason: { type: String, enum: QUESTION_REPORT_REASONS, required: true },
    reportedBy: { type: personSchema, required: true },
    status: {
      type: String,
      enum: QUESTION_REPORT_STATUSES,
      default: "open",
    },
    resolvedBy: { type: personSchema, default: undefined },
    resolvedAt: { type: Date, default: null },
    adminNote: { type: String, trim: true, default: "", maxlength: 1000 },
  },
  { timestamps: true }
);

questionReportSchema.index({ status: 1, createdAt: -1 });
questionReportSchema.index({ questionId: 1, status: 1 });
// One open report per student per question; a student can report again once it is closed.
questionReportSchema.index(
  { questionId: 1, "reportedBy.email": 1 },
  { unique: true, partialFilterExpression: { status: "open" } }
);

const QuestionReport = mongoose.model(
  "QuestionReport",
  questionReportSchema,
  "question_reports"
);

export default QuestionReport;
