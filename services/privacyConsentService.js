import mongoose from "mongoose";
import User1 from "../models/User1.js";
import {
  PRIVACY_POLICY_VERSION,
  TERMS_VERSION,
} from "../config/privacyPolicy.js";
import { buildAgeConfirmationStatus } from "./ageConfirmationService.js";

function toObjectId(id) {
  if (id == null) return null;
  if (id instanceof mongoose.Types.ObjectId) return id;
  try {
    return new mongoose.Types.ObjectId(String(id));
  } catch {
    return null;
  }
}

export function buildPrivacyConsentStatus(doc) {
  const requiredPolicyVersion = PRIVACY_POLICY_VERSION;
  const policyVersion = String(doc?.privacyPolicyVersion || "").trim();
  const acceptedAt = doc?.privacyConsentAcceptedAt
    ? new Date(doc.privacyConsentAcceptedAt)
    : null;
  const acceptedAtIso =
    acceptedAt && !Number.isNaN(acceptedAt.getTime())
      ? acceptedAt.toISOString()
      : null;
  const needsConsent =
    !acceptedAtIso || policyVersion !== requiredPolicyVersion;

  return {
    acceptedAt: acceptedAtIso,
    policyVersion: policyVersion || null,
    requiredPolicyVersion,
    needsConsent,
  };
}

export function buildTermsConsentStatus(doc) {
  const requiredTermsVersion = TERMS_VERSION;
  const termsVersion = String(doc?.termsVersion || "").trim();
  const acceptedAt = doc?.termsAcceptedAt ? new Date(doc.termsAcceptedAt) : null;
  const acceptedAtIso =
    acceptedAt && !Number.isNaN(acceptedAt.getTime())
      ? acceptedAt.toISOString()
      : null;
  const needsConsent =
    !acceptedAtIso || termsVersion !== requiredTermsVersion;

  return {
    acceptedAt: acceptedAtIso,
    termsVersion: termsVersion || null,
    requiredTermsVersion,
    needsConsent,
  };
}

export function hasCurrentGeneralLegalConsent(doc) {
  return (
    buildPrivacyConsentStatus(doc).needsConsent === false &&
    buildTermsConsentStatus(doc).needsConsent === false
  );
}

const CONSENT_SELECT =
  "privacyConsentAcceptedAt privacyPolicyVersion termsAcceptedAt termsVersion age18PlusConfirmed age18PlusConfirmedAt";

/**
 * Load consent status for a User1 id (JWT `_id`).
 * @param {string|import("mongoose").Types.ObjectId} userId
 */
export async function getPrivacyConsentStatus(userId) {
  const uid = toObjectId(userId);
  if (!uid) {
    return buildPrivacyConsentStatus(null);
  }

  const doc = await User1.findById(uid)
    .select("privacyConsentAcceptedAt privacyPolicyVersion")
    .lean();

  return buildPrivacyConsentStatus(doc);
}

export async function getTermsConsentStatus(userId) {
  const uid = toObjectId(userId);
  if (!uid) {
    return buildTermsConsentStatus(null);
  }

  const doc = await User1.findById(uid)
    .select("termsAcceptedAt termsVersion")
    .lean();

  return buildTermsConsentStatus(doc);
}

/**
 * Record affirmative acceptance of the current privacy notice and Terms versions.
 * Writes only the consent fields on this user's own record.
 * @param {string|import("mongoose").Types.ObjectId} userId
 * @param {string} privacyPolicyVersion
 */
export async function acceptPrivacyConsent(
  userId,
  privacyPolicyVersion,
  { age18Confirmed = false, termsVersion = "" } = {}
) {
  const uid = toObjectId(userId);
  const version = String(privacyPolicyVersion || "").trim();
  const terms = String(termsVersion || "").trim();

  if (!uid) {
    return {
      ok: false,
      reason: "invalid_user",
      privacyConsent: buildPrivacyConsentStatus(null),
      termsConsent: buildTermsConsentStatus(null),
    };
  }

  if (!version || !terms) {
    return {
      ok: false,
      reason: "missing_version",
      privacyConsent: await getPrivacyConsentStatus(uid),
      termsConsent: await getTermsConsentStatus(uid),
    };
  }

  if (version !== PRIVACY_POLICY_VERSION || terms !== TERMS_VERSION) {
    return {
      ok: false,
      reason: "version_mismatch",
      privacyConsent: await getPrivacyConsentStatus(uid),
      termsConsent: await getTermsConsentStatus(uid),
    };
  }

  const now = new Date();
  const set = {
    privacyConsentAcceptedAt: now,
    privacyPolicyVersion: version,
    termsAcceptedAt: now,
    termsVersion: terms,
  };
  if (age18Confirmed === true) {
    // Stored on the same user record as the privacy consent.
    set.age18PlusConfirmed = true;
    set.age18PlusConfirmedAt = now;
  }
  const doc = await User1.findByIdAndUpdate(
    uid,
    { $set: set },
    {
      new: true,
      select: CONSENT_SELECT,
    }
  ).lean();

  if (!doc) {
    return {
      ok: false,
      reason: "not_found",
      privacyConsent: buildPrivacyConsentStatus(null),
      termsConsent: buildTermsConsentStatus(null),
    };
  }

  return {
    ok: true,
    privacyConsent: buildPrivacyConsentStatus(doc),
    termsConsent: buildTermsConsentStatus(doc),
    ageConfirmation: buildAgeConfirmationStatus(doc),
  };
}
