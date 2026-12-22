/**
 * Adzuna job sync settings. Users only ever read our stored copy (`job_openings`);
 * the sync is the only code that calls Adzuna, so these numbers bound API usage.
 */

export const ADZUNA_API_BASE = "https://api.adzuna.com/v1/api";

/** Adzuna category tags synced each run (newest first). List live tags with `npm run jobs:categories`. */
export const ADZUNA_SYNC_CATEGORIES = Object.freeze([
  "it-jobs",
  "engineering-jobs",
  "graduate-jobs",
  "accounting-finance-jobs",
  "sales-jobs",
  "hr-jobs",
  "pr-advertising-marketing-jobs",
  "customer-services-jobs",
  "consultancy-jobs",
  "scientific-qa-jobs",
  "admin-jobs",
  "teaching-jobs",
]);

function positiveIntEnv(name, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = Number(process.env[name]);
  if (Number.isInteger(raw) && raw >= min && raw <= max) return raw;
  return fallback;
}

export function adzunaSyncSettings() {
  return {
    country: String(process.env.ADZUNA_COUNTRY || "in").trim().toLowerCase() || "in",
    categories: ADZUNA_SYNC_CATEGORIES,
    pagesPerCategory: positiveIntEnv("ADZUNA_PAGES_PER_CATEGORY", 1, { max: 10 }),
    resultsPerPage: 50,
    maxDaysOld: positiveIntEnv("ADZUNA_MAX_DAYS_OLD", 7, { max: 60 }),
    intervalHours: positiveIntEnv("ADZUNA_SYNC_INTERVAL_HOURS", 6, { max: 72 }),
    dailyCallBudget: positiveIntEnv("ADZUNA_DAILY_CALL_BUDGET", 100),
    monthlyCallBudget: positiveIntEnv("ADZUNA_MONTHLY_CALL_BUDGET", 2500),
    /** Listings not returned by any sync for this long are marked expired. */
    expireAfterDays: positiveIntEnv("JOB_EXPIRE_AFTER_DAYS", 5, { max: 60 }),
    requestTimeoutMs: 15_000,
  };
}
