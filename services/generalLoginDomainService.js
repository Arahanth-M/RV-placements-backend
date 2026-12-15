import mongoose from "mongoose";
import GeneralLoginDomainSettings from "../models/GeneralLoginDomainSettings.js";
import GeneralLoginWhitelistRequest from "../models/GeneralLoginWhitelistRequest.js";
import { isPlatformOwnerEmail } from "../config/constants.js";
import {
  GENERAL_LOGIN_DOMAIN_BLOCK_REASON,
  emailMatchesAnyAllowedDomain,
  normalizeLoginDomain,
  parseLoginDomain,
} from "../utils/generalLoginDomains.js";
import { emailDomainFromAddress } from "../utils/emailSignupGuards.js";
import { verifyGeneralWhitelistIntent } from "../utils/generalWhitelistIntent.js";
import { isActiveTestEmail } from "./testEmailService.js";

export {
  GENERAL_LOGIN_DOMAIN_BLOCK_REASON,
  emailDomainMatchesAllowed,
  emailMatchesAnyAllowedDomain,
  isGeneralDashboardOAuthFlow,
  normalizeLoginDomain,
  parseLoginDomain,
} from "../utils/generalLoginDomains.js";

export const SETTINGS_KEY = "default";
export const GENERAL_WHITELIST_STORAGE_CONSENT_LABEL =
  "I consent to OneStop Placement Prep storing my email address, email domain, Google account id, and display name so a platform admin can review my whitelist request.";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CACHE_MS = 5000;

/** @type {{ at: number, domains: string[], allowedEmails: string[] }|null} */
let settingsCache = null;

function httpError(message, status, code) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

function normalizeEmail(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase();
}

export function invalidateGeneralLoginDomainCache() {
  settingsCache = null;
}

async function readSettingsFromDb() {
  if (mongoose.connection.readyState !== 1) {
    return { domains: [], allowedEmails: [] };
  }
  const row = await GeneralLoginDomainSettings.findOne({ settingsKey: SETTINGS_KEY })
    .select("domains allowedEmails")
    .lean();
  const domains = Array.isArray(row?.domains)
    ? [...new Set(row.domains.map(normalizeLoginDomain).filter(Boolean))].sort()
    : [];
  const allowedEmails = Array.isArray(row?.allowedEmails)
    ? [...new Set(row.allowedEmails.map(normalizeEmail).filter((e) => EMAIL_RE.test(e)))].sort()
    : [];
  return { domains, allowedEmails };
}

async function getGeneralLoginSettings() {
  if (settingsCache && Date.now() - settingsCache.at < CACHE_MS) {
    return {
      domains: settingsCache.domains,
      allowedEmails: settingsCache.allowedEmails,
    };
  }
  const settings = await readSettingsFromDb();
  settingsCache = { at: Date.now(), ...settings };
  return settings;
}

/**
 * Restriction is off only when both domain and individual-email lists are empty.
 * @param {string[]} domains
 * @param {string[]} allowedEmails
 */
export function isGeneralLoginRestrictionActive(domains = [], allowedEmails = []) {
  return (
    (Array.isArray(domains) && domains.length > 0) ||
    (Array.isArray(allowedEmails) && allowedEmails.length > 0)
  );
}

/**
 * Cached allowlist. Empty domains + empty emails ⇒ no login restriction.
 * @returns {Promise<string[]>}
 */
export async function getGeneralLoginAllowedDomains() {
  const settings = await getGeneralLoginSettings();
  return settings.domains;
}

export async function getGeneralLoginAllowedEmails() {
  const settings = await getGeneralLoginSettings();
  return settings.allowedEmails;
}

/**
 * Whether a Google login may proceed under the general-dashboard allowlist.
 * Both domain and individual-email lists empty ⇒ allow everyone (owners/test
 * still pass). Otherwise only matching domains, individually whitelisted
 * emails, platform owners, and active test emails. Existing users1 rows are
 * NOT exempt.
 *
 * @param {unknown} email
 */
export async function isGeneralLoginEmailAllowed(email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return false;

  if (isPlatformOwnerEmail(normalized)) return true;

  try {
    if (await isActiveTestEmail(normalized)) return true;
  } catch {
    // ignore
  }

  const { domains, allowedEmails } = await getGeneralLoginSettings();
  if (!isGeneralLoginRestrictionActive(domains, allowedEmails)) return true;
  if (allowedEmails.includes(normalized)) return true;
  if (domains.length === 0) return false;
  return emailMatchesAnyAllowedDomain(normalized, domains);
}

/**
 * @param {unknown} email
 * @param {unknown} [_googleId] unused — kept for call-site compatibility
 */
export async function assertGeneralLoginDomainAllowed(email, _googleId) {
  const normalized = normalizeEmail(email);
  if (!normalized) return { allowed: false };
  const allowed = await isGeneralLoginEmailAllowed(normalized);
  return { allowed };
}

export async function listGeneralLoginDomains() {
  const { domains, allowedEmails } = await getGeneralLoginSettings();
  let updatedAt = null;
  let updatedBy = "";
  if (mongoose.connection.readyState === 1) {
    const row = await GeneralLoginDomainSettings.findOne({ settingsKey: SETTINGS_KEY })
      .select("updatedAt updatedBy")
      .lean();
    updatedAt = row?.updatedAt ? new Date(row.updatedAt).toISOString() : null;
    updatedBy = String(row?.updatedBy || "");
  }
  return {
    domains,
    allowedEmails,
    restrictionActive: isGeneralLoginRestrictionActive(domains, allowedEmails),
    updatedAt,
    updatedBy,
  };
}

export async function addGeneralLoginDomain(input = {}) {
  const domain = parseLoginDomain(input.domain);
  if (!domain) {
    throw httpError(
      "Enter a valid domain such as gmail.com or @college.edu.",
      400
    );
  }
  if (mongoose.connection.readyState !== 1) {
    throw httpError("Login domains cannot be saved until the database is connected.", 503);
  }

  const updatedBy = normalizeEmail(input.updatedBy);
  await GeneralLoginDomainSettings.findOneAndUpdate(
    { settingsKey: SETTINGS_KEY },
    {
      $setOnInsert: { settingsKey: SETTINGS_KEY },
      $addToSet: { domains: domain },
      $set: { updatedBy },
    },
    { upsert: true, new: true }
  );

  invalidateGeneralLoginDomainCache();
  const settings = await getGeneralLoginSettings();
  return {
    domain,
    domains: settings.domains,
    allowedEmails: settings.allowedEmails,
    restrictionActive: isGeneralLoginRestrictionActive(
      settings.domains,
      settings.allowedEmails
    ),
  };
}

export async function removeGeneralLoginDomain(input = {}) {
  const domain = parseLoginDomain(input.domain);
  if (!domain) {
    throw httpError("Enter a valid domain to remove.", 400);
  }
  if (mongoose.connection.readyState !== 1) {
    throw httpError("Login domains cannot be updated until the database is connected.", 503);
  }

  const updatedBy = normalizeEmail(input.updatedBy);
  await GeneralLoginDomainSettings.findOneAndUpdate(
    { settingsKey: SETTINGS_KEY },
    {
      $pull: { domains: domain },
      $set: { updatedBy },
    },
    { new: true }
  ).lean();

  invalidateGeneralLoginDomainCache();
  const settings = await getGeneralLoginSettings();
  return {
    domain,
    domains: settings.domains,
    allowedEmails: settings.allowedEmails,
    restrictionActive: isGeneralLoginRestrictionActive(
      settings.domains,
      settings.allowedEmails
    ),
  };
}

function serializeWhitelistRequest(row) {
  if (!row) return null;
  return {
    id: String(row._id),
    email: row.email || "",
    emailDomain: row.emailDomain || "",
    displayName: row.displayName || "",
    status: row.status || "pending",
    storageConsentAccepted: row.storageConsentAccepted === true,
    storageConsentAcceptedAt: row.storageConsentAcceptedAt
      ? new Date(row.storageConsentAcceptedAt).toISOString()
      : null,
    approvedAt: row.approvedAt ? new Date(row.approvedAt).toISOString() : null,
    approvedBy: row.approvedBy || "",
    dismissedAt: row.dismissedAt ? new Date(row.dismissedAt).toISOString() : null,
    dismissedBy: row.dismissedBy || "",
    createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : null,
  };
}

/**
 * Create a pending whitelist request only after explicit storage consent.
 * No DB write if consent is false.
 * @param {{ token?: unknown, storageConsent?: unknown }} input
 */
export async function submitGeneralWhitelistRequest(input = {}) {
  if (input.storageConsent !== true && input.storageConsent !== "true") {
    throw httpError(
      "Storage consent is required before we can save your whitelist request.",
      400,
      "CONSENT_REQUIRED"
    );
  }

  const profile = verifyGeneralWhitelistIntent(input.token);
  if (mongoose.connection.readyState !== 1) {
    throw httpError("Whitelist requests cannot be saved until the database is connected.", 503);
  }

  const existingApproved = await getGeneralLoginAllowedEmails();
  if (existingApproved.includes(profile.email)) {
    return {
      ok: true,
      alreadyAllowed: true,
      request: null,
      message: "This email is already whitelisted. Try signing in again.",
    };
  }

  const pending = await GeneralLoginWhitelistRequest.findOne({
    email: profile.email,
    status: "pending",
  }).lean();
  if (pending) {
    return {
      ok: true,
      alreadyPending: true,
      request: serializeWhitelistRequest(pending),
      message: "A whitelist request for this email is already pending review.",
    };
  }

  const now = new Date();
  const doc = await GeneralLoginWhitelistRequest.create({
    email: profile.email,
    emailDomain: profile.emailDomain || emailDomainFromAddress(profile.email),
    googleId: profile.googleId,
    displayName: profile.displayName,
    storageConsentAccepted: true,
    storageConsentAcceptedAt: now,
    status: "pending",
  });

  return {
    ok: true,
    request: serializeWhitelistRequest(doc.toObject ? doc.toObject() : doc),
    message:
      "Request submitted. A platform admin will review it. You will get access after approval.",
  };
}

export async function listGeneralWhitelistRequests({ status } = {}) {
  if (mongoose.connection.readyState !== 1) {
    return { requests: [], pendingCount: 0, allowedEmails: [] };
  }
  const match = {};
  const statusFilter = String(status || "")
    .trim()
    .toLowerCase();
  if (statusFilter === "pending" || statusFilter === "approved" || statusFilter === "dismissed") {
    match.status = statusFilter;
  }

  const [rows, pendingCount, settings] = await Promise.all([
    GeneralLoginWhitelistRequest.find(match)
      .sort({ createdAt: -1 })
      .limit(200)
      .lean(),
    GeneralLoginWhitelistRequest.countDocuments({ status: "pending" }),
    getGeneralLoginSettings(),
  ]);

  return {
    requests: (rows || []).map(serializeWhitelistRequest),
    pendingCount,
    allowedEmails: settings.allowedEmails,
  };
}

/**
 * Approve a pending request: add email to allowedEmails and mark approved.
 * @param {{ requestId?: unknown, approvedBy?: unknown }} input
 */
export async function approveGeneralWhitelistRequest(input = {}) {
  const requestId = String(input.requestId || "").trim();
  if (!requestId || !mongoose.Types.ObjectId.isValid(requestId)) {
    throw httpError("Whitelist request not found.", 404, "NOT_FOUND");
  }
  if (mongoose.connection.readyState !== 1) {
    throw httpError("Cannot approve until the database is connected.", 503);
  }

  const request = await GeneralLoginWhitelistRequest.findById(requestId);
  if (!request) {
    throw httpError("Whitelist request not found.", 404, "NOT_FOUND");
  }
  if (request.status === "dismissed") {
    throw httpError("This request was dismissed and cannot be approved.", 400, "DISMISSED");
  }

  const email = normalizeEmail(request.email);
  const approvedBy = normalizeEmail(input.approvedBy);
  const now = new Date();

  await GeneralLoginDomainSettings.findOneAndUpdate(
    { settingsKey: SETTINGS_KEY },
    {
      $setOnInsert: { settingsKey: SETTINGS_KEY },
      $addToSet: { allowedEmails: email },
      $set: { updatedBy: approvedBy },
    },
    { upsert: true, new: true }
  );

  if (request.status !== "approved") {
    request.status = "approved";
    request.approvedAt = now;
    request.approvedBy = approvedBy;
    await request.save();
  }

  invalidateGeneralLoginDomainCache();
  return {
    ok: true,
    request: serializeWhitelistRequest(request.toObject()),
    email,
  };
}

/**
 * Dismiss a pending request without whitelisting.
 * @param {{ requestId?: unknown, dismissedBy?: unknown }} input
 */
export async function dismissGeneralWhitelistRequest(input = {}) {
  const requestId = String(input.requestId || "").trim();
  if (!requestId || !mongoose.Types.ObjectId.isValid(requestId)) {
    throw httpError("Whitelist request not found.", 404, "NOT_FOUND");
  }
  if (mongoose.connection.readyState !== 1) {
    throw httpError("Cannot update until the database is connected.", 503);
  }

  const request = await GeneralLoginWhitelistRequest.findById(requestId);
  if (!request) {
    throw httpError("Whitelist request not found.", 404, "NOT_FOUND");
  }
  if (request.status === "approved") {
    throw httpError("This request is already approved.", 400, "APPROVED");
  }

  request.status = "dismissed";
  request.dismissedAt = new Date();
  request.dismissedBy = normalizeEmail(input.dismissedBy);
  await request.save();

  return {
    ok: true,
    request: serializeWhitelistRequest(request.toObject()),
  };
}

/**
 * Manually whitelist an individual email (platform admin).
 * @param {{ email?: unknown, updatedBy?: unknown }} input
 */
export async function addGeneralAllowedEmail(input = {}) {
  const email = normalizeEmail(input.email);
  if (!EMAIL_RE.test(email)) {
    throw httpError("Enter a valid email to whitelist.", 400);
  }
  if (mongoose.connection.readyState !== 1) {
    throw httpError("Cannot update until the database is connected.", 503);
  }

  const existingSettings = await getGeneralLoginSettings();
  if (existingSettings.allowedEmails.includes(email)) {
    return {
      ok: true,
      email,
      alreadyAllowed: true,
      allowedEmails: existingSettings.allowedEmails,
      domains: existingSettings.domains,
      restrictionActive: isGeneralLoginRestrictionActive(
        existingSettings.domains,
        existingSettings.allowedEmails
      ),
    };
  }

  await GeneralLoginDomainSettings.findOneAndUpdate(
    { settingsKey: SETTINGS_KEY },
    {
      $setOnInsert: { settingsKey: SETTINGS_KEY },
      $addToSet: { allowedEmails: email },
      $set: { updatedBy: normalizeEmail(input.updatedBy) },
    },
    { upsert: true, new: true }
  );

  invalidateGeneralLoginDomainCache();
  const settings = await getGeneralLoginSettings();
  return {
    ok: true,
    email,
    alreadyAllowed: false,
    allowedEmails: settings.allowedEmails,
    domains: settings.domains,
    restrictionActive: isGeneralLoginRestrictionActive(
      settings.domains,
      settings.allowedEmails
    ),
  };
}

/**
 * Remove an individually approved email from the allowlist.
 * @param {{ email?: unknown, updatedBy?: unknown }} input
 */
export async function removeGeneralAllowedEmail(input = {}) {
  const email = normalizeEmail(input.email);
  if (!EMAIL_RE.test(email)) {
    throw httpError("Enter a valid email to remove.", 400);
  }
  if (mongoose.connection.readyState !== 1) {
    throw httpError("Cannot update until the database is connected.", 503);
  }

  await GeneralLoginDomainSettings.findOneAndUpdate(
    { settingsKey: SETTINGS_KEY },
    {
      $pull: { allowedEmails: email },
      $set: { updatedBy: normalizeEmail(input.updatedBy) },
    },
    { new: true }
  );

  invalidateGeneralLoginDomainCache();
  const settings = await getGeneralLoginSettings();
  return {
    ok: true,
    email,
    allowedEmails: settings.allowedEmails,
    domains: settings.domains,
    restrictionActive: isGeneralLoginRestrictionActive(
      settings.domains,
      settings.allowedEmails
    ),
  };
}
