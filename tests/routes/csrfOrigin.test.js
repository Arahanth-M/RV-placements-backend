import request from "supertest";
import app from "../../server.js";
import { signInTestUser } from "../helpers/sessionAuth.js";

describe("CSRF origin checks", () => {
  it("rejects a cookie-authenticated write from a foreign Origin", async () => {
    const { cookie } = await signInTestUser({
      email: "csrf-foreign@example.com",
      googleId: "csrf-foreign",
    });

    const response = await request(app)
      .post("/api/auth/logout")
      .set("Cookie", [cookie])
      .set("Origin", "https://evil.example")
      .set("Accept", "application/json")
      .expect(403);

    expect(response.body.error).toBe("Invalid request origin");
    await request(app).get("/api/auth/current_user").set("Cookie", [cookie]).expect(200);
  });

  it("allows a cookie-authenticated write from the frontend Origin", async () => {
    const { cookie } = await signInTestUser({
      email: "csrf-ok@example.com",
      googleId: "csrf-ok",
    });

    await request(app)
      .post("/api/auth/logout")
      .set("Cookie", [cookie])
      .set("Origin", "http://localhost:5173")
      .set("Accept", "application/json")
      .expect(200);

    await request(app).get("/api/auth/current_user").set("Cookie", [cookie]).expect(401);
  });

  it("does not treat a GET logout as a successful sign-out", async () => {
    const { cookie } = await signInTestUser({
      email: "csrf-get@example.com",
      googleId: "csrf-get",
    });

    await request(app)
      .get("/api/auth/logout")
      .set("Cookie", [cookie])
      .expect(405);

    await request(app).get("/api/auth/current_user").set("Cookie", [cookie]).expect(200);
  });

  it("lets the Razorpay webhook through without a frontend Origin", async () => {
    const response = await request(app)
      .post("/api/billing/webhook")
      .set("Content-Type", "application/json")
      .send({ event: "payment.captured" });

    expect(response.status).not.toBe(403);
  });
});
