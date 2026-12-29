import CompanyStatic from "../../models/CompanyStatic.js";
import CompanyVisit from "../../models/CompanyVisit.js";
import {
  GENERAL_COMPANY_CATEGORIES,
  classifyGeneralCompanyCategory,
} from "../../utils/generalCompanyCategory.js";
import { matchApprovedVisitYearInDetailYearsExpr } from "../../utils/placementYears.js";

const TEASER_TTL_MS = 60 * 1000;
let cache = { at: 0, byCategory: {}, ids: new Set() };

function sortByName(a, b) {
  return String(a?.name || "").localeCompare(String(b?.name || ""), undefined, {
    sensitivity: "base",
  });
}

/**
 * Companies that /general Student Corner actually lists: approved campus visits
 * plus platform-listed companies with no visit.
 */
async function loadGeneralListedCompanies() {
  const visitIds = await CompanyVisit.distinct("companyId", {
    status: "approved",
    ...matchApprovedVisitYearInDetailYearsExpr(),
  });
  const rows = await CompanyStatic.find({
    $or: [{ _id: { $in: visitIds } }, { platformListed: true }],
  })
    .select({ _id: 1, name: 1, business_model: 1, logo: 1 })
    .lean();
  return Array.isArray(rows) ? rows : [];
}

/**
 * First company in each /general category after A–Z name sort.
 * Matches GeneralCompanyList: unique listed companies, sort by name, then group.
 */
export async function getTeaserCompanyIndex() {
  const now = Date.now();
  if (now - cache.at < TEASER_TTL_MS && cache.byCategory) {
    return cache;
  }

  const rows = await loadGeneralListedCompanies();
  const sorted = [...rows].sort(sortByName);
  const byCategory = Object.fromEntries(
    GENERAL_COMPANY_CATEGORIES.map((category) => [category.id, null])
  );

  for (const row of sorted) {
    const categoryId = classifyGeneralCompanyCategory(row?.business_model);
    if (byCategory[categoryId]) continue;
    byCategory[categoryId] = {
      _id: String(row._id),
      name: String(row.name || "").trim(),
      categoryId,
    };
  }

  const ids = new Set(
    Object.values(byCategory)
      .filter(Boolean)
      .map((row) => row._id)
  );

  cache = { at: now, byCategory, ids };
  return cache;
}

export async function isTeaserCompanyId(companyId) {
  const id = String(companyId || "").trim();
  if (!id) return false;
  const index = await getTeaserCompanyIndex();
  return index.ids.has(id);
}

export function invalidateTeaserCompanyCache() {
  cache = { at: 0, byCategory: {}, ids: new Set() };
}
