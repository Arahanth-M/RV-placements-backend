import request from "supertest";
import app from "../../server.js";
import User1 from "../../models/User1.js";
import { signInTestUser } from "../helpers/sessionAuth.js";

async function signAdmin(claims = {}) {
  const email = claims.email || "placement@rvce.edu.in";
  const { cookie } = await signInTestUser(
    {
      email,
      googleId: claims.userId || "admin-google",
      username: "Admin",
    },
    {
      isAdminSession: true,
      adminScope: claims.adminScope,
      isSuperAdmin: claims.isSuperAdmin,
    }
  );
  return cookie.replace(/^token=/, "");
}

describe("platform admin routes", () => {
  it("rejects an unauthenticated stats request", async () => {
    await request(app).get("/api/admin/platform/stats").expect(401);
  });

  it("rejects a campus admin JWT", async () => {
    const token = await signAdmin({ adminScope: "campus", isSuperAdmin: false });
    const response = await request(app)
      .get("/api/admin/platform/stats")
      .set("Cookie", [`token=${token}`])
      .expect(403);
    expect(response.body.error).toMatch(/platform admin/i);
  });

  it("returns stats for a platform owner JWT", async () => {
    const token = await signAdmin({
      email: "owner@gmail.com",
      adminScope: "platform",
      isSuperAdmin: true,
    });
    const response = await request(app)
      .get("/api/admin/platform/stats")
      .set("Cookie", [`token=${token}`])
      .expect(200);
    expect(response.body).toHaveProperty("totalUsers");
    expect(response.body).toHaveProperty("pendingSubmissions");
    expect(response.body).toHaveProperty("onboardingOpen");
  });

  it("lists general and campus visitors in separate audience filters", async () => {
    await User1.create([
      {
        email: "early@gmail.com",
        username: "Early",
        googleId: "g-early",
        lastLoginAt: new Date("2026-09-30T12:00:00.000Z"),
      },
      {
        email: "late@gmail.com",
        username: "Late",
        googleId: "g-late",
        lastLoginAt: new Date("2026-10-03T15:30:00.000Z"),
      },
      {
        email: "student@rvce.edu.in",
        username: "Campus",
        googleId: "g-campus",
        lastLoginAt: new Date("2026-10-01T04:30:00.000Z"),
      },
    ]);

    const token = await signAdmin({
      email: "owner@gmail.com",
      adminScope: "platform",
      isSuperAdmin: true,
    });
    const general = await request(app)
      .get("/api/admin/platform/visitors")
      .set("Cookie", [`token=${token}`])
      .expect(200);

    expect(general.body.audience).toBe("general");
    expect(general.body.total).toBe(1);
    expect(general.body.items.map((row) => row.email)).toEqual(["late@gmail.com"]);
    expect(general.body.items[0]).toMatchObject({
      username: "Late",
      audience: "general",
      lastLoginAt: "2026-10-03T15:30:00.000Z",
    });

    const campus = await request(app)
      .get("/api/admin/platform/visitors")
      .query({ audience: "campus" })
      .set("Cookie", [`token=${token}`])
      .expect(200);
    expect(campus.body.audience).toBe("campus");
    expect(campus.body.total).toBe(1);
    expect(campus.body.items.map((row) => row.email)).toEqual(["student@rvce.edu.in"]);
    expect(campus.body.items[0].audience).toBe("campus");

    const search = await request(app)
      .get("/api/admin/platform/visitors")
      .query({ q: "late", audience: "general" })
      .set("Cookie", [`token=${token}`])
      .expect(200);
    expect(search.body.items.map((row) => row.email)).toEqual(["late@gmail.com"]);
  });
});
