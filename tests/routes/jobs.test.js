import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../../server.js";
import { config } from "../../config/constants.js";
import JobOpening from "../../models/JobOpening.js";

const BASE = "/api/jobs";

function cookieFor(claims) {
  const token = jwt.sign(
    { _id: "507f1f77bcf86cd799439011", role: "student", isAdminSession: false, ...claims },
    config.JWT_SECRET,
    { expiresIn: "1h" }
  );
  return `token=${token}`;
}

const studentCookie = cookieFor({ userId: "student-1", email: "student1@gmail.com" });
const adminCookie = cookieFor({
  userId: "owner-google",
  email: "owner@gmail.com",
  role: "admin",
  isAdminSession: true,
  isSuperAdmin: true,
  adminScope: "platform",
});

function job(externalId, overrides = {}) {
  return {
    source: "adzuna",
    externalId,
    title: `Software Engineer ${externalId}`,
    company: { name: `Company ${externalId}` },
    location: { display: "Bengaluru, Karnataka", city: "Bengaluru", state: "Karnataka" },
    category: { tag: "it-jobs", label: "IT Jobs" },
    experienceLevel: "entry",
    applyUrl: `https://www.adzuna.in/details/${externalId}`,
    postedAt: new Date("2026-12-20T00:00:00Z"),
    ...overrides,
  };
}

describe("GET /api/jobs (public)", () => {
  beforeEach(async () => {
    await JobOpening.create([
      job("1", { postedAt: new Date("2026-12-21T00:00:00Z") }),
      job("2", {
        title: "Data Analyst Intern",
        experienceLevel: "intern",
        location: { display: "Hyderabad, Telangana", city: "Hyderabad", isRemote: true },
        salary: { min: 120000, max: 240000, isPredicted: false },
      }),
      job("3", { salary: { min: 500000, max: 700000, isPredicted: true } }),
      job("hidden", { status: "hidden" }),
      job("expired", { status: "expired" }),
    ]);
  });

  it("lists open jobs without login, newest first", async () => {
    const res = await request(app).get(BASE);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    expect(res.body.jobs[0].title).toBe("Software Engineer 1");
    expect(res.body.jobs.map((j) => j.title)).not.toContain("Software Engineer hidden");
    expect(res.body.jobs[0]).toEqual(
      expect.objectContaining({ company: "Company 1", applyUrl: "https://www.adzuna.in/details/1" })
    );
    expect(res.body.jobs[0]).not.toHaveProperty("clickCount");
  });

  it("filters by search, city, level, and remote", async () => {
    const bySearch = await request(app).get(BASE).query({ q: "analyst" });
    expect(bySearch.body.jobs.map((j) => j.title)).toEqual(["Data Analyst Intern"]);

    const byCity = await request(app).get(BASE).query({ city: "hyderabad" });
    expect(byCity.body.total).toBe(1);

    const byLevel = await request(app).get(BASE).query({ level: "intern" });
    expect(byLevel.body.total).toBe(1);

    const remote = await request(app).get(BASE).query({ remote: "1" });
    expect(remote.body.total).toBe(1);
  });

  it("treats search input as literal text", async () => {
    const res = await request(app).get(BASE).query({ q: ".*" });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(0);
  });

  it("shows real salaries and hides predicted ones", async () => {
    const res = await request(app).get(BASE);
    const byTitle = Object.fromEntries(res.body.jobs.map((j) => [j.title, j]));
    expect(byTitle["Data Analyst Intern"].salary).toEqual({
      min: 120000,
      max: 240000,
      currency: "INR",
      period: "year",
    });
    expect(byTitle["Software Engineer 3"].salary).toBeNull();
  });

  it("paginates with a capped page size", async () => {
    const res = await request(app).get(BASE).query({ pageSize: 500, page: 1 });
    expect(res.body.pageSize).toBe(50);
    const page2 = await request(app).get(BASE).query({ pageSize: 2, page: 2 });
    expect(page2.body.jobs).toHaveLength(1);
    expect(page2.body.totalPages).toBe(2);
  });

  it("returns filter options from open jobs", async () => {
    const res = await request(app).get(`${BASE}/filters`);
    expect(res.status).toBe(200);
    expect(res.body.cities.map((c) => c.value)).toEqual(["Bengaluru", "Hyderabad"]);
    expect(res.body.categories[0]).toEqual({ value: "it-jobs", label: "IT Jobs", count: 3 });
  });
});

describe("POST /api/jobs/:id/click", () => {
  it("counts clicks on open jobs without login", async () => {
    const doc = await JobOpening.create(job("1"));
    const res = await request(app).post(`${BASE}/${doc._id}/click`);
    expect(res.status).toBe(200);
    expect((await JobOpening.findById(doc._id).lean()).clickCount).toBe(1);
  });

  it("returns 404 for invalid or non-open jobs", async () => {
    const hidden = await JobOpening.create(job("h", { status: "hidden" }));
    expect((await request(app).post(`${BASE}/not-an-id/click`)).status).toBe(404);
    expect((await request(app).post(`${BASE}/${hidden._id}/click`)).status).toBe(404);
  });
});

describe("admin job routes", () => {
  it("rejects anonymous and student users", async () => {
    expect((await request(app).get(`${BASE}/admin/sync-runs`)).status).toBe(401);
    const res = await request(app).get(`${BASE}/admin/sync-runs`).set("Cookie", [studentCookie]);
    expect(res.status).toBe(403);
  });

  it("lets a platform admin hide and restore a listing", async () => {
    const doc = await JobOpening.create(job("1"));
    const hide = await request(app)
      .patch(`${BASE}/admin/${doc._id}/visibility`)
      .set("Cookie", [adminCookie])
      .send({ hidden: true });
    expect(hide.status).toBe(200);
    expect(hide.body.job.status).toBe("hidden");
    expect((await request(app).get(BASE)).body.total).toBe(0);

    const restore = await request(app)
      .patch(`${BASE}/admin/${doc._id}/visibility`)
      .set("Cookie", [adminCookie])
      .send({ hidden: false });
    expect(restore.body.job.status).toBe("open");
  });
});
