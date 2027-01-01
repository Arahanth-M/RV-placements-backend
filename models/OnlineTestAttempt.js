import mongoose from "mongoose";

export const VIOLATION_TYPES = ["fullscreen_exit", "tab_hidden", "window_blur"];
export const SUBMIT_REASONS = ["manual", "time_up", "violations", "left", "disconnected"];

const questionOrderSchema = new mongoose.Schema(
  {
    questionId: { type: mongoose.Schema.Types.ObjectId, required: true },
    optionOrder: { type: [String], default: [] },
    multipleCorrect: { type: Boolean, default: false },
  },
  { _id: false }
);

const answerSchema = new mongoose.Schema(
  {
    questionId: { type: mongoose.Schema.Types.ObjectId, required: true },
    selectedOptionIds: { type: [String], default: [] },
    visited: { type: Boolean, default: false },
    markedForReview: { type: Boolean, default: false },
    updatedAt: { type: Date, default: null },
  },
  { _id: false }
);

const violationSchema = new mongoose.Schema(
  {
    type: { type: String, enum: VIOLATION_TYPES, required: true },
    at: { type: Date, required: true },
    detail: { type: String, trim: true, maxlength: 200, default: "" },
  },
  { _id: false }
);

/** One declaration line exactly as the student saw and ticked it. */
const consentItemSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, trim: true },
    text: { type: String, required: true, trim: true, maxlength: 600 },
    accepted: { type: Boolean, required: true },
  },
  { _id: false }
);

/** One student's attempt at one online test (one attempt per user per test). */
const onlineTestAttemptSchema = new mongoose.Schema(
  {
    testId: { type: mongoose.Schema.Types.ObjectId, ref: "OnlineTest", required: true },
    userId: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true },
    nameEntered: { type: String, required: true, trim: true, maxlength: 120 },
    institutionCode: { type: String, required: true, trim: true },
    institutionName: { type: String, required: true, trim: true },
    consent: {
      accepted: { type: Boolean, required: true },
      acceptedAt: { type: Date, required: true },
      version: { type: String, required: true },
      items: { type: [consentItemSchema], default: [] },
    },
    status: { type: String, enum: ["in_progress", "submitted"], default: "in_progress" },
    startedAt: { type: Date, required: true },
    deadlineAt: { type: Date, required: true },
    /** Last successful in-test heartbeat. Used to detect a disconnect. */
    lastSeenAt: { type: Date, default: null },
    submittedAt: { type: Date, default: null },
    submitReason: { type: String, enum: [...SUBMIT_REASONS, null], default: null },
    questionOrder: { type: [questionOrderSchema], default: [] },
    answers: { type: [answerSchema], default: [] },
    violations: { type: [violationSchema], default: [] },
    violationCount: { type: Number, default: 0 },
    score: { type: Number, default: null },
    /** Set after the student pays the separate ₹49 review unlock for this attempt. */
    reviewUnlockedAt: { type: Date, default: null },
    totalQuestions: { type: Number, required: true },
    timeTakenSeconds: { type: Number, default: null },
    isShortlisted: { type: Boolean, default: false },
    shortlistedAt: { type: Date, default: null },
    shortlistedByEmail: { type: String, trim: true, default: "" },
    userAgent: { type: String, trim: true, maxlength: 400, default: "" },
  },
  { timestamps: true }
);

onlineTestAttemptSchema.index({ testId: 1, userId: 1 }, { unique: true });
onlineTestAttemptSchema.index({ testId: 1, status: 1, deadlineAt: 1 });

export default mongoose.model(
  "OnlineTestAttempt",
  onlineTestAttemptSchema,
  "online_test_attempts"
);
