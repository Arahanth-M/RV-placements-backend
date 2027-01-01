import mongoose from "mongoose";

export const ONLINE_TEST_MIN_QUESTIONS = 45;
export const ONLINE_TEST_MAX_QUESTIONS = 60;
export const ONLINE_TEST_DURATION_MINUTES = 60;
export const ONLINE_TEST_DEFAULT_MAX_VIOLATIONS = 3;
export const ONLINE_TEST_STATUSES = ["draft", "published", "archived"];
export const ACCESS_CODE_RE = /^\d{6}$/;
/** Students may start only until this many minutes before closesAt. */
export const ONLINE_TEST_LAST_START_LEAD_MINUTES = 30;
/** A disconnected student has this long to reconnect before the attempt is submitted. */
export const ONLINE_TEST_DISCONNECT_GRACE_MS = 30_000;
/** If a bank has Python questions, each new hiring test includes at least this many. */
export const ONLINE_TEST_MIN_PYTHON_QUESTIONS = 10;
export const ONLINE_TEST_PYTHON_TOPIC = "python";

/**
 * A scheduled hiring test for one institution. Students may start from opensAt
 * until 30 minutes before closesAt, and always get the full durationMinutes from
 * their own start. Only students who enter this test's accessCode can start it.
 */
const onlineTestSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, trim: true, maxlength: 2000, default: "" },
    institutionName: { type: String, required: true, trim: true, minlength: 2, maxlength: 160 },
    accessCode: { type: String, required: true, trim: true, match: ACCESS_CODE_RE },
    opensAt: { type: Date, required: true },
    closesAt: { type: Date, required: true },
    durationMinutes: { type: Number, default: ONLINE_TEST_DURATION_MINUTES, min: 1 },
    bankTag: { type: String, trim: true, lowercase: true, default: "" },
    questionIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: "OnlineTestQuestion" }],
      validate: {
        validator: (arr) =>
          Array.isArray(arr) &&
          arr.length >= ONLINE_TEST_MIN_QUESTIONS &&
          arr.length <= ONLINE_TEST_MAX_QUESTIONS,
        message: `A test needs ${ONLINE_TEST_MIN_QUESTIONS}-${ONLINE_TEST_MAX_QUESTIONS} questions.`,
      },
    },
    maxViolations: { type: Number, default: ONLINE_TEST_DEFAULT_MAX_VIOLATIONS, min: 1, max: 20 },
    status: { type: String, enum: ONLINE_TEST_STATUSES, default: "draft" },
    createdByEmail: { type: String, trim: true, default: "" },
  },
  { timestamps: true }
);

onlineTestSchema.index({ status: 1, closesAt: 1 });
onlineTestSchema.index(
  { accessCode: 1 },
  { unique: true, partialFilterExpression: { accessCode: { $type: "string" } } }
);

export default mongoose.model("OnlineTest", onlineTestSchema, "online_tests");
