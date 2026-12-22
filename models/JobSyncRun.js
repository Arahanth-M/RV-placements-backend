import mongoose from "mongoose";

const { Schema } = mongoose;

export const JOB_SYNC_RUN_STATUSES = Object.freeze([
  "running",
  "success",
  "partial",
  "failed",
  "skipped_budget",
]);

/** One document per job-provider sync. `apiCalls` is summed to enforce the Adzuna quota. */
const jobSyncRunSchema = new Schema(
  {
    source: { type: String, required: true, trim: true },
    trigger: { type: String, trim: true, default: "schedule" },
    status: { type: String, enum: JOB_SYNC_RUN_STATUSES, default: "running" },
    startedAt: { type: Date, default: Date.now },
    finishedAt: { type: Date, default: null },
    apiCalls: { type: Number, default: 0 },
    fetched: { type: Number, default: 0 },
    inserted: { type: Number, default: 0 },
    updated: { type: Number, default: 0 },
    skipped: { type: Number, default: 0 },
    expired: { type: Number, default: 0 },
    queries: [
      {
        _id: false,
        query: { type: String, trim: true },
        page: { type: Number },
        count: { type: Number, default: 0 },
        error: { type: String, trim: true, default: "" },
      },
    ],
    error: { type: String, trim: true, default: "" },
  },
  { timestamps: false }
);

jobSyncRunSchema.index({ source: 1, startedAt: -1 });
jobSyncRunSchema.index({ startedAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 });

export default mongoose.models.JobSyncRun ||
  mongoose.model("JobSyncRun", jobSyncRunSchema, "job_sync_runs");
