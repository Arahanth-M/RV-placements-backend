import mongoose from "mongoose";

const { Schema } = mongoose;

export const JOB_SOURCES = Object.freeze(["adzuna", "admin", "greenhouse", "lever", "ashby"]);
export const JOB_STATUSES = Object.freeze(["open", "expired", "hidden"]);
export const JOB_EXPERIENCE_LEVELS = Object.freeze(["intern", "entry", "mid", "senior", "unknown"]);

/** Days an expired listing is kept before MongoDB's TTL monitor deletes it. */
export const EXPIRED_JOB_RETENTION_DAYS = 30;

/**
 * Public job listings shown on /general/jobs. Only display fields are stored:
 * no raw provider payloads and no full job descriptions (Adzuna terms).
 */
const jobOpeningSchema = new Schema(
  {
    source: { type: String, enum: JOB_SOURCES, required: true },
    externalId: { type: String, required: true, trim: true },

    title: { type: String, required: true, trim: true, maxlength: 300 },
    company: {
      name: { type: String, trim: true, maxlength: 200, default: "" },
      companyStaticId: { type: Schema.Types.ObjectId, ref: "CompanyStatic", default: null },
    },
    location: {
      display: { type: String, trim: true, maxlength: 200, default: "" },
      city: { type: String, trim: true, maxlength: 100, default: "" },
      state: { type: String, trim: true, maxlength: 100, default: "" },
      country: { type: String, trim: true, maxlength: 100, default: "India" },
      isRemote: { type: Boolean, default: false },
    },
    descriptionSnippet: { type: String, trim: true, maxlength: 600, default: "" },
    category: {
      tag: { type: String, trim: true, maxlength: 100, default: "" },
      label: { type: String, trim: true, maxlength: 100, default: "" },
    },
    experienceLevel: { type: String, enum: JOB_EXPERIENCE_LEVELS, default: "unknown" },
    contractTime: { type: String, enum: ["full_time", "part_time", null], default: null },
    contractType: { type: String, enum: ["permanent", "contract", null], default: null },
    salary: {
      /** Annual INR, as Adzuna returns it. */
      min: { type: Number, default: null },
      max: { type: Number, default: null },
      /** Adzuna estimate; never shown publicly (needs Jobsworth attribution). */
      isPredicted: { type: Boolean, default: false },
    },

    /** Provider link, unmodified (Adzuna requires its redirect_url). */
    applyUrl: { type: String, required: true, trim: true, maxlength: 2000 },
    postedAt: { type: Date, required: true },
    applyBy: { type: Date, default: null },

    status: { type: String, enum: JOB_STATUSES, default: "open" },
    firstSeenAt: { type: Date, default: Date.now },
    lastSeenAt: { type: Date, default: Date.now },
    expiredAt: { type: Date, default: null },
    matchedQueries: [{ type: String, trim: true, maxlength: 100 }],
    dedupeKey: { type: String, trim: true, default: "" },
    clickCount: { type: Number, default: 0 },
  },
  { timestamps: true }
);

jobOpeningSchema.index({ source: 1, externalId: 1 }, { unique: true });
jobOpeningSchema.index({ status: 1, postedAt: -1 });
jobOpeningSchema.index({ status: 1, experienceLevel: 1, postedAt: -1 });
jobOpeningSchema.index({ status: 1, "category.tag": 1, postedAt: -1 });
jobOpeningSchema.index({ status: 1, "location.city": 1, postedAt: -1 });
jobOpeningSchema.index({ dedupeKey: 1 });
jobOpeningSchema.index(
  { expiredAt: 1 },
  { expireAfterSeconds: EXPIRED_JOB_RETENTION_DAYS * 24 * 60 * 60 }
);

export default mongoose.models.JobOpening ||
  mongoose.model("JobOpening", jobOpeningSchema, "job_openings");
