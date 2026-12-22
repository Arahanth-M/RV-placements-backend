import crypto from "node:crypto";

const INTERN_RE = /\b(intern|interns|internship|apprentice|apprenticeship)\b/i;
const SENIOR_RE =
  /\b(senior|sr|lead|principal|staff engineer|head|director|manager|architect|vp|vice president|chief|avp)\b/i;
const ENTRY_RE =
  /\b(fresher|freshers|graduate|graduates|trainee|trainees|entry[\s-]?level|junior|jr|new grad|campus|sde[\s-]?(?:1|i)|engineer[\s-]?(?:1|i))\b/i;
const YEARS_RE = /(\d{1,2})\s*\+?\s*(?:(?:-|–|to)\s*\d{1,2}\s*)?(?:yrs?|years?)\b/i;

const JUNK_COMPANY_NAMES = new Set(["test", "testing", "test company", "demo", "na", "n/a", "xyz", "abc"]);
const REMOTE_RE = /\b(remote|work from home|wfh)\b/i;

function cleanText(value, maxLength) {
  const text = String(value ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!maxLength || text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 1).trimEnd()}…`;
}

function finiteOrNull(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Best-effort level from the job title (Adzuna has no experience field).
 * @returns {"intern"|"entry"|"mid"|"senior"|"unknown"}
 */
export function classifyExperienceLevel(title) {
  const t = String(title || "");
  if (!t.trim()) return "unknown";
  if (INTERN_RE.test(t)) return "intern";
  if (SENIOR_RE.test(t)) return "senior";
  if (ENTRY_RE.test(t)) return "entry";
  const years = t.match(YEARS_RE);
  if (years) {
    const min = Number(years[1]);
    if (min >= 5) return "senior";
    if (min >= 2) return "mid";
    return "entry";
  }
  return "unknown";
}

export function isJunkListing({ title, companyName }) {
  const t = String(title || "").trim();
  if (!t || /^test\b/i.test(t)) return true;
  const company = String(companyName || "").trim().toLowerCase();
  return JUNK_COMPANY_NAMES.has(company);
}

export function jobDedupeKey({ title, companyName, city }) {
  const norm = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return crypto
    .createHash("sha1")
    .update(`${norm(title)}|${norm(companyName)}|${norm(city)}`)
    .digest("hex");
}

function isHttpsUrl(value) {
  try {
    return new URL(String(value)).protocol === "https:";
  } catch {
    return false;
  }
}

function parsePostedAt(value) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Map one Adzuna search result to JobOpening fields. Returns null for listings we drop.
 * @param {object} raw
 */
export function normalizeAdzunaJob(raw) {
  const externalId = String(raw?.id ?? "").trim();
  const title = cleanText(raw?.title, 300);
  const companyName = cleanText(raw?.company?.display_name, 200);
  const applyUrl = String(raw?.redirect_url || "").trim();
  const postedAt = parsePostedAt(raw?.created);

  if (!externalId || !postedAt || !isHttpsUrl(applyUrl)) return null;
  if (isJunkListing({ title, companyName })) return null;

  const area = Array.isArray(raw?.location?.area) ? raw.location.area.map((a) => cleanText(a, 100)) : [];
  const display = cleanText(raw?.location?.display_name, 200);
  const city = area.length >= 3 ? area[area.length - 1] : "";
  const state = area.length >= 2 ? area[1] : "";
  const contractTime = ["full_time", "part_time"].includes(raw?.contract_time) ? raw.contract_time : null;
  const contractType = ["permanent", "contract"].includes(raw?.contract_type) ? raw.contract_type : null;

  return {
    source: "adzuna",
    externalId,
    title,
    company: { name: companyName },
    location: {
      display: display || area.slice(1).reverse().join(", ") || "India",
      city,
      state,
      country: area[0] || "India",
      isRemote: REMOTE_RE.test(`${title} ${display}`),
    },
    descriptionSnippet: cleanText(raw?.description, 600),
    category: {
      tag: cleanText(raw?.category?.tag, 100),
      label: cleanText(raw?.category?.label, 100),
    },
    experienceLevel: classifyExperienceLevel(title),
    contractTime,
    contractType,
    salary: {
      min: finiteOrNull(raw?.salary_min),
      max: finiteOrNull(raw?.salary_max),
      isPredicted: String(raw?.salary_is_predicted) === "1",
    },
    applyUrl,
    postedAt,
    dedupeKey: jobDedupeKey({ title, companyName, city: city || display }),
  };
}
