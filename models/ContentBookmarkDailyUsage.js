import mongoose from "mongoose";

/**
 * Per-student bookmark actions for one Asia/Kolkata calendar day.
 * Unmarking does not decrement this count, so bookmark/undo loops cannot reset the cap.
 */
const contentBookmarkDailyUsageSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, trim: true },
    dayKey: { type: String, required: true, trim: true },
    count: { type: Number, required: true, default: 0, min: 0 },
  },
  { timestamps: true }
);

contentBookmarkDailyUsageSchema.index({ userId: 1, dayKey: 1 }, { unique: true });

const ContentBookmarkDailyUsage =
  mongoose.models.ContentBookmarkDailyUsage ||
  mongoose.model(
    "ContentBookmarkDailyUsage",
    contentBookmarkDailyUsageSchema,
    "content_bookmark_daily_usage"
  );

export default ContentBookmarkDailyUsage;
