import { describe, it, expect, jest, afterEach } from "@jest/globals";
import csrfOriginCheck from "../../middleware/csrfOriginCheck.js";

function mockRes() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
  };
}

function mockReq({ method = "POST", path = "/api/companies", cookie = "token=abc", origin, referer } = {}) {
  const headers = {};
  if (origin) headers.Origin = origin;
  if (referer) headers.Referer = referer;
  return {
    method,
    originalUrl: path,
    url: path,
    cookies: cookie ? { token: cookie.replace(/^token=/, "") } : {},
    get(name) {
      return headers[name] || headers[String(name)] || undefined;
    },
  };
}

describe("csrfOriginCheck", () => {
  const originalEnv = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = originalEnv;
  });

  it("allows safe GET requests even with a session cookie", () => {
    const req = mockReq({ method: "GET", path: "/api/auth/current_user", origin: "https://evil.example" });
    const res = mockRes();
    const next = jest.fn();
    csrfOriginCheck(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });

  it("allows writes that are not cookie-authenticated", () => {
    process.env.NODE_ENV = "production";
    const req = mockReq({ cookie: "", origin: "" });
    const res = mockRes();
    const next = jest.fn();
    csrfOriginCheck(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  it("allows cookie writes from an allowed frontend origin", () => {
    process.env.NODE_ENV = "production";
    const req = mockReq({ origin: "http://localhost:5173" });
    const res = mockRes();
    const next = jest.fn();
    csrfOriginCheck(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  it("falls back to Referer when Origin is missing", () => {
    process.env.NODE_ENV = "production";
    const req = mockReq({ referer: "http://localhost:5173/pricing" });
    const res = mockRes();
    const next = jest.fn();
    csrfOriginCheck(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  it("rejects cookie writes from a foreign origin", () => {
    process.env.NODE_ENV = "production";
    const req = mockReq({ origin: "https://evil.example" });
    const res = mockRes();
    const next = jest.fn();
    csrfOriginCheck(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: "Invalid request origin" });
  });

  it("rejects cookie writes with no Origin or Referer outside tests", () => {
    process.env.NODE_ENV = "production";
    const req = mockReq();
    const res = mockRes();
    const next = jest.fn();
    csrfOriginCheck(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it("exempts the Razorpay webhook from the browser Origin check", () => {
    process.env.NODE_ENV = "production";
    const req = mockReq({
      path: "/api/billing/webhook",
      origin: "https://api.razorpay.com",
    });
    const res = mockRes();
    const next = jest.fn();
    csrfOriginCheck(req, res, next);
    expect(next).toHaveBeenCalled();
  });
});
