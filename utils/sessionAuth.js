import mongoose from "mongoose";
import User1 from "../models/User1.js";
import { adminIdentityFromEmail } from "../config/constants.js";
import { collegeIdFromEmail } from "./collegeScope.js";

/** Access JWT lifetime, kept slightly longer than the 7-hour UI session. */
export const SESSION_JWT_EXPIRES_IN = "8h";
export const SESSION_COOKIE_MAX_AGE_MS = 8 * 60 * 60 * 1000;

export function currentTokenVersion(user) {
  const n = Number(user?.tokenVersion);
  if (!Number.isInteger(n) || n < 0) return 0;
  return n;
}

export function claimedTokenVersion(decoded) {
  const n = Number(decoded?.tokenVersion);
  if (!Number.isInteger(n) || n < 0) return null;
  return n;
}

export async function bumpTokenVersionByUserId(userId) {
  const id = String(userId || "").trim();
  if (!id || !mongoose.isValidObjectId(id)) return;
  await User1.updateOne({ _id: id }, { $inc: { tokenVersion: 1 } });
}

export async function bumpTokenVersionByEmail(email) {
  const normalized = String(email || "")
    .trim()
    .toLowerCase();
  if (!normalized) return;
  await User1.updateOne({ email: normalized }, { $inc: { tokenVersion: 1 } });
}

/**
 * Rebuild req.user from the signed JWT plus the current User1 row and admin allowlist.
 * Tokens issued before tokenVersion existed are rejected so every user signs in once.
 */
export async function hydrateSessionUser(decoded) {
  if (!decoded?.userId || !decoded?._id) return null;
  const claimed = claimedTokenVersion(decoded);
  if (claimed == null) return null;
  if (!mongoose.isValidObjectId(String(decoded._id))) return null;

  const user = await User1.findById(decoded._id).lean();
  if (!user) return null;
  if (currentTokenVersion(user) !== claimed) return null;

  const email = String(user.email || "")
    .trim()
    .toLowerCase();
  const identity = adminIdentityFromEmail(email);
  const isAdminSession = Boolean(identity);
  const role = isAdminSession
    ? "admin"
    : String(user.role || "student").trim().toLowerCase() || "student";

  return {
    ...decoded,
    userId: user.googleId || decoded.userId,
    email,
    collegeId: collegeIdFromEmail(email),
    _id: String(user._id),
    username: user.username || decoded.username,
    picture: user.profilePicture || decoded.picture || "",
    points: user.points ?? decoded.points ?? 0,
    hasSubmittedMissingCompanyRequest:
      user.hasSubmittedMissingCompanyRequest === true,
    role,
    isAdminSession,
    isSuperAdmin: identity?.isSuperAdmin === true,
    adminScope: identity?.adminScope || null,
    tokenVersion: claimed,
    createdAt: user.createdAt
      ? new Date(user.createdAt).toISOString()
      : decoded.createdAt,
    previousLastLoginAt: decoded.previousLastLoginAt,
  };
}
