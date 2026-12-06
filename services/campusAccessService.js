import Student from "../models/Student.js";
import { isRvceCollegeEmail } from "../utils/collegeScope.js";

/**
 * Who may enter the campus dashboard (`/rvce`).
 *
 * - Campus admins, platform owners and SPC accounts: always (they are not on the student roster).
 * - Everyone else: an `@rvce.edu.in` address that exists in the `students` collection.
 *
 * Returns `null` when the roster cannot be checked, so a database hiccup does not lock
 * students out. The client only blocks on an explicit `false`.
 *
 * @param {{ email?: unknown, role?: unknown, isAdminSession?: unknown, isSuperAdmin?: unknown }|null|undefined} claims
 * @returns {Promise<boolean|null>}
 */
export async function resolveCampusAccess(claims) {
  if (!claims) return false;
  if (claims.isAdminSession === true || claims.isSuperAdmin === true) return true;
  if (String(claims.role || "").trim().toLowerCase() === "spc") return true;

  const email = String(claims.email || "").trim().toLowerCase();
  if (!email || !isRvceCollegeEmail(email)) return false;

  try {
    return Boolean(await Student.exists({ email }));
  } catch (error) {
    console.error("resolveCampusAccess:", error?.message || error);
    return null;
  }
}
