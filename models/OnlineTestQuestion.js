import mongoose from "mongoose";

export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 6;

const optionSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, trim: true, maxlength: 16 },
    text: { type: String, required: true, trim: true, maxlength: 2000 },
  },
  { _id: false }
);

/**
 * Hiring-test MCQ. `correctOptionIds` must never be sent to students;
 * questions with more than one correct option are graded all-or-nothing.
 */
const onlineTestQuestionSchema = new mongoose.Schema(
  {
    text: { type: String, required: true, trim: true, maxlength: 8000 },
    options: {
      type: [optionSchema],
      validate: {
        validator: (arr) =>
          Array.isArray(arr) &&
          arr.length >= MIN_OPTIONS &&
          arr.length <= MAX_OPTIONS &&
          new Set(arr.map((o) => o.id)).size === arr.length,
        message: `A question needs ${MIN_OPTIONS}-${MAX_OPTIONS} options with unique ids.`,
      },
    },
    correctOptionIds: {
      type: [String],
      validate: {
        validator(arr) {
          if (!Array.isArray(arr) || arr.length < 1) return false;
          const ids = new Set((this.options || []).map((o) => o.id));
          return arr.every((id) => ids.has(id));
        },
        message: "correctOptionIds must reference at least one existing option id.",
      },
    },
    /** Groups questions into a bank that a test draws from (e.g. "aptitude-dec-2026"). */
    bankTag: { type: String, required: true, trim: true, lowercase: true, maxlength: 80 },
    /** Optional subject tag used when a hiring test must include a topic quota, e.g. "python". */
    topic: { type: String, trim: true, lowercase: true, maxlength: 40, default: "" },
    isActive: { type: Boolean, default: true },
    /** Shown after a practice mock is submitted. Never send this while a test is in progress. */
    explanation: { type: String, trim: true, maxlength: 4000, default: "" },
  },
  { timestamps: true }
);

onlineTestQuestionSchema.index({ bankTag: 1, isActive: 1 });
onlineTestQuestionSchema.index({ bankTag: 1, isActive: 1, topic: 1 });

export default mongoose.model(
  "OnlineTestQuestion",
  onlineTestQuestionSchema,
  "online_test_questions"
);
