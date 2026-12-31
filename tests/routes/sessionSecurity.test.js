import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../../server.js";
import Student from "../../models/Student.js";
import User1 from "../../models/User1.js";
import { signInTestUser } from "../helpers/sessionAuth.js";

describe("session and lookup hardening", () => {
  it("lets a student read only their own USN record", async () => {
    await Student.create([
      { name: "Self Student", email: "self@rvce.edu.in", usn: "1RV22CS001" },
      { name: "Other Student", email: "other@rvce.edu.in", usn: "1RV22CS002" },
    ]);
    const { cookie } = await signInTestUser({
      email: "self@rvce.edu.in",
      googleId: "self-google",
    });

    const own = await request(app)
      .get("/api/students/student-data/1RV22CS001")
      .set("Cookie", [cookie])
      .expect(200);
    expect(own.body.USN).toBe("1RV22CS001");
    expect(own.body.email).toBe("self@rvce.edu.in");

    await request(app)
      .get("/api/students/student-data/1RV22CS002")
      .set("Cookie", [cookie])
      .expect(403);
  });

  it("lets admins and SPCs look up any USN", async () => {
    await Student.create({
      name: "Other Student",
      email: "other@rvce.edu.in",
      usn: "1RV22CS002",
    });
    const { cookie: adminCookie } = await signInTestUser(
      { email: "placement@rvce.edu.in", googleId: "campus-admin" },
      { isAdminSession: true, adminScope: "campus" }
    );
    const { cookie: spcCookie } = await signInTestUser({
      email: "spc@rvce.edu.in",
      googleId: "spc-google",
      role: "spc",
    });

    await request(app)
      .get("/api/students/student-data/1RV22CS002")
      .set("Cookie", [adminCookie])
      .expect(200);
    await request(app)
      .get("/api/students/student-data/1RV22CS002")
      .set("Cookie", [spcCookie])
      .expect(200);
  });

  it("rejects company creation from a student session", async () => {
    const { cookie } = await signInTestUser({
      email: "student@example.com",
      googleId: "student-create",
    });
    await request(app)
      .post("/api/companies")
      .set("Cookie", [cookie])
      .send({ name: "Acme", type: "FTE" })
      .expect(403);
  });

  it("rejects a pre-tokenVersion cookie so existing sessions must sign in again", async () => {
    const user = await User1.create({
      email: "legacy@example.com",
      googleId: "legacy-google",
      username: "Legacy",
      tokenVersion: 0,
    });
    const token = jwt.sign(
      {
        userId: user.googleId,
        email: user.email,
        _id: String(user._id),
      },
      process.env.JWT_SECRET,
      { expiresIn: "1h" }
    );

    await request(app)
      .get("/api/auth/current_user")
      .set("Cookie", [`token=${token}`])
      .expect(401);
  });

  it("invalidates the current cookie on logout", async () => {
    const { cookie } = await signInTestUser({
      email: "logout@example.com",
      googleId: "logout-google",
    });

    await request(app).get("/api/auth/current_user").set("Cookie", [cookie]).expect(200);
    await request(app)
      .post("/api/auth/logout")
      .set("Cookie", [cookie])
      .set("Accept", "application/json")
      .expect(200);
    await request(app).get("/api/auth/current_user").set("Cookie", [cookie]).expect(401);
  });
});
