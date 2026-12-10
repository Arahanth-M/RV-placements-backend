import jwt from "jsonwebtoken";
import { config } from "../config/constants.js";
import { emailDomainFromAddress } from "./emailSignupGuards.js";

export const GENERAL_WHITELIST_INTENT_TYP = "general_whitelist_intent";
export const GENERAL_WHITELIST_INTENT_EXPIRES = "15m";

/**
 * Short-lived token carrying reject profile in the browser only (no DB write).
 * Used so the user can consent and submit a whitelist request later.
 * @param {{ email?: unknown, googleId?: unknown, displayName?: unknown }} profile
 */
export function signGeneralWhitelistIntent(profile = {}) {
  const email = String(profile.email || "")
    .trim()
    .toLowerCase();
  if (!email || !email.includes("@")) {
    throw new Error("Invalid whitelist intent email");
  }
  if (!config.JWT_SECRET) {
    throw new Error("JWT_SECRET is not set");
  }
  return jwt.sign(
    {
      typ: GENERAL_WHITELIST_INTENT_TYP,
      email,
      googleId: String(profile.googleId || "").trim(),
      displayName: String(profile.displayName || "")
        .trim()
        .slice(0, 120),
      emailDomain: emailDomainFromAddress(email),
    },
    config.JWT_SECRET,
    { expiresIn: GENERAL_WHITELIST_INTENT_EXPIRES }
  );
}

/**
 * @param {unknown} token
 * @returns {{ email: string, googleId: string, displayName: string, emailDomain: string }}
 */
export function verifyGeneralWhitelistIntent(token) {
  const raw = String(token || "").trim();
  if (!raw || !config.JWT_SECRET) {
    const err = new Error("Invalid or expired whitelist request token");
    err.code = "INVALID_TOKEN";
    throw err;
  }
  let payload;
  try {
    payload = jwt.verify(raw, config.JWT_SECRET);
  } catch {
    const err = new Error("Invalid or expired whitelist request token");
    err.code = "INVALID_TOKEN";
    throw err;
  }
  if (!payload || payload.typ !== GENERAL_WHITELIST_INTENT_TYP) {
    const err = new Error("Invalid or expired whitelist request token");
    err.code = "INVALID_TOKEN";
    throw err;
  }
  const email = String(payload.email || "")
    .trim()
    .toLowerCase();
  if (!email || !email.includes("@")) {
    const err = new Error("Invalid or expired whitelist request token");
    err.code = "INVALID_TOKEN";
    throw err;
  }
  return {
    email,
    googleId: String(payload.googleId || "").trim(),
    displayName: String(payload.displayName || "").trim(),
    emailDomain:
      String(payload.emailDomain || "").trim().toLowerCase() ||
      emailDomainFromAddress(email),
  };
}
