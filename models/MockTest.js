import mongoose from "mongoose";

export const MOCK_TEST_BANK_SIZE = 20;
export const MOCK_TEST_QUESTIONS_PER_ATTEMPT = 10;
export const MOCK_TEST_DURATION_MINUTES = 15;
export const MOCK_TEST_DEFAULT_MAX_VIOLATIONS = 3;
export const MOCK_TEST_STATUSES = ["published", "archived"];

/** Fixed CS mock tests. Students always see these three; they are not created from the hiring-test form. */
const mockTestSchema = new mongoose.Schema(
  {
    slug: { type: String, required: true, trim: true, lowercase: true, unique: true, maxlength: 40 },
    title: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, trim: true, maxlength: 2000, default: "" },
    bankTag: { type: String, required: true, trim: true, lowercase: true, maxlength: 80 },
    durationMinutes: { type: Number, default: MOCK_TEST_DURATION_MINUTES, min: 1 },
    questionsPerAttempt: { type: Number, default: MOCK_TEST_QUESTIONS_PER_ATTEMPT, min: 1 },
    bankSize: { type: Number, default: MOCK_TEST_BANK_SIZE, min: 1 },
    maxViolations: { type: Number, default: MOCK_TEST_DEFAULT_MAX_VIOLATIONS, min: 1, max: 20 },
    sortOrder: { type: Number, default: 0 },
    status: { type: String, enum: MOCK_TEST_STATUSES, default: "published" },
  },
  { timestamps: true }
);

mockTestSchema.index({ sortOrder: 1 });

export default mongoose.model("MockTest", mockTestSchema, "mock_tests");
