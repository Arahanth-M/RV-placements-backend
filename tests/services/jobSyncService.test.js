import JobOpening from "../../models/JobOpening.js";
import JobSyncRun from "../../models/JobSyncRun.js";
import { ADZUNA_SYNC_CATEGORIES } from "../../config/jobSync.js";
import { runAdzunaSync } from "../../services/jobs/jobSyncService.js";

const NOW = new Date("2026-12-22T06:00:00Z");

function rawJob(id, overrides = {}) {
  return {
    id: String(id),
    title: `Software Engineer ${id}`,
    company: { display_name: `Company ${id}` },
    location: { display_name: "Bengaluru, Karnataka", area: ["India", "Karnataka", "Bengaluru"] },
    description: "Build things",
    category: { tag: "it-jobs", label: "IT Jobs" },
    created: "2026-12-21T10:00:00Z",
    redirect_url: `https://www.adzuna.in/details/${id}`,
    salary_is_predicted: "0",
    ...overrides,
  };
}

/** Fake fetch: `byCategory` maps category tag -> results array, or an HTTP status to fail with. */
function fakeFetch(byCategory) {
  const calls = [];
  const impl = async (url) => {
    const category = url.searchParams.get("category");
    calls.push({ category, page: url.pathname.split("/").pop() });
    const value = byCategory[category] ?? [];
    if (typeof value === "number") {
      return { ok: false, status: value, json: async () => ({}) };
    }
    return { ok: true, status: 200, json: async () => ({ count: value.length, results: value }) };
  };
  return { impl, calls };
}

const ENV_KEYS = [
  "ADZUNA_APP_ID",
  "ADZUNA_APP_KEY",
  "ADZUNA_PAGES_PER_CATEGORY",
  "ADZUNA_DAILY_CALL_BUDGET",
  "ADZUNA_MONTHLY_CALL_BUDGET",
];
const savedEnv = {};

beforeAll(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
});

beforeEach(() => {
  process.env.ADZUNA_APP_ID = "test-id";
  process.env.ADZUNA_APP_KEY = "test-key";
  process.env.ADZUNA_PAGES_PER_CATEGORY = "1";
  process.env.ADZUNA_DAILY_CALL_BUDGET = "100";
  process.env.ADZUNA_MONTHLY_CALL_BUDGET = "2500";
});

afterAll(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe("runAdzunaSync", () => {
  it("returns not_configured without credentials and makes no calls", async () => {
    delete process.env.ADZUNA_APP_ID;
    const { impl, calls } = fakeFetch({});
    const result = await runAdzunaSync({ fetchImpl: impl, now: NOW });
    expect(result.status).toBe("not_configured");
    expect(calls).toHaveLength(0);
  });

  it("stores normalized jobs, drops junk, and logs the run", async () => {
    const { impl, calls } = fakeFetch({
      "it-jobs": [rawJob(1), rawJob(2), rawJob(3, { company: { display_name: "Test" } })],
      "graduate-jobs": [rawJob(1)],
    });
    const result = await runAdzunaSync({ fetchImpl: impl, now: NOW });

    expect(calls).toHaveLength(ADZUNA_SYNC_CATEGORIES.length);
    expect(result).toMatchObject({ status: "success", inserted: 2, updated: 0, skipped: 1 });
    expect(result.apiCalls).toBe(ADZUNA_SYNC_CATEGORIES.length);

    const job1 = await JobOpening.findOne({ externalId: "1" }).lean();
    expect(job1.status).toBe("open");
    expect(job1.matchedQueries.sort()).toEqual(["graduate-jobs", "it-jobs"]);
    expect(job1.company.name).toBe("Company 1");
    expect(await JobSyncRun.countDocuments({ status: "success" })).toBe(1);
  });

  it("updates existing jobs, keeps hidden ones hidden, and expires stale ones", async () => {
    await JobOpening.create([
      { ...baseDoc("1"), status: "hidden", lastSeenAt: new Date("2026-12-01T00:00:00Z") },
      { ...baseDoc("old"), lastSeenAt: new Date("2026-12-10T00:00:00Z") },
    ]);
    const { impl } = fakeFetch({ "it-jobs": [rawJob(1), rawJob(2)] });
    const result = await runAdzunaSync({ fetchImpl: impl, now: NOW });

    expect(result).toMatchObject({ inserted: 1, updated: 1, expired: 1 });
    const hidden = await JobOpening.findOne({ externalId: "1" }).lean();
    expect(hidden.status).toBe("hidden");
    expect(hidden.lastSeenAt.toISOString()).toBe(NOW.toISOString());
    const old = await JobOpening.findOne({ externalId: "old" }).lean();
    expect(old.status).toBe("expired");
    expect(old.expiredAt.toISOString()).toBe(NOW.toISOString());
  });

  it("reopens an expired job that shows up again", async () => {
    await JobOpening.create({ ...baseDoc("1"), status: "expired", expiredAt: new Date("2026-12-15") });
    const { impl } = fakeFetch({ "it-jobs": [rawJob(1)] });
    await runAdzunaSync({ fetchImpl: impl, now: NOW });
    const job = await JobOpening.findOne({ externalId: "1" }).lean();
    expect(job.status).toBe("open");
    expect(job.expiredAt).toBeNull();
  });

  it("skips the run when the daily budget would be exceeded", async () => {
    process.env.ADZUNA_DAILY_CALL_BUDGET = "15";
    await JobSyncRun.create({ source: "adzuna", status: "success", startedAt: NOW, apiCalls: 10 });
    const { impl, calls } = fakeFetch({ "it-jobs": [rawJob(1)] });
    const result = await runAdzunaSync({ fetchImpl: impl, now: NOW });
    expect(result.status).toBe("skipped_budget");
    expect(calls).toHaveLength(0);
  });

  it("stops early on auth failure", async () => {
    const { impl, calls } = fakeFetch({ [ADZUNA_SYNC_CATEGORIES[0]]: 401 });
    const result = await runAdzunaSync({ fetchImpl: impl, now: NOW });
    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({ status: "failed", error: "auth_failed", apiCalls: 1 });
  });

  it("marks the run partial when one category fails", async () => {
    const { impl } = fakeFetch({ "it-jobs": [rawJob(1)], "hr-jobs": 500 });
    const result = await runAdzunaSync({ fetchImpl: impl, now: NOW });
    expect(result.status).toBe("partial");
    expect(result.inserted).toBe(1);
  });
});

function baseDoc(externalId) {
  return {
    source: "adzuna",
    externalId,
    title: `Software Engineer ${externalId}`,
    company: { name: `Company ${externalId}` },
    applyUrl: `https://www.adzuna.in/details/${externalId}`,
    postedAt: new Date("2026-12-01T00:00:00Z"),
  };
}
