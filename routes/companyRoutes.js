import optionalAuthJWT from "../middleware/optionalAuthJWT.js";
import {
  applyCollegeScopeToCompanyPayload,
  collegeIdFromUser,
  COLLEGE_ID_RVITM,
  DEFAULT_COLLEGE_ID,
} from "../utils/collegeScope.js";
import express from "express";
import authJWT from "../middleware/authJWT.js";
import requireAdmin from "../middleware/requireAdmin.js";
import requirePlatformAdmin from "../middleware/requirePlatformAdmin.js";
import validateRequest from "../middleware/validateRequest.js";
import { companyCreateSchema } from "../validations/company.validation.js";
import { submissionInputSchema } from "../validations/submission.validation.js";
import dotenv from "dotenv";
import Submission from "../models/Submission.js";
import Student from "../models/Student.js";
import { getCompanyFocusTags } from "../utils/companyFocusTags.js";
import { attachPlacementCategoryToCompany } from "../utils/ctcCategory.js";
import { sortCompaniesForCategoryPreview } from "../utils/companyCategoryPreviewBuckets.js";
import { bringAdminPinnedTrendingFirst } from "../utils/visitDateSort.js";
import { projectCompanyListResponse } from "../utils/companyListProjection.js";
import { COMPANY_VISIT_DEFAULT_YEAR } from "../utils/placementYears.js";
import redis from "../utils/redis.js";
import { companyDetailRedisKey, invalidateCompanyDetailCache } from "../services/companyDetailCache.js";
import {
  getCachedCompanyList,
  getCachedGeneralCategoryCounts,
  setCachedCompanyList,
  setCachedGeneralCategoryCounts,
} from "../services/companyListCache.js";
import {
  GENERAL_COMPANY_CATEGORIES,
  groupCompaniesByGeneralCategory,
} from "../utils/generalCompanyCategory.js";
import { attachTrendingFlagsToCompanyList, attachAdminCompanyCardViews, stripCompanyListViews } from "../services/companyCardTrending.js";
import { attachCardContentUpdatedAt } from "../services/companyCardContentUpdated.js";
import { attachPlatformPrepCoverageToCompanyList } from "../services/companyPlatformPrepCoverage.js";
import { listPlatformPrepCatalog } from "../services/platformPrepCatalogService.js";
import {
  attachMyQuestionReports,
  createQuestionReport,
  getReportQuota,
  listMyQuestionReports,
  undoMyQuestionReport,
} from "../services/questionReportService.js";
import {
  attachMyInterviewProgress,
  setInterviewQuestionDone,
} from "../services/companyInterviewProgressService.js";
import {
  attachMyContentBookmarks,
  createContentBookmark,
  deleteContentBookmark,
  getBookmarkQuota,
  listMyContentBookmarks,
} from "../services/contentBookmarkService.js";
import { listPlatformListedCompaniesForGeneral } from "../services/createPlatformCompanyService.js";
import {
  getCompanyPlatformDetailById,
  isPlatformCompanyScope,
  stripPaidPlatformDetailTabs,
} from "../services/companyPlatformDetailService.js";
import {
  getPlatformContentForEditor,
  savePlatformContentFromEditor,
} from "../services/platformContentEditorService.js";
import {
  evaluateCompanyCardAccess,
  paywallPayload,
} from "../services/billing/accessService.js";
import {
  getCompanyDetailRequestStatus,
  submitCompanyDetailRequest,
} from "../services/companyDetailRequestService.js";
import {
  getCompanyConnectRequestStatus,
  submitCompanyConnectRequest,
} from "../services/companyConnectRequestService.js";
import { recordDauActivitySafe } from "../services/dau/recordDauActivity.js";
import CompanyStatic from "../models/CompanyStatic.js";
import User1 from "../models/User1.js";
import {
  addHelpfulVote,
  createCompanyWithVisit,
  getApprovedPlacementYearsForCompany,
  getCompanyDetailLegacyMergedById,
  getCompanyMergedForAdminById,
  incrementVisitViews,
  getCompanyCategoryPreviewLogos,
  listApprovedCompaniesLegacyMerged,
  mergeToLegacyShape,
  normalizeCompanyDetailYear,
} from "../services/companyService.js";
import {
  clusterKeyFromPlacementVisitClusterField,
  normalizePlacementClusterQuery,
} from "../utils/placementCluster.js";
import { getPlacementHubSettingsForApi } from "../services/placementHubSettingsService.js";
import { attachExperienceEntryDatesFromDb } from "../services/experienceEntryDatesAttach.js";
import {
  attachInterviewExperienceLikes,
  toggleInterviewExperienceLike,
} from "../services/interviewExperienceLikeService.js";
import mongoose from "mongoose";
import { getAuthUserModel } from "../utils/authUserModel.js";
dotenv.config();

/** Redis TTL for GET /api/companies/:id payload cache (keep short — placement rows change often) */
const COMPANY_DETAIL_REDIS_TTL_SECONDS = 3 * 60;

/** Hover/touch prefetch must not count as opening a company card. */
function isCompanyDetailPrefetch(req) {
  const raw = String(req.query?.prefetch ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true";
}

async function presentCompanyListForViewer(list, req) {
  const withTrending = await attachTrendingFlagsToCompanyList(list);
  const withPinnedFirst = bringAdminPinnedTrendingFirst(withTrending);
  const withContentUpdated = await attachCardContentUpdatedAt(withPinnedFirst);
  const withoutViews = stripCompanyListViews(withContentUpdated);
  const withPrepCoverage = await attachPlatformPrepCoverageToCompanyList(withoutViews);
  if (req.user?.isAdminSession === true) {
    return attachAdminCompanyCardViews(withPrepCoverage);
  }
  return withPrepCoverage;
}

function omitViewsUnlessAdmin(payload, req) {
  if (req.user?.isAdminSession === true) return payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payload;
  if (!Object.prototype.hasOwnProperty.call(payload, "views")) return payload;
  const next = { ...payload };
  delete next.views;
  return next;
}

async function companyDetailForViewer(payload, req) {
  const email = String(req.user?.email || "").trim().toLowerCase();
  const withLikes = await attachInterviewExperienceLikes(payload, email);
  return omitViewsUnlessAdmin(withLikes, req);
}

const companyRouter = express.Router();

companyRouter.post("/", authJWT, requireAdmin, validateRequest(companyCreateSchema), async (req, res) => {
  try {
    // Legacy create path: single document — now `createCompanyWithVisit` → `companies` + `company_visits`
    // const newCompany = new Company({
    //   ...req.body,
    //   submittedBy: {
    //     name: req.user.username,
    //     email: req.user.email,
    //   },
    // });
    // await newCompany.save();
    // res.status(201).json(newCompany);

    const { company, visit } = await createCompanyWithVisit({
      ...req.body,
      submittedBy: {
        name: req.user.username,
        email: req.user.email,
      },
      collegeId: collegeIdFromUser(req.user),
    });
    const merged = applyCollegeScopeToCompanyPayload(
      mergeToLegacyShape(company, visit),
      collegeIdFromUser(req.user)
    );
    return res.status(201).json(merged);
  } catch (err) {
    console.error("Error creating company:", err);
    res.status(500).json({ message: "Server error" });
  }
});

/** Sorted list behind GET /api/companies (Redis-cached, before per-viewer fields). */
async function loadSortedCompanyList(selectedYear, requestedCluster, collegeId) {
  const cachedList = await getCachedCompanyList(
    selectedYear,
    requestedCluster,
    collegeId
  );
  if (cachedList) return cachedList;

  // Cluster-scoped merge (Mongo read-only). Filter retained as safety net.
  const companies = await listApprovedCompaniesLegacyMerged(
    selectedYear,
    collegeId,
    requestedCluster
  );
  const scopedCompanies =
    requestedCluster == null
      ? companies
      : companies.filter(
          (c) =>
            clusterKeyFromPlacementVisitClusterField(c?.cluster) === requestedCluster
        );

  const list = scopedCompanies.map((c) => {
    const focusTags = getCompanyFocusTags(c);
    const { onlineQuestions, interviewQuestions, interviewProcess, Must_Do_Topics, ...rest } = c;
    const withCategory = attachPlacementCategoryToCompany(
      { ...rest, focusTags },
      { collegeId }
    );
    return projectCompanyListResponse({
      ...withCategory,
      // Prefer list meta (already college-scoped with RVITM→RVCE CTC fallback).
      category: c.category ?? withCategory.category,
      totalCtcRupees:
        c.totalCtcRupees != null ? c.totalCtcRupees : withCategory.totalCtcRupees,
      placementAnyYearPpoOnCampus: c.placementAnyYearPpoOnCampus,
      placementHasDreamTierVisit: c.placementHasDreamTierVisit,
      placementDreamTierForListingYear: c.placementDreamTierForListingYear,
      placementSummerInternshipForListingYear:
        c.placementSummerInternshipForListingYear,
      placementSummerStrictVisitForListingYear:
        c.placementSummerStrictVisitForListingYear,
      placementDreamDisplayType: c.placementDreamDisplayType,
      placementDreamDetailYear: c.placementDreamDetailYear,
      placementSummerDisplayType: c.placementSummerDisplayType,
      placementSummerDetailYear: c.placementSummerDetailYear,
      placementInternshipOnlyForListingYear: c.placementInternshipOnlyForListingYear,
      placementInternshipOnlyDisplayType: c.placementInternshipOnlyDisplayType,
      placementInternshipOnlyDetailYear: c.placementInternshipOnlyDetailYear,
    });
  });

  const visitSortYear =
    selectedYear != null && selectedYear !== ""
      ? normalizeCompanyDetailYear(selectedYear) ?? COMPANY_VISIT_DEFAULT_YEAR
      : COMPANY_VISIT_DEFAULT_YEAR;

  const sorted = sortCompaniesForCategoryPreview(list, {
    defaultYear: visitSortYear,
    prioritizeNonZeroGotIn: collegeId === COLLEGE_ID_RVITM,
  });
  await setCachedCompanyList(selectedYear, requestedCluster, collegeId, sorted);
  return sorted;
}

companyRouter.get("/", optionalAuthJWT, async (req, res) => {
  try {
    const collegeId = req.user
      ? collegeIdFromUser(req.user)
      : DEFAULT_COLLEGE_ID;
    const sorted = await loadSortedCompanyList(
      req.query?.year,
      normalizePlacementClusterQuery(req.query?.cluster),
      collegeId
    );
    return res.json(await presentCompanyListForViewer(sorted, req));
  } catch (e) {
    console.error("❌ Error fetching companies:", e.message);
    return res.status(500).json({ error: "Server error" });
  }
});

/**
 * /general hub tile counts: same companies as the page (GET / + /platform-listed,
 * deduped by _id) grouped by business model. Read-only; must stay above `GET /:id`.
 */
companyRouter.get("/general-category-counts", optionalAuthJWT, async (req, res) => {
  try {
    const collegeId = req.user
      ? collegeIdFromUser(req.user)
      : DEFAULT_COLLEGE_ID;
    const cached = await getCachedGeneralCategoryCounts(collegeId);
    if (cached) return res.json(cached);

    const [visitList, platformListed] = await Promise.all([
      loadSortedCompanyList(null, null, collegeId),
      listPlatformListedCompaniesForGeneral().catch(() => []),
    ]);
    const seen = new Set();
    const unique = [];
    for (const company of [...visitList, ...(Array.isArray(platformListed) ? platformListed : [])]) {
      const id = company?._id != null ? String(company._id) : "";
      if (!id || seen.has(id)) continue;
      seen.add(id);
      unique.push(company);
    }
    const grouped = groupCompaniesByGeneralCategory(unique);
    const payload = {
      counts: Object.fromEntries(
        GENERAL_COMPANY_CATEGORIES.map((category) => [
          category.id,
          (grouped[category.id] || []).length,
        ])
      ),
      total: unique.length,
    };
    await setCachedGeneralCategoryCounts(collegeId, payload);
    return res.json(payload);
  } catch (e) {
    console.error("❌ Error fetching general category counts:", e?.message);
    return res.status(500).json({ error: "Server error" });
  }
});

/** Per-cluster Open dream minimum LPA (admin-configurable; public read). */
companyRouter.get("/placement-hub-settings", async (_req, res) => {
  try {
    const settings = await getPlacementHubSettingsForApi();
    return res.json(settings);
  } catch (e) {
    console.error("❌ Error fetching placement hub settings:", e?.message);
    return res.status(500).json({ error: "Server error" });
  }
});

/** Lightweight category-tile data (counts + 5 logo rows per bucket) — must stay above `GET /:id` */
companyRouter.get("/preview-logos", optionalAuthJWT, async (req, res) => {
  try {
    const selectedYear = req.query?.year;
    const cluster = normalizePlacementClusterQuery(req.query?.cluster);
    const collegeId = req.user
      ? collegeIdFromUser(req.user)
      : DEFAULT_COLLEGE_ID;
    const payload = await getCompanyCategoryPreviewLogos(
      selectedYear,
      cluster,
      collegeId
    );
    return res.json(payload);
  } catch (e) {
    console.error("❌ Error fetching preview logos:", e?.message);
    return res.status(500).json({ error: "Server error" });
  }
});

/**
 * Lightweight company name list for autocomplete (PrepPath, etc.).
 * CompanyStatic only — no visit merge. Must stay above `GET /:id`.
 */
companyRouter.get("/names", async (_req, res) => {
  try {
    const rows = await CompanyStatic.find({})
      .select({ _id: 1, name: 1 })
      .sort({ name: 1 })
      .lean();
    const list = (Array.isArray(rows) ? rows : [])
      .map((c) => ({
        _id: c._id,
        name: String(c?.name || "").trim(),
      }))
      .filter((c) => c._id && c.name);
    return res.json(list);
  } catch (e) {
    console.error("❌ Error fetching company names:", e?.message);
    return res.status(500).json({ error: "Server error" });
  }
});

/**
 * Platform admin company-prep index: same companies as data entry, with the
 * business model Student Corner categories use and coverage counts.
 * Must stay above `GET /:id`.
 */
companyRouter.get("/platform-prep-catalog", authJWT, requirePlatformAdmin, async (_req, res) => {
  try {
    const list = await listPlatformPrepCatalog();
    return res.json(list);
  } catch (e) {
    console.error("❌ Error fetching platform prep catalog:", e?.message);
    return res.status(500).json({ error: "Server error" });
  }
});

/**
 * /general Student Corner: companies created by platform admin (platformListed)
 * that have no campus visit — merge client-side with GET /api/companies.
 * Must stay above `GET /:id`.
 */
companyRouter.get("/platform-listed", optionalAuthJWT, async (req, res) => {
  try {
    const listed = await listPlatformListedCompaniesForGeneral();
    const withCoverage = await attachPlatformPrepCoverageToCompanyList(listed);
    return res.json(withCoverage);
  } catch (e) {
    console.error("❌ Error fetching platform-listed companies:", e?.message);
    return res.status(500).json({ error: "Server error" });
  }
});

/** Student's own reported questions. Must stay above `GET /:id`. */
companyRouter.get("/question-reports/mine", authJWT, async (req, res) => {
  try {
    const [reports, quota] = await Promise.all([
      listMyQuestionReports(req.user?.email),
      getReportQuota(req.user?.email),
    ]);
    return res.json({ reports, quota });
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error("❌ Error listing my question reports:", error);
    return res.status(status).json({ error: error?.message || "Could not load your reports" });
  }
});

companyRouter.delete("/question-reports/:reportId", authJWT, async (req, res) => {
  try {
    return res.json(await undoMyQuestionReport(req.params.reportId, req.user?.email));
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error("❌ Error undoing question report:", error);
    return res.status(status).json({ error: error?.message || "Could not undo this report" });
  }
});

/** Student's own bookmarked OA questions, interview questions, and experiences. Must stay above `GET /:id`. */
companyRouter.get("/bookmarks/mine", authJWT, async (req, res) => {
  try {
    const [bookmarks, quota] = await Promise.all([
      listMyContentBookmarks(req.user),
      getBookmarkQuota(req.user),
    ]);
    return res.json({ bookmarks, quota });
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error("❌ Error listing my bookmarks:", error);
    return res.status(status).json({ error: error?.message || "Could not load your bookmarks" });
  }
});

companyRouter.post("/bookmarks", authJWT, async (req, res) => {
  try {
    const result = await createContentBookmark({
      user: req.user,
      companyId: req.body?.companyId,
      kind: req.body?.kind,
      itemId: req.body?.itemId,
    });
    const quota = await getBookmarkQuota(req.user);
    return res.status(result.alreadyBookmarked ? 200 : 201).json({ ...result, quota });
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error("❌ Error saving bookmark:", error);
    if (status === 402 && error?.paywall) {
      return res.status(402).json(error.paywall);
    }
    return res.status(status).json({
      error: error?.message || "Could not save this bookmark",
      ...(error?.code ? { code: error.code } : {}),
    });
  }
});

companyRouter.delete("/bookmarks/:bookmarkId", authJWT, async (req, res) => {
  try {
    return res.json(await deleteContentBookmark(req.params.bookmarkId, req.user));
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error("❌ Error removing bookmark:", error);
    return res.status(status).json({ error: error?.message || "Could not unmark this item" });
  }
});

/** Temporary /general/data-entry editor. GET does not create documents. */
companyRouter.get("/platform-content/:id", authJWT, requirePlatformAdmin, async (req, res) => {
  try {
    const payload = await getPlatformContentForEditor(req.params.id);
    if (!payload) return res.status(404).json({ error: "Company not found" });
    return res.json(payload);
  } catch (e) {
    console.error("❌ Error fetching platform content:", e?.message);
    return res.status(500).json({ error: "Server error" });
  }
});

companyRouter.put("/platform-content/:id", authJWT, requirePlatformAdmin, async (req, res) => {
  try {
    const payload = await savePlatformContentFromEditor(req.params.id, req.body);
    await invalidateCompanyDetailCache(req.params.id);
    return res.json(payload);
  } catch (e) {
    const status = Number(e?.status) || 500;
    if (status >= 500) console.error("❌ Error saving platform content:", e?.message);
    return res.status(status).json({ error: e?.message || "Server error" });
  }
});

const HOME_STATS_TTL_MS = 60 * 1000;
let homeStatsCache = { at: 0, registeredUsers: 0 };

/**
 * Public homepage highlights. Counts every users1 row (RVCE + RVITM).
 * Must stay above `GET /:id`.
 */
companyRouter.get("/home-stats", async (_req, res) => {
  try {
    const now = Date.now();
    if (now - homeStatsCache.at < HOME_STATS_TTL_MS) {
      return res.json({ registeredUsers: homeStatsCache.registeredUsers });
    }
    const registeredUsers = await User1.countDocuments();
    homeStatsCache = { at: now, registeredUsers };
    return res.json({ registeredUsers });
  } catch (e) {
    console.error("❌ Error fetching home stats:", e?.message);
    return res.status(500).json({ error: "Server error" });
  }
});

companyRouter.post("/helpful/status/batch", authJWT, async (req, res) => {
  try {
    if (!req.user || !req.user.email) {
      return res.status(401).json({ error: "You must be logged in to view helpful status" });
    }

    const rawCompanyIds = Array.isArray(req.body?.companyIds) ? req.body.companyIds : [];
    const uniqueIds = [...new Set(rawCompanyIds.map((id) => String(id || "").trim()).filter(Boolean))];

    if (uniqueIds.length === 0) {
      return res.json({ statuses: {} });
    }

    const objectIds = uniqueIds
      .map((id) => {
        try {
          return new mongoose.Types.ObjectId(id);
        } catch {
          return null;
        }
      })
      .filter(Boolean);

    if (objectIds.length === 0) {
      return res.json({ statuses: {} });
    }

    const companiesCol = mongoose.connection.db?.collection("companies");
    const rows =
      (await companiesCol
        ?.find({ _id: { $in: objectIds } })
        .project({ _id: 1, helpfulUsers: 1, helpfulCount: 1 })
        .toArray()) || [];

    const statuses = {};
    for (const row of rows) {
      const helpfulUsers = Array.isArray(row.helpfulUsers) ? row.helpfulUsers : [];
      statuses[String(row._id)] = {
        hasUpvoted: helpfulUsers.includes(req.user.email),
        helpfulCount: row.helpfulCount ?? 0,
      };
    }

    return res.json({ statuses });
  } catch (error) {
    console.error("❌ Error fetching batch helpful status:", error);
    return res.status(500).json({ error: "Error fetching helpful status" });
  }
});

companyRouter.get("/:id", authJWT, async (req, res) => {
  const id = req.params.id;
  const platformScope = isPlatformCompanyScope(req.query);
  const placementVisitYear = normalizeCompanyDetailYear(req.query?.year);
  const placementCompanyVisitIdRaw = String(req.query?.placementCompanyVisitId || "").trim();
  const useExactVisitHint = placementCompanyVisitIdRaw !== "";
  const placementClusterResolved = normalizePlacementClusterQuery(
    req.query?.placementCluster
  );
  // Exact visit-id detail fetch must bypass cache because cache key does not include visit-id.
  const key = useExactVisitHint
    ? null
    : companyDetailRedisKey(
        id,
        placementVisitYear,
        req.query?.placementContext,
        placementClusterResolved
      );

  try {
    const isAdminSession = req.user?.isAdminSession === true || req.user?.role === "admin";
    const collegeId = collegeIdFromUser(req.user);
    if (!isAdminSession && !platformScope) {
      const loginEmail = String(req.user?.email || "").trim().toLowerCase();
      if (!loginEmail) {
        return res.status(403).json({ error: "access is restricted by organization" });
      }
      const studentRecord = await Student.findOne({ email: loginEmail })
        .select("_id")
        .lean();
      if (!studentRecord) {
        return res.status(403).json({ error: "access is restricted by organization" });
      }
    }

    if (platformScope) {
      let access = null;
      try {
        access = await evaluateCompanyCardAccess({
          userId: String(req.user?.userId || ""),
          companyId: id,
          user: req.user,
        });
        if (!access.allowed) {
          const preview = await getCompanyPlatformDetailById(id);
          if (!preview) {
            return res.status(404).json({ error: "Company not found" });
          }
          const body = paywallPayload(access.error);
          return res.json(
            omitViewsUnlessAdmin(
              {
                ...stripPaidPlatformDetailTabs(preview),
                isTeaser: false,
                tabsLocked: true,
                paywall: body,
              },
              req
            )
          );
        }
      } catch (accessErr) {
        if (accessErr?.code === "COMPANY_NOT_FOUND") {
          return res.status(404).json({ error: "Company not found" });
        }
        throw accessErr;
      }
      const platformPayload = await getCompanyPlatformDetailById(id);
      if (!platformPayload) {
        return res.status(404).json({ error: "Company not found" });
      }
      const skipOpenSideEffects = isCompanyDetailPrefetch(req);
      const AuthUserModel = getAuthUserModel(req);
      if (!skipOpenSideEffects) {
        recordDauActivitySafe(req.user, {
          action: "opened_company",
          openedCompany: platformPayload?.name,
        });
        AuthUserModel.updateOne(
          { _id: req.user?._id },
          { $set: { lastLoginAt: new Date(), lastActiveAt: new Date() } }
        ).catch(() => {});
      }
      const platformDetail = await companyDetailForViewer(
        { ...platformPayload, isTeaser: access?.isTeaser === true },
        req
      );
      const withReports = await attachMyQuestionReports(platformDetail, req.user?.email);
      const withBookmarks = await attachMyContentBookmarks(withReports, req.user);
      return res.json(await attachMyInterviewProgress(withBookmarks, req.user));
    }

    const AuthUserModel = getAuthUserModel(req);
    const skipOpenSideEffects = isCompanyDetailPrefetch(req);
    const touchUserActivity = (companyName) => {
      if (skipOpenSideEffects) return Promise.resolve();
      recordDauActivitySafe(req.user, {
        action: "opened_company",
        openedCompany: companyName,
      });
      return AuthUserModel.updateOne(
        { _id: req.user?._id },
        { $set: { lastLoginAt: new Date(), lastActiveAt: new Date() } }
      ).catch(() => {});
    };

    let companyOid = null;
    try {
      companyOid = new mongoose.Types.ObjectId(id);
    } catch {
      companyOid = null;
    }

    let cached = null;
    if (key) {
      try {
        cached = await redis.get(key);
      } catch {
        // Redis down or error — continue to MongoDB without logging
      }
    }
    if (cached != null && cached !== "") {
      try {
        const parsed = JSON.parse(cached);
        const placementYearsAvailable = companyOid
          ? await getApprovedPlacementYearsForCompany(
              companyOid,
              placementClusterResolved
            )
          : [];
        await Promise.all([
          skipOpenSideEffects || !companyOid
            ? Promise.resolve()
            : incrementVisitViews(companyOid, null, placementVisitYear).catch(() => {}),
          touchUserActivity(parsed?.name),
        ]);
        console.log("HIT — company found in Redis and served from cache:", id, "y=", placementVisitYear);
        const categorized = attachPlacementCategoryToCompany(
          {
            ...parsed,
            placementVisitYear,
            placementYearsAvailable,
          },
          {
            clusterKey: placementClusterResolved ?? parsed?.cluster,
            placementYear: placementVisitYear,
            collegeId,
          }
        );
        const scoped = applyCollegeScopeToCompanyPayload(categorized, collegeId);
        const withExperienceDates = await attachExperienceEntryDatesFromDb(
          scoped,
          companyOid
        );
        return res.json(
          await companyDetailForViewer(
            {
              ...withExperienceDates,
              category: categorized.category,
              totalCtcRupees: categorized.totalCtcRupees,
            },
            req
          )
        );
      } catch {
        // Bad cache payload — fall through to MongoDB
      }
    }

    console.log("MISS — company not in Redis; fetched from MongoDB:", id, "y=", placementVisitYear);

    const { merged: companyObj, visit: visitForViews } = await getCompanyDetailLegacyMergedById(
      id,
      placementVisitYear,
      req.query?.placementContext,
      useExactVisitHint ? placementCompanyVisitIdRaw : null,
      placementClusterResolved
    );

    if (!companyObj) {
      return res.status(404).json({ error: "Company not found" });
    }

    if (!companyOid) {
      return res.status(404).json({ error: "Company not found" });
    }

    const placementYearsAvailable = await getApprovedPlacementYearsForCompany(
      companyOid,
      placementClusterResolved
    );

    await Promise.all([
      skipOpenSideEffects
        ? Promise.resolve()
        : incrementVisitViews(companyOid, visitForViews?._id ?? null, placementVisitYear).catch(() => {}),
      touchUserActivity(companyObj?.name),
    ]);

    // Convert Map -> Object for each role (if any Map slipped through)
    if (Array.isArray(companyObj.roles)) {
      companyObj.roles = companyObj.roles.map((role) => {
        if (!role || typeof role !== "object") return role;
        const ctc = role.ctc;
        if (ctc instanceof Map) {
          return { ...role, ctc: Object.fromEntries(ctc) };
        }
        return { ...role };
      });
    }

    // Ensure OA tab always has arrays (detail view expects these)
    if (!Array.isArray(companyObj.onlineQuestions)) {
      companyObj.onlineQuestions = [];
    }
    if (!Array.isArray(companyObj.onlineQuestions_solution)) {
      companyObj.onlineQuestions_solution = [];
    }

    // Legacy support: if onlineQuestions_solution missing, fallback to old field names
    const legacySolutionsArrays = [
      companyObj.onlineQuestions_solution,
      companyObj.onlineQuestion_solution,
      companyObj.onlineQuestion_solutions,
    ].filter(Array.isArray);

    if (
      (!companyObj.onlineQuestions_solution || companyObj.onlineQuestions_solution.length === 0) &&
      legacySolutionsArrays.length > 0
    ) {
      // Use the first available legacy array
      companyObj.onlineQuestions_solution = legacySolutionsArrays.find(Array.isArray);
    }
    delete companyObj.onlineQuestion_solution;
    delete companyObj.onlineQuestion_solutions;

    const companyForCache = attachPlacementCategoryToCompany(
      {
        ...companyObj,
        placementVisitYear,
        placementYearsAvailable,
        ...(visitForViews?._id
          ? { placementCompanyVisitId: String(visitForViews._id) }
          : {}),
      },
      {
        clusterKey:
          placementClusterResolved ??
          clusterKeyFromPlacementVisitClusterField(companyObj?.cluster),
        placementYear: placementVisitYear,
      }
    );

    if (key) {
      try {
        const forCache = { ...companyForCache };
        delete forCache.placementYearsAvailable;
        delete forCache.placementVisitYear;
        await redis.set(key, JSON.stringify(forCache), {
          EX: COMPANY_DETAIL_REDIS_TTL_SECONDS,
        });
      } catch {
        // Ignore Redis write failures; response already built from MongoDB
      }
    }

    const categorized = attachPlacementCategoryToCompany(companyForCache, {
      clusterKey:
        placementClusterResolved ??
        clusterKeyFromPlacementVisitClusterField(companyForCache?.cluster),
      placementYear: placementVisitYear,
      collegeId,
    });
    const scoped = applyCollegeScopeToCompanyPayload(categorized, collegeId);
    const withExperienceDates = await attachExperienceEntryDatesFromDb(
      scoped,
      companyOid
    );
    return res.json(
      await companyDetailForViewer(
        {
          ...withExperienceDates,
          category: categorized.category,
          totalCtcRupees: categorized.totalCtcRupees,
        },
        req
      )
    );
  } catch (err) {
    if (err.name === "CastError") {
      return res.status(404).json({ error: "Company not found" });
    }
    res.status(500).json({ error: "Internal Server Error" });
  }
});








// Student: request more company details (once per user per company; notifies admins)
companyRouter.post("/:id/detail-request", authJWT, async (req, res) => {
  try {
    if (!req.user?.email) {
      return res.status(401).json({ error: "You must be logged in to request details" });
    }
    if (req.user?.isAdminSession === true) {
      return res.status(403).json({ error: "Admins cannot submit detail requests" });
    }

    const placementYearRaw = req.body?.placementYear ?? req.query?.year;
    const placementYear =
      placementYearRaw != null && placementYearRaw !== ""
        ? normalizeCompanyDetailYear(placementYearRaw)
        : undefined;

    const result = await submitCompanyDetailRequest(req.params.id, req.user, {
      placementYear,
    });

    if (result.reason === "not_found") {
      return res.status(404).json({ error: "Company not found" });
    }
    if (result.reason === "already_requested") {
      return res.status(400).json({
        error: "You have already requested more details for this company",
        hasRequested: true,
      });
    }
    if (!result.ok) {
      return res.status(400).json({ error: "Could not submit request", hasRequested: false });
    }

    return res.json({
      message: "Request sent. Admins have been notified.",
      hasRequested: true,
    });
  } catch (error) {
    console.error("❌ Error submitting company detail request:", error);
    return res.status(500).json({ error: "Error submitting request" });
  }
});

companyRouter.get("/:id/detail-request/status", authJWT, async (req, res) => {
  try {
    if (!req.user?.email) {
      return res.json({ hasRequested: false });
    }

    const status = await getCompanyDetailRequestStatus(req.params.id, req.user.email);
    return res.json(status);
  } catch (error) {
    console.error("❌ Error fetching detail request status:", error);
    return res.status(500).json({ error: "Error fetching request status" });
  }
});

function sendConnectRequestError(res, error, fallback) {
  const status = Number(error?.status) || 500;
  if (status >= 500) {
    console.error(fallback, error);
  }
  if (status === 402 && error?.paywall) {
    return res.status(402).json(error.paywall);
  }
  return res.status(status).json({
    error: error?.message || fallback,
    ...(error?.code ? { code: error.code } : {}),
    ...(error?.statusPayload || {}),
  });
}

/** /general students: monthly connect request for this company. */
companyRouter.get("/:id/connect-request/status", authJWT, async (req, res) => {
  try {
    const status = await getCompanyConnectRequestStatus({
      user: req.user,
      companyId: req.params.id,
    });
    return res.json(status);
  } catch (error) {
    return sendConnectRequestError(res, error, "Could not load connect request status");
  }
});

companyRouter.post("/:id/connect-request", authJWT, async (req, res) => {
  try {
    const result = await submitCompanyConnectRequest({
      user: req.user,
      companyId: req.params.id,
      consentAccepted: req.body?.consentAccepted === true,
    });
    return res.status(201).json(result);
  } catch (error) {
    return sendConnectRequestError(res, error, "Could not send connect request");
  }
});

companyRouter.post("/:id/interview-experiences/like", authJWT, async (req, res) => {
  try {
    if (!req.user?.email) {
      return res.status(401).json({ error: "You must be logged in to like an interview experience" });
    }
    const result = await toggleInterviewExperienceLike(
      req.params.id,
      req.body?.experienceKey,
      req.user.email
    );
    recordDauActivitySafe(req.user, { action: "helpful" });
    return res.json(result);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error("❌ Error liking interview experience:", error);
    }
    return res.status(status).json({ error: error?.message || "Error updating like" });
  }
});

/** /general students mark an interview question done. Writes only personal progress. */
companyRouter.put("/:id/interview-progress", authJWT, async (req, res) => {
  try {
    const progress = await setInterviewQuestionDone({
      user: req.user,
      companyId: req.params.id,
      questionId: req.body?.questionId,
      done: req.body?.done !== false,
    });
    return res.json(progress);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error("❌ Error saving interview progress:", error);
    }
    if (status === 402 && error?.paywall) {
      return res.status(402).json(error.paywall);
    }
    return res.status(status).json({
      error: error?.message || "Could not save progress",
      ...(error?.code ? { code: error.code } : {}),
    });
  }
});

/** /general students flag an OA or interview question that looks wrong or confusing. */
companyRouter.post("/:id/question-reports", authJWT, async (req, res) => {
  try {
    const result = await createQuestionReport({
      companyId: req.params.id,
      field: req.body?.field,
      questionId: req.body?.questionId,
      reason: req.body?.reason,
      user: req.user,
    });
    const isOther = req.body?.reason === "other";
    return res.status(result.alreadyReported ? 200 : 201).json({
      alreadyReported: result.alreadyReported === true,
      reportId: result.reportId || null,
      status: result.status || "open",
      message: result.alreadyReported
        ? "You already reported this question. We will review it soon."
        : isOther
          ? "Thanks for letting us know. Our team will get in touch with you."
          : "Thanks for letting us know. The team will review this question.",
    });
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error("❌ Error saving question report:", error);
    }
    return res.status(status).json({
      error: error?.message || "Could not send report",
      ...(error?.code ? { code: error.code } : {}),
      ...(error?.details ? { quota: error.details } : {}),
    });
  }
});

// Increment helpful count for a company (one vote per user)
companyRouter.post("/:id/helpful", authJWT, async (req, res) => {
  try {
    if (!req.user || !req.user.email) {
      return res.status(401).json({ error: "You must be logged in to upvote" });
    }

    const userEmail = req.user.email;
    const { id: companyIdParam } = req.params;
    const companiesCol = mongoose.connection.db?.collection("companies");

    // Upvote: `addHelpfulVote` updates `companies` (static); response reads fresh row below.

    const { updateResult, alreadyVoted } = await addHelpfulVote(companyIdParam, userEmail);

    let companyRow;
    try {
      companyRow = await companiesCol?.findOne({
        _id: new mongoose.Types.ObjectId(companyIdParam),
      });
    } catch {
      return res.status(404).json({ error: "Company not found" });
    }
    if (!companyRow) {
      return res.status(404).json({ error: "Company not found" });
    }

    const helpfulCount = companyRow.helpfulCount ?? 0;

    if (updateResult.modifiedCount > 0) {
      recordDauActivitySafe(req.user, { action: "helpful" });
      return res.json({ helpfulCount, hasUpvoted: true });
    }
    if (alreadyVoted) {
      return res.status(400).json({
        error: "You have already upvoted this company",
        helpfulCount,
        hasUpvoted: true,
      });
    }
    return res.json({ helpfulCount, hasUpvoted: false });
  } catch (error) {
    console.error("❌ Error updating helpful count:", error);
    res.status(500).json({ error: "Error updating helpful count" });
  }
});

// Check if current user has upvoted a company
companyRouter.get("/:id/helpful/status", authJWT, async (req, res) => {
  try {
    if (!req.user || !req.user.email) {
      return res.json({ hasUpvoted: false });
    }

    const loaded = await getCompanyMergedForAdminById(req.params.id);
    if (!loaded?.staticRow || !loaded.merged) {
      return res.status(404).json({ error: "Company not found" });
    }

    const { merged } = loaded;
    const helpfulUsers = merged.helpfulUsers;
    const hasUpvoted =
      Array.isArray(helpfulUsers) && helpfulUsers.includes(req.user.email);

    res.json({
      hasUpvoted: hasUpvoted || false,
      helpfulCount: merged.helpfulCount || 0,
    });
  } catch (error) {
    console.error("❌ Error checking helpful status:", error);
    res.status(500).json({ error: "Error checking helpful status" });
  }
});

companyRouter.post("/", validateRequest(submissionInputSchema), async (req, res) => {
  try {
    const { companyId, type, content } = req.body;

    if (!companyId || !type || !content) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    const newSubmission = new Submission({ companyId, type, content });
    await newSubmission.save();

    res.status(201).json({ message: "Submission received and pending approval." });
  } catch (error) {
    res.status(500).json({ error: "Error saving submission" });
  }
});


export default companyRouter;
