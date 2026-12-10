import { emailDomainFromAddress } from "./emailSignupGuards.js";

export const GENERAL_LOGIN_DOMAIN_BLOCK_REASON = "general_domain";

const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

/**
 * Normalize UI/API input: trim, lowercase, strip leading @.
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeLoginDomain(raw) {
  let value = String(raw || "")
    .trim()
    .toLowerCase();
  if (value.startsWith("@")) value = value.slice(1);
  const at = value.lastIndexOf("@");
  if (at >= 0) value = value.slice(at + 1);
  value = value.replace(/\.+$/g, "").replace(/^\.+/, "");
  return value;
}

/**
 * @param {unknown} raw
 * @returns {string|null} normalized domain or null if invalid
 */
export function parseLoginDomain(raw) {
  const domain = normalizeLoginDomain(raw);
  if (!domain || domain.length > 253) return null;
  if (!DOMAIN_RE.test(domain)) return null;
  return domain;
}

/**
 * Exact domain or subdomain of an allowlisted domain.
 * e.g. allowlist "college.edu" matches "college.edu" and "cs.college.edu".
 * @param {string} emailDomain
 * @param {string} allowedDomain
 */
export function emailDomainMatchesAllowed(emailDomain, allowedDomain) {
  const email = String(emailDomain || "")
    .trim()
    .toLowerCase();
  const allowed = String(allowedDomain || "")
    .trim()
    .toLowerCase();
  if (!email || !allowed) return false;
  return email === allowed || email.endsWith(`.${allowed}`);
}

/**
 * @param {string} email
 * @param {string[]} allowedDomains
 */
export function emailMatchesAnyAllowedDomain(email, allowedDomains) {
  const domain = emailDomainFromAddress(email);
  if (!domain) return false;
  const list = Array.isArray(allowedDomains) ? allowedDomains : [];
  if (list.length === 0) return true;
  return list.some((allowed) => emailDomainMatchesAllowed(domain, allowed));
}

/**
 * True when this OAuth flow is the general dashboard (not campus/SPC/admin).
 * @param {unknown} flow
 */
export function isGeneralDashboardOAuthFlow(flow) {
  const f = String(flow || "")
    .trim()
    .toLowerCase();
  return f === "" || f === "signup";
}
