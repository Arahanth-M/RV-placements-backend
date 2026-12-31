import { config } from "../config/constants.js";

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const EXEMPT_PATHS = new Set(["/api/billing/webhook"]);

function requestPath(req) {
  return String(req.originalUrl || req.url || "").split("?")[0];
}

function originFromReferer(referer) {
  const raw = String(referer || "").trim();
  if (!raw) return "";
  try {
    return new URL(raw).origin;
  } catch {
    return "";
  }
}

function presentedOrigin(req) {
  const origin = String(req.get("Origin") || "").trim();
  if (origin) return origin;
  return originFromReferer(req.get("Referer"));
}

/**
 * Cookie-authenticated writes must come from an allowed frontend origin.
 * Razorpay webhooks are exempt and keep HMAC verification instead.
 */
export default function csrfOriginCheck(req, res, next) {
  const method = String(req.method || "").toUpperCase();
  if (!STATE_CHANGING_METHODS.has(method)) {
    return next();
  }

  if (EXEMPT_PATHS.has(requestPath(req))) {
    return next();
  }

  if (!req.cookies?.token) {
    return next();
  }

  const origin = presentedOrigin(req);
  if (!origin) {
    // Jest/supertest does not send browser Origin headers.
    if (process.env.NODE_ENV === "test") {
      return next();
    }
    return res.status(403).json({ error: "Invalid request origin" });
  }

  if (!config.CORS_ORIGINS.includes(origin)) {
    return res.status(403).json({ error: "Invalid request origin" });
  }

  return next();
}
