import { describe, it, expect, jest } from "@jest/globals";
import jwt from "jsonwebtoken";
import authJWT from "../../middleware/authJWT.js";
import { createSessionUser } from "../helpers/sessionAuth.js";

describe("authJWT middleware", () => {
  const secret = process.env.JWT_SECRET;

  it("verifies JWT, reloads the user, and attaches claims to req.user", async () => {
    const user = await createSessionUser({
      email: "test@rvce.edu.in",
      googleId: "google-test-id",
      username: "Test User",
    });
    const payload = {
      userId: user.googleId,
      email: user.email,
      _id: String(user._id),
      username: user.username,
      tokenVersion: 0,
    };
    const token = jwt.sign(payload, secret, { expiresIn: "1h" });

    const req = { cookies: { token }, headers: {} };
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
      clearCookie: jest.fn(),
    };
    const next = jest.fn();

    await authJWT(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
    expect(req.user.userId).toBe(user.googleId);
    expect(req.user.email).toBe(user.email);
    expect(req.user._id).toBe(String(user._id));
    expect(req.user.role).toBe("student");
  });

  it("accepts Bearer token when cookie absent", async () => {
    const user = await createSessionUser({
      email: "test2@rvce.edu.in",
      googleId: "google-test-id-2",
      username: "T2",
    });
    const token = jwt.sign(
      {
        userId: user.googleId,
        email: user.email,
        _id: String(user._id),
        tokenVersion: 0,
      },
      secret,
      { expiresIn: "1h" }
    );

    const req = {
      cookies: {},
      headers: { authorization: `Bearer ${token}` },
    };
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
      clearCookie: jest.fn(),
    };
    const next = jest.fn();

    await authJWT(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(req.user.userId).toBe(user.googleId);
  });

  it("returns 401 when token missing userId", async () => {
    const token = jwt.sign({ email: "a@b.com", _id: "507f1f77bcf86cd799439011" }, secret, {
      expiresIn: "1h",
    });
    const req = { cookies: { token }, headers: {} };
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
      clearCookie: jest.fn(),
    };
    const next = jest.fn();

    await authJWT(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
  });

  it("rejects tokens issued before tokenVersion existed", async () => {
    const user = await createSessionUser({
      email: "legacy@rvce.edu.in",
      googleId: "google-legacy",
    });
    const token = jwt.sign(
      {
        userId: user.googleId,
        email: user.email,
        _id: String(user._id),
      },
      secret,
      { expiresIn: "1h" }
    );
    const req = { cookies: { token }, headers: {} };
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
      clearCookie: jest.fn(),
    };
    const next = jest.fn();

    await authJWT(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
  });

  it("reloads SPC role from the database instead of trusting a stale JWT role", async () => {
    const user = await createSessionUser({
      email: "spc@rvce.edu.in",
      googleId: "google-spc",
      role: "spc",
    });
    const token = jwt.sign(
      {
        userId: user.googleId,
        email: user.email,
        _id: String(user._id),
        role: "student",
        tokenVersion: 0,
      },
      secret,
      { expiresIn: "1h" }
    );
    const req = { cookies: { token }, headers: {} };
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
      clearCookie: jest.fn(),
    };
    const next = jest.fn();

    await authJWT(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(req.user.role).toBe("spc");
  });

  it("logs debug lines when DEBUG_JWT_AUTH is enabled", async () => {
    const prev = process.env.DEBUG_JWT_AUTH;
    process.env.DEBUG_JWT_AUTH = "true";

    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    const user = await createSessionUser({
      email: "log@rvce.edu.in",
      googleId: "log-user",
      username: "L",
    });
    const token = jwt.sign(
      {
        userId: user.googleId,
        email: user.email,
        _id: String(user._id),
        tokenVersion: 0,
      },
      secret,
      { expiresIn: "1h" }
    );
    const req = { cookies: { token }, headers: {} };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn(), clearCookie: jest.fn() };
    const next = jest.fn();

    await authJWT(req, res, next);

    expect(logSpy).toHaveBeenCalledWith("token received");
    expect(logSpy).toHaveBeenCalledWith("token verified");
    expect(logSpy).toHaveBeenCalledWith("userId extracted:", "log-user");

    logSpy.mockRestore();
    process.env.DEBUG_JWT_AUTH = prev;
  });
});
