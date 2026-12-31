import { ADMIN_SCOPE_CAMPUS, ADMIN_SCOPE_PLATFORM } from "../config/constants.js";
import { collegeIdFromEmail } from "./collegeScope.js";
import { currentTokenVersion } from "./sessionAuth.js";

function normalizeAdminScope(raw) {
  const value = String(raw || "")
    .trim()
    .toLowerCase();
  if (value === ADMIN_SCOPE_PLATFORM) return ADMIN_SCOPE_PLATFORM;
  if (value === ADMIN_SCOPE_CAMPUS) return ADMIN_SCOPE_CAMPUS;
  return "";
}

/**
 * Claims embedded in the access JWT at login. authJWT verifies the signature,
 * then reloads role/admin from the database and admin allowlist.
 */
export function buildJwtPayloadFromUser(user, options = {}) {
  const doc = user.toObject ? user.toObject() : user;
  const isAdminSession = options?.isAdminSession === true;
  const adminScope = isAdminSession ? normalizeAdminScope(options.adminScope) : "";
  const isSuperAdmin = isAdminSession && (options.isSuperAdmin === true || adminScope === ADMIN_SCOPE_PLATFORM);
  const email = doc.email || doc.emailId || "";
  const userId = doc.userId || doc.googleId || "";
  const username =
    doc.username ||
    doc.userName ||
    (email.includes("@") ? email.split("@")[0] : email) ||
    "Student";
  const picture = doc.picture || doc.profilePicture || "";
  const role =
    isAdminSession ? "admin" : String(doc.role || "student").trim().toLowerCase();
  const payload = {
    userId,
    email,
    collegeId: collegeIdFromEmail(email),
    _id: String(doc._id),
    username,
    picture,
    fillForm: false,
    points: doc.points ?? 0,
    isPremium: doc.isPremium ?? false,
    isBetaListed: true,
    hasSubmittedMissingCompanyRequest:
      doc.hasSubmittedMissingCompanyRequest === true,
    membershipType: doc.membershipType,
    companyId: doc.companyId,
    isAdminSession,
    ...(isAdminSession
      ? { isSuperAdmin, ...(adminScope ? { adminScope } : {}) }
      : { isSuperAdmin: false }),
    role,
    tokenVersion: currentTokenVersion(doc),
    createdAt: doc.createdAt
      ? new Date(doc.createdAt).toISOString()
      : new Date().toISOString(),
  };

  // Session-only claim (not stored on the user document). Used for the login digest.
  if (!isAdminSession && options.previousLastLoginAt) {
    const previous = new Date(options.previousLastLoginAt);
    if (!Number.isNaN(previous.getTime())) {
      payload.previousLastLoginAt = previous.toISOString();
    }
  }

  return payload;
}
