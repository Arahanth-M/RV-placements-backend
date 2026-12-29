import mongoose from "mongoose";

/**
 * Per-student interview-question progress for /general.
 * One document per user + company. Writes never touch company or question collections.
 */
const companyInterviewProgressSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, trim: true },
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },
    doneQuestionIds: { type: [String], default: [] },
  },
  { timestamps: true }
);

companyInterviewProgressSchema.index({ userId: 1, companyId: 1 }, { unique: true });
companyInterviewProgressSchema.index({ userId: 1 });

const CompanyInterviewProgress =
  mongoose.models.CompanyInterviewProgress ||
  mongoose.model(
    "CompanyInterviewProgress",
    companyInterviewProgressSchema,
    "company_interview_questions_progress"
  );

export default CompanyInterviewProgress;
