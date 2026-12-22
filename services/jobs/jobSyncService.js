import JobOpening from "../../models/JobOpening.js";
import JobSyncRun from "../../models/JobSyncRun.js";
import { adzunaSyncSettings } from "../../config/jobSync.js";
import { isAdzunaConfigured, searchAdzunaJobs } from "./adzunaClient.js";
import { normalizeAdzunaJob } from "./jobNormalizer.js";

const SOURCE = "adzuna";
const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const FATAL_ERROR_CODES = new Set(["auth_failed", "rate_limited", "not_configured"]);

export function istStartOfDay(now) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - IST_OFFSET_MS);
}

export function istStartOfMonth(now) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  ist.setUTCDate(1);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - IST_OFFSET_MS);
}

async function apiCallsSince(since) {
  const [row] = await JobSyncRun.aggregate([
    { $match: { source: SOURCE, startedAt: { $gte: since } } },
    { $group: { _id: null, total: { $sum: "$apiCalls" } } },
  ]);
  return Number(row?.total) || 0;
}

/** Dotted $set paths so Mongoose upsert defaults (e.g. company.companyStaticId) never conflict. */
function flattenForSet(obj, prefix = "", out = {}) {
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !(value instanceof Date) && !Array.isArray(value)) {
      flattenForSet(value, path, out);
    } else {
      out[path] = value;
    }
  }
  return out;
}

function runSummary(run) {
  return {
    runId: String(run._id),
    status: run.status,
    apiCalls: run.apiCalls,
    fetched: run.fetched,
    inserted: run.inserted,
    updated: run.updated,
    skipped: run.skipped,
    expired: run.expired,
    error: run.error || "",
  };
}

/**
 * Fetch the newest Adzuna listings per category into `job_openings`, then expire stale ones.
 * The only code path that calls Adzuna; refuses to run past the configured call budgets.
 * @param {{ trigger?: string, fetchImpl?: typeof fetch, now?: Date }} [opts]
 */
export async function runAdzunaSync({ trigger = "schedule", fetchImpl, now } = {}) {
  if (!isAdzunaConfigured()) {
    return { status: "not_configured" };
  }
  const settings = adzunaSyncSettings();
  const startedAt = now || new Date();
  const plannedCalls = settings.categories.length * settings.pagesPerCategory;

  const [usedToday, usedThisMonth] = await Promise.all([
    apiCallsSince(istStartOfDay(startedAt)),
    apiCallsSince(istStartOfMonth(startedAt)),
  ]);
  if (
    usedToday + plannedCalls > settings.dailyCallBudget ||
    usedThisMonth + plannedCalls > settings.monthlyCallBudget
  ) {
    const skippedRun = await JobSyncRun.create({
      source: SOURCE,
      trigger,
      status: "skipped_budget",
      startedAt,
      finishedAt: startedAt,
      error: `Budget: ${usedToday}/${settings.dailyCallBudget} today, ${usedThisMonth}/${settings.monthlyCallBudget} this month, run needs ${plannedCalls}`,
    });
    return runSummary(skippedRun);
  }

  const run = await JobSyncRun.create({ source: SOURCE, trigger, status: "running", startedAt });
  const byExternalId = new Map();
  const queries = [];
  let apiCalls = 0;
  let fetched = 0;
  let skipped = 0;
  let fatalError = null;

  categoryLoop: for (const category of settings.categories) {
    for (let page = 1; page <= settings.pagesPerCategory; page += 1) {
      apiCalls += 1;
      try {
        const { results } = await searchAdzunaJobs(
          {
            country: settings.country,
            category,
            page,
            maxDaysOld: settings.maxDaysOld,
            resultsPerPage: settings.resultsPerPage,
          },
          { fetchImpl }
        );
        queries.push({ query: category, page, count: results.length });
        fetched += results.length;
        for (const raw of results) {
          const doc = normalizeAdzunaJob(raw);
          if (!doc) {
            skipped += 1;
            continue;
          }
          const existing = byExternalId.get(doc.externalId);
          if (existing) {
            existing.matchedQueries.add(category);
          } else {
            byExternalId.set(doc.externalId, { doc, matchedQueries: new Set([category]) });
          }
        }
        if (results.length < settings.resultsPerPage) break;
      } catch (err) {
        queries.push({ query: category, page, count: 0, error: String(err?.code || "error") });
        if (FATAL_ERROR_CODES.has(err?.code)) {
          fatalError = err;
          break categoryLoop;
        }
        break;
      }
    }
  }

  const unique = [];
  const runKeys = new Set();
  for (const entry of byExternalId.values()) {
    if (runKeys.has(entry.doc.dedupeKey)) {
      skipped += 1;
      continue;
    }
    runKeys.add(entry.doc.dedupeKey);
    unique.push(entry);
  }

  // Same title/company/city already stored under another id (reposted ad): keep the stored one live.
  const reposts = unique.length
    ? await JobOpening.find(
        {
          dedupeKey: { $in: unique.map((e) => e.doc.dedupeKey) },
          externalId: { $nin: unique.map((e) => e.doc.externalId) },
        },
        { _id: 1, dedupeKey: 1 }
      ).lean()
    : [];
  const repostKeys = new Set(reposts.map((r) => r.dedupeKey));
  const toWrite = unique.filter((e) => !repostKeys.has(e.doc.dedupeKey));
  skipped += unique.length - toWrite.length;

  let inserted = 0;
  let updated = 0;
  if (toWrite.length) {
    const result = await JobOpening.bulkWrite(
      toWrite.map(({ doc, matchedQueries }) => ({
        updateOne: {
          filter: { source: SOURCE, externalId: doc.externalId },
          update: {
            $set: { ...flattenForSet(doc), lastSeenAt: startedAt },
            $setOnInsert: { firstSeenAt: startedAt, status: "open" },
            $addToSet: { matchedQueries: { $each: [...matchedQueries] } },
          },
          upsert: true,
        },
      })),
      { ordered: false }
    );
    inserted = result.upsertedCount || 0;
    updated = result.matchedCount || 0;

    await JobOpening.updateMany(
      { source: SOURCE, externalId: { $in: toWrite.map((e) => e.doc.externalId) }, status: "expired" },
      { $set: { status: "open", expiredAt: null } }
    );
  }
  if (reposts.length) {
    await JobOpening.updateMany(
      { _id: { $in: reposts.map((r) => r._id) } },
      { $set: { lastSeenAt: startedAt } }
    );
  }

  const expireBefore = new Date(startedAt.getTime() - settings.expireAfterDays * DAY_MS);
  const expiredResult = await JobOpening.updateMany(
    { source: SOURCE, status: "open", lastSeenAt: { $lt: expireBefore } },
    { $set: { status: "expired", expiredAt: startedAt } }
  );

  const anySucceeded = queries.some((q) => !q.error);
  const anyFailed = queries.some((q) => q.error);
  const status = fatalError
    ? anySucceeded
      ? "partial"
      : "failed"
    : anyFailed
      ? "partial"
      : "success";

  run.set({
    status,
    finishedAt: new Date(),
    apiCalls,
    fetched,
    inserted,
    updated,
    skipped,
    expired: expiredResult.modifiedCount || 0,
    queries,
    error: fatalError ? String(fatalError.code || fatalError.message) : "",
  });
  await run.save();
  return runSummary(run);
}

/** Last finished run that stored data, for "updated X ago" and the startup check. */
export async function latestSuccessfulSync() {
  return JobSyncRun.findOne({ source: SOURCE, status: { $in: ["success", "partial"] } })
    .sort({ startedAt: -1 })
    .lean();
}

export async function recentSyncRuns(limit = 20) {
  return JobSyncRun.find({ source: SOURCE })
    .sort({ startedAt: -1 })
    .limit(Math.min(Math.max(Number(limit) || 20, 1), 100))
    .lean();
}
