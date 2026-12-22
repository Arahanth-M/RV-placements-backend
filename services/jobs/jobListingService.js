import mongoose from "mongoose";
import JobOpening, { JOB_EXPERIENCE_LEVELS } from "../../models/JobOpening.js";
import { latestSuccessfulSync } from "./jobSyncService.js";

export const JOBS_DEFAULT_PAGE_SIZE = 20;
export const JOBS_MAX_PAGE_SIZE = 50;
const MAX_SEARCH_LENGTH = 100;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function cleanParam(value, max = 100) {
  return String(value ?? "").trim().slice(0, max);
}

/** Fields safe for anonymous visitors. Predicted salaries are dropped (Adzuna Jobsworth terms). */
export function toPublicJob(doc) {
  const salary =
    doc.salary && !doc.salary.isPredicted && (doc.salary.min || doc.salary.max)
      ? { min: doc.salary.min ?? null, max: doc.salary.max ?? null, currency: "INR", period: "year" }
      : null;
  return {
    id: String(doc._id),
    source: doc.source,
    title: doc.title,
    company: doc.company?.name || "",
    location: {
      display: doc.location?.display || "",
      city: doc.location?.city || "",
      state: doc.location?.state || "",
      isRemote: Boolean(doc.location?.isRemote),
    },
    descriptionSnippet: doc.descriptionSnippet || "",
    category: doc.category?.label || "",
    categoryTag: doc.category?.tag || "",
    experienceLevel: doc.experienceLevel || "unknown",
    contractTime: doc.contractTime || null,
    contractType: doc.contractType || null,
    salary,
    applyUrl: doc.applyUrl,
    postedAt: doc.postedAt,
    applyBy: doc.applyBy || null,
  };
}

export function buildPublicJobFilter(query = {}) {
  const filter = { status: "open" };
  const q = cleanParam(query.q, MAX_SEARCH_LENGTH);
  if (q) {
    const re = new RegExp(escapeRegex(q), "i");
    filter.$or = [{ title: re }, { "company.name": re }];
  }
  const city = cleanParam(query.city);
  if (city) filter["location.city"] = new RegExp(`^${escapeRegex(city)}$`, "i");
  const level = cleanParam(query.level);
  if (JOB_EXPERIENCE_LEVELS.includes(level)) filter.experienceLevel = level;
  const category = cleanParam(query.category);
  if (category) filter["category.tag"] = category;
  if (String(query.remote) === "1" || String(query.remote) === "true") {
    filter["location.isRemote"] = true;
  }
  return filter;
}

/**
 * @param {{ q?: string, city?: string, level?: string, category?: string, remote?: string, page?: string|number, pageSize?: string|number }} query
 */
export async function listPublicJobs(query = {}) {
  const pageSize = Math.min(
    Math.max(Math.floor(Number(query.pageSize)) || JOBS_DEFAULT_PAGE_SIZE, 1),
    JOBS_MAX_PAGE_SIZE
  );
  const page = Math.max(Math.floor(Number(query.page)) || 1, 1);
  const filter = buildPublicJobFilter(query);

  const [docs, total] = await Promise.all([
    JobOpening.find(filter)
      .sort({ postedAt: -1, _id: -1 })
      .skip((page - 1) * pageSize)
      .limit(pageSize)
      .lean(),
    JobOpening.countDocuments(filter),
  ]);

  return {
    jobs: docs.map(toPublicJob),
    page,
    pageSize,
    total,
    totalPages: Math.max(Math.ceil(total / pageSize), 1),
  };
}

/** Dropdown options built from currently open listings. */
export async function getPublicJobFilters() {
  const [cities, categories, lastSync] = await Promise.all([
    JobOpening.aggregate([
      { $match: { status: "open", "location.city": { $ne: "" } } },
      { $group: { _id: "$location.city", count: { $sum: 1 } } },
      { $sort: { count: -1, _id: 1 } },
      { $limit: 40 },
    ]),
    JobOpening.aggregate([
      { $match: { status: "open", "category.tag": { $ne: "" } } },
      { $group: { _id: "$category.tag", label: { $first: "$category.label" }, count: { $sum: 1 } } },
      { $sort: { count: -1, _id: 1 } },
    ]),
    latestSuccessfulSync(),
  ]);
  return {
    cities: cities.map((c) => ({ value: c._id, count: c.count })),
    categories: categories.map((c) => ({ value: c._id, label: c.label || c._id, count: c.count })),
    experienceLevels: JOB_EXPERIENCE_LEVELS.filter((l) => l !== "unknown"),
    lastSyncedAt: lastSync?.finishedAt || null,
  };
}

/** @returns {Promise<boolean>} false when the id is invalid or the job is not open */
export async function recordJobApplyClick(jobId) {
  if (!mongoose.isValidObjectId(jobId)) return false;
  const res = await JobOpening.updateOne(
    { _id: jobId, status: "open" },
    { $inc: { clickCount: 1 } }
  );
  return res.matchedCount > 0;
}

/** Platform admin: hide a junk listing (sync never un-hides it) or restore it. */
export async function setJobHidden(jobId, hidden) {
  if (!mongoose.isValidObjectId(jobId)) return null;
  const update = hidden
    ? { $set: { status: "hidden", expiredAt: null } }
    : { $set: { status: "open", lastSeenAt: new Date(), expiredAt: null } };
  return JobOpening.findByIdAndUpdate(jobId, update, { new: true }).lean();
}
