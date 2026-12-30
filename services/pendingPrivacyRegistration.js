import jwt from "jsonwebtoken";
import { config } from "../config/constants.js";
import {
  PRIVACY_POLICY_VERSION,
  TERMS_VERSION,
} from "../config/privacyPolicy.js";
import User1 from "../models/User1.js";
import { sendWelcomeEmailWebhook } from "./webhookService.js";
import { recordDauActivitySafe } from "./dau/recordDauActivity.js";
import {
  buildPrivacyConsentStatus,
  buildTermsConsentStatus,
} from "./privacyConsentService.js";
import { buildAgeConfirmationStatus } from "./ageConfirmationService.js";

export const PENDING_PRIVACY_COOKIE = "pending_privacy_registration";
export const PENDING_PRIVACY_REASON = "pending_privacy_consent";
const PENDING_PURPOSE = "pending_privacy_consent";
const PENDING_MAX_AGE_MS = 15 * 60 * 1000;

export function pendingPrivacyCookieOptions() {
  return {
    httpOnly: true,
    maxAge: PENDING_MAX_AGE_MS,
    sameSite: "lax",
    path: "/",
    secure: config.NODE_ENV === "production",
  };
}

export function signPendingPrivacyRegistration(profile) {
  if (!config.JWT_SECRET) {
    throw new Error("JWT_SECRET is not set");
  }
  const email = String(profile?.email || "")
    .trim()
    .toLowerCase();
  const googleId = String(profile?.googleId || "").trim();
  if (!email || !googleId) {
    throw new Error("pending profile requires email and googleId");
  }

  return jwt.sign(
    {
      purpose: PENDING_PURPOSE,
      googleId,
      email,
      username: String(profile?.username || "").trim().slice(0, 200),
      profilePicture: String(profile?.profilePicture || "").trim().slice(0, 2000),
      age18Confirmed: profile?.age18Confirmed === true,
      sendWelcome: profile?.sendWelcome === true,
      displayNameForWelcome: String(profile?.displayNameForWelcome || "")
        .trim()
        .slice(0, 200),
    },
    config.JWT_SECRET,
    { expiresIn: "15m" }
  );
}

export function verifyPendingPrivacyRegistration(token) {
  if (!config.JWT_SECRET || !token) return null;
  try {
    const payload = jwt.verify(String(token), config.JWT_SECRET);
    if (!payload || payload.purpose !== PENDING_PURPOSE) return null;
    const email = String(payload.email || "")
      .trim()
      .toLowerCase();
    const googleId = String(payload.googleId || "").trim();
    if (!email || !googleId) return null;
    return {
      googleId,
      email,
      username: String(payload.username || "").trim(),
      profilePicture: String(payload.profilePicture || "").trim(),
      age18Confirmed: payload.age18Confirmed === true,
      sendWelcome: payload.sendWelcome === true,
      displayNameForWelcome: String(payload.displayNameForWelcome || "").trim(),
    };
  } catch {
    return null;
  }
}

/**
 * Create User1 only after affirmative privacy consent (general platform).
 */
export async function completePendingPrivacyRegistration({
  token,
  privacyPolicyVersion,
  termsVersion,
  age18Confirmed = false,
}) {
  const pending = verifyPendingPrivacyRegistration(token);
  if (!pending) {
    return { ok: false, reason: "invalid_or_expired" };
  }

  const version = String(privacyPolicyVersion || "").trim();
  const terms = String(termsVersion || "").trim();
  if (
    !version ||
    version !== PRIVACY_POLICY_VERSION ||
    !terms ||
    terms !== TERMS_VERSION
  ) {
    return { ok: false, reason: "version_mismatch" };
  }

  // 18+ is affirmed on the consent screen itself (or carried from an earlier OAuth flag).
  if (!(age18Confirmed === true || pending.age18Confirmed)) {
    return { ok: false, reason: "age_required" };
  }

  const existing = await User1.findOne({
    $or: [{ googleId: pending.googleId }, { email: pending.email }],
  });
  if (existing) {
    // Race: account appeared while pending. Stamp consent and return it.
    const now = new Date();
    existing.googleId = pending.googleId;
    existing.email = pending.email;
    if (pending.username) existing.username = pending.username;
    if (pending.profilePicture) existing.profilePicture = pending.profilePicture;
    existing.lastLoginAt = now;
    existing.age18PlusConfirmed = true;
    existing.age18PlusConfirmedAt = existing.age18PlusConfirmedAt || now;
    existing.privacyConsentAcceptedAt = now;
    existing.privacyPolicyVersion = version;
    existing.termsAcceptedAt = now;
    existing.termsVersion = terms;
    if (!existing.role) existing.role = "student";
    await existing.save();
    recordDauActivitySafe(existing, { action: "login" });
    return {
      ok: true,
      user: existing,
      privacyConsent: buildPrivacyConsentStatus(existing),
      termsConsent: buildTermsConsentStatus(existing),
      ageConfirmation: buildAgeConfirmationStatus(existing),
    };
  }

  const now = new Date();
  const user = await new User1({
    googleId: pending.googleId,
    username:
      pending.username ||
      (pending.email.includes("@") ? pending.email.split("@")[0] : "Student"),
    email: pending.email,
    profilePicture: pending.profilePicture || "",
    role: "student",
    lastLoginAt: now,
    age18PlusConfirmed: true,
    age18PlusConfirmedAt: now,
    privacyConsentAcceptedAt: now,
    privacyPolicyVersion: version,
    termsAcceptedAt: now,
    termsVersion: terms,
  }).save();

  if (pending.sendWelcome) {
    sendWelcomeEmailWebhook(
      pending.email,
      pending.displayNameForWelcome || user.username || "Student"
    ).catch((err) => {
      console.error("Webhook error:", err);
    });
  }

  recordDauActivitySafe(user, { action: "login" });

  return {
    ok: true,
    user,
    privacyConsent: buildPrivacyConsentStatus(user),
    termsConsent: buildTermsConsentStatus(user),
    ageConfirmation: buildAgeConfirmationStatus(user),
  };
}
