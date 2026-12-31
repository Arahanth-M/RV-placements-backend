import jwt from "jsonwebtoken";
import User1 from "../../models/User1.js";
import { buildJwtPayloadFromUser } from "../../utils/jwtUserClaims.js";

export async function createSessionUser(overrides = {}) {
  const email = String(overrides.email || "student@example.com")
    .trim()
    .toLowerCase();
  const googleId = String(overrides.googleId || overrides.userId || `google-${email}`);
  const payload = {
    email,
    googleId,
    username: overrides.username || email.split("@")[0],
    role: overrides.role === "spc" ? "spc" : "student",
    tokenVersion: Number.isInteger(overrides.tokenVersion) ? overrides.tokenVersion : 0,
    lastLoginAt: overrides.lastLoginAt || new Date("2026-01-01T00:00:00.000Z"),
  };
  if (overrides._id) payload._id = overrides._id;
  return User1.create(payload);
}

export function signSessionCookie(user, options = {}) {
  const jwtPayload = buildJwtPayloadFromUser(user, options);
  const token = jwt.sign(jwtPayload, process.env.JWT_SECRET, { expiresIn: "1h" });
  return `token=${token}`;
}

export async function signInTestUser(overrides = {}, jwtOptions = {}) {
  const user = await createSessionUser(overrides);
  return {
    user,
    cookie: signSessionCookie(user, jwtOptions),
  };
}
