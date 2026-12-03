import CompanyStatic from "../models/CompanyStatic.js";
import {
  businessModelForGeneralCategory,
  parseGeneralCompanyCategoryParam,
} from "../utils/generalCompanyCategory.js";
import { invalidateTeaserCompanyCache } from "./billing/teaserCompanies.js";

/** Matches `nameKeyFromNameForWrite` in companyService (trim + lower-case only). */
function nameKeyFromName(name) {
  if (name == null) return "";
  return String(name).trim().toLowerCase();
}

/**
 * Insert-only create for platform admin.
 * Writes a single new `companies` document. Never updates existing rows.
 * Does not create company_visits (stays off /rvce campus lists).
 *
 * @param {{ name: unknown, categoryId: unknown, about?: unknown }} input
 * @param {{ name?: string, email?: string }|null} [submittedBy]
 * @returns {Promise<{ company: object }>}
 */
export async function createPlatformListedCompany(input, submittedBy = null) {
  const name = String(input?.name || "").trim();
  if (!name) {
    const err = new Error("Company name is required.");
    err.status = 400;
    throw err;
  }

  const categoryId = parseGeneralCompanyCategoryParam(input?.categoryId);
  if (!categoryId) {
    const err = new Error("A valid category is required.");
    err.status = 400;
    throw err;
  }

  const business_model = businessModelForGeneralCategory(categoryId);
  if (!business_model) {
    const err = new Error("Could not map category to business model.");
    err.status = 400;
    throw err;
  }

  const about = String(input?.about || "").trim();
  const nameKey = nameKeyFromName(name);
  if (!nameKey) {
    const err = new Error("Company name is required.");
    err.status = 400;
    throw err;
  }

  const existing = await CompanyStatic.findOne({ nameKey }).select({ _id: 1, name: 1 }).lean();
  if (existing) {
    const err = new Error(
      `A company named "${existing.name || name}" already exists. Duplicate names are not allowed.`
    );
    err.status = 409;
    throw err;
  }

  const now = new Date();
  const doc = {
    name,
    nameKey,
    business_model,
    about: about || "",
    platformListed: true,
    verified: false,
    verifiedAt: null,
    verifiedNotes: "",
    must_do_topics: [],
    prev_coding_ques: [],
    helpfulCount: 0,
    helpfulUsers: [],
    detailRequestUsers: [],
    createdAt: now,
    updatedAt: now,
  };

  if (submittedBy && (submittedBy.name || submittedBy.email)) {
    doc.submittedBy = {
      name: String(submittedBy.name || "").trim(),
      email: String(submittedBy.email || "").trim(),
    };
  }

  let company;
  try {
    company = await CompanyStatic.create(doc);
  } catch (e) {
    if (e?.code === 11000) {
      const err = new Error(
        `A company named "${name}" already exists. Duplicate names are not allowed.`
      );
      err.status = 409;
      throw err;
    }
    throw e;
  }

  invalidateTeaserCompanyCache();

  return {
    company: {
      _id: company._id,
      name: company.name,
      business_model: company.business_model,
      about: company.about || "",
      platformListed: true,
      categoryId,
    },
  };
}

/**
 * List cards for companies that were platform-admin created (no campus visit required).
 * Read-only; does not mutate existing companies.
 * @returns {Promise<object[]>}
 */
export async function listPlatformListedCompaniesForGeneral() {
  const rows = await CompanyStatic.find({ platformListed: true })
    .select({
      _id: 1,
      name: 1,
      logo: 1,
      business_model: 1,
      verified: 1,
      verifiedAt: 1,
      verifiedNotes: 1,
      helpfulCount: 1,
      platformListed: 1,
    })
    .lean();

  return (Array.isArray(rows) ? rows : []).map((row) => ({
    _id: row._id,
    name: String(row.name || "").trim(),
    logo: row.logo,
    business_model: String(row.business_model || "").trim(),
    verified: row.verified === true,
    verifiedAt: row.verifiedAt || null,
    verifiedNotes: String(row.verifiedNotes || "").trim(),
    helpfulCount: Number(row.helpfulCount) || 0,
    platformListed: true,
  }));
}
