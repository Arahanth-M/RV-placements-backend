import PrepPathPlan from "../../models/PrepPathPlan.js";
import {
  extractResumeText,
  extractJdText,
  buildResumeDigest,
  buildJdDigest,
} from "./resumeTextExtract.js";
import { digestToFields, fieldsToDigest } from "./resumeDigestFields.js";
import {
  loadCompanyPrepContext,
  formatCompanyContextForPrompt,
  isPlatformPrepScope,
  normalizePrepPathTrack,
  PREP_PATH_TRACKS,
} from "./companyContext.js";
import { fetchPrepWebSnippets } from "./webEnrichment.js";
import { generatePrepPathRoadmapWithLLM } from "./generateRoadmap.js";
import { attachCampusEvidenceToRoadmap } from "./campusEvidence.js";
import { suggestGeneralMockInterview } from "./suggestGeneralMock.js";
import {
  applyStudyScheduleToDays,
  normalizeStudyScheduleChoice,
} from "./studySchedule.js";
import { getCompanyPrepPathPeerDemand } from "./peerDemand.js";
import {
  consumePrepPathQuota,
  getPrepPathQuota,
  refundPrepPathQuota,
} from "./quota.js";
import {
  createUserPrepResumeDigest,
  getUserPrepResumeDigest,
  getUserPrepResumeDigestById,
} from "./userResumeDigestService.js";
import { isPlatformFresherRole } from "../../config/interviewCatalog.js";

export const PREP_PATH_HISTORY_LIMIT = 10;
export const PREP_PATH_RESUME_DIGEST_MAX = 4000;

/**
 * Parse a resume upload into a structured digest (no LLM).
 * Used during PrepPath generate; digest is shown in View Profile after persist.
 */
export async function parseResumeForPrepPath({
  resumeBuffer,
  resumeMime,
  resumeOriginalName,
}) {
  const resumeText = await extractResumeText({
    buffer: resumeBuffer,
    mime: resumeMime,
    originalName: resumeOriginalName,
  });
  // Prefer structuring from the fuller extract, then compact into digest.
  const fields = digestToFields(resumeText);
  let digest = fieldsToDigest(fields, PREP_PATH_RESUME_DIGEST_MAX);
  if (!digest) {
    digest = buildResumeDigest(resumeText, 1500).slice(0, PREP_PATH_RESUME_DIGEST_MAX);
  }
  if (!digest) {
    const err = new Error("Could not build a resume digest from that file.");
    err.code = "RESUME_EMPTY";
    throw err;
  }

  digest = fieldsToDigest(digestToFields(digest), PREP_PATH_RESUME_DIGEST_MAX) || digest;
  return {
    digest,
    fields: digestToFields(digest),
    resumeMeta: {
      fileName: String(resumeOriginalName || "").slice(0, 200),
      mime: String(resumeMime || "").slice(0, 120),
      textChars: resumeText.length,
    },
  };
}

/**
 * List recent plans for a user (newest first). Never deletes older docs.
 */
export async function listRecentPrepPathPlans(userId, limit = PREP_PATH_HISTORY_LIMIT) {
  const uid = String(userId || "").trim();
  if (!uid) return [];
  const n = Math.min(20, Math.max(1, Number(limit) || PREP_PATH_HISTORY_LIMIT));
  return PrepPathPlan.find({ userId: uid })
    .sort({ createdAt: -1 })
    .limit(n)
    .select(
      "companyId companyName role track days hoursPerDay contextFlags peerDemand roadmap.summary roadmap.totalHours roadmap.dataQualityNote sources createdAt updatedAt"
    )
    .lean();
}

export async function getPrepPathPlanForUser(userId, planId) {
  const uid = String(userId || "").trim();
  const id = String(planId || "").trim();
  if (!uid || !id) return null;
  return PrepPathPlan.findOne({ _id: id, userId: uid }).lean();
}

/**
 * DPDP: permanently delete one PrepPath plan owned by the user.
 * No-op for other users' plans (ownership enforced in the filter).
 * Does not modify any other documents.
 *
 * @returns {Promise<{ deleted: boolean, deletedCount: number, planId: string|null }>}
 */
export async function deletePrepPathPlanForUser(userId, planId) {
  const uid = String(userId || "").trim();
  const id = String(planId || "").trim();
  if (!uid || !id) {
    return { deleted: false, deletedCount: 0, planId: null };
  }
  const result = await PrepPathPlan.deleteOne({ _id: id, userId: uid });
  const deletedCount = Number(result?.deletedCount) || 0;
  return {
    deleted: deletedCount > 0,
    deletedCount,
    planId: id,
  };
}

/**
 * Generate + persist a PrepPath plan.
 * Writes to prep_path_plans (+ prep_path_usage when campus quota applies) and
 * upserts user_prep_resume_digests when a new resume is parsed.
 * Raw resume/JD files are not stored. JD must be uploaded each time (not reused).
 * Resume sources (first match wins):
 * 1. `providedResumeDigest` — optional prebuilt digest (API/compat)
 * 2. `reuseResumeDigest` — load a stored digest (`resumeDigestId` or latest)
 * 3. fresh resume upload parse (heuristic; no LLM layout pass)
 */
export async function generateAndSavePrepPathPlan({
  userId,
  companyId,
  role,
  track,
  days,
  hoursPerDay,
  resumeBuffer,
  resumeMime,
  resumeOriginalName,
  reuseResumeDigest = false,
  resumeDigestId = "",
  providedResumeDigest = "",
  providedResumeMeta = null,
  jdBuffer,
  jdMime,
  jdOriginalName,
  collegeId,
  scope,
  skipDailyQuota = false,
}) {
  const uid = String(userId || "").trim();
  if (!uid) {
    const err = new Error("Unauthorized");
    err.code = "UNAUTHORIZED";
    throw err;
  }

  const platformScope = isPlatformPrepScope(scope);

  const roleClean = String(role || "").trim().slice(0, 120);
  if (roleClean.length < 2) {
    const err = new Error(
      platformScope
        ? "Select a fresher role from the list."
        : "Enter a target role (e.g. SDE Intern, Backend Engineer)."
    );
    err.code = "INVALID_ROLE";
    throw err;
  }
  if (platformScope && !isPlatformFresherRole(roleClean)) {
    const err = new Error("Select a fresher role from the list.");
    err.code = "INVALID_ROLE";
    throw err;
  }

  const trackNorm = normalizePrepPathTrack(track);
  if (!trackNorm) {
    const err = new Error("Choose Full-time or Summer internship.");
    err.code = "INVALID_TRACK";
    throw err;
  }

  const dayCount = Math.round(Number(days));
  if (!Number.isFinite(dayCount) || dayCount < 1 || dayCount > 5) {
    const err = new Error("Days must be between 1 and 5.");
    err.code = "INVALID_DAYS";
    throw err;
  }

  const hpd = Number(hoursPerDay);
  if (!Number.isFinite(hpd) || hpd < 0.5 || hpd > 16) {
    const err = new Error("Hours per day must be between 0.5 and 16.");
    err.code = "INVALID_HOURS";
    throw err;
  }

  let resumeDigest = "";
  let resumeMeta = {
    fileName: "",
    mime: "",
    textChars: 0,
  };
  let shouldPersistDigest = false;
  let reusedStoredDigest = false;

  const provided = String(providedResumeDigest || "").trim().slice(0, PREP_PATH_RESUME_DIGEST_MAX);
  if (provided) {
    resumeDigest = provided;
    resumeMeta = {
      fileName: String(providedResumeMeta?.fileName || resumeOriginalName || "Resume").slice(
        0,
        200
      ),
      mime: String(providedResumeMeta?.mime || resumeMime || "").slice(0, 120),
      textChars: Math.max(
        0,
        Number(providedResumeMeta?.textChars) || provided.length
      ),
    };
    shouldPersistDigest = true;
  } else if (reuseResumeDigest) {
    const wantedId = String(resumeDigestId || "").trim();
    const stored = wantedId
      ? await getUserPrepResumeDigestById(uid, wantedId)
      : await getUserPrepResumeDigest(uid, { hydrateFromPlans: true });
    const digest = String(stored?.digest || "").trim();
    if (!digest) {
      const err = new Error(
        wantedId
          ? "That saved resume was not found. Pick another or upload a new one."
          : "No saved resume digest found. Upload a resume to continue."
      );
      err.code = "RESUME_DIGEST_MISSING";
      throw err;
    }
    resumeDigest = digest.slice(0, PREP_PATH_RESUME_DIGEST_MAX);
    resumeMeta = {
      fileName: String(stored?.resumeMeta?.fileName || "Saved resume").slice(0, 200),
      mime: String(stored?.resumeMeta?.mime || "").slice(0, 120),
      textChars: Math.max(0, Number(stored?.resumeMeta?.textChars) || digest.length),
    };
    reusedStoredDigest = true;
  } else {
    const parsed = await parseResumeForPrepPath({
      resumeBuffer,
      resumeMime,
      resumeOriginalName,
    });
    resumeDigest = parsed.digest;
    resumeMeta = parsed.resumeMeta;
    shouldPersistDigest = true;
  }

  if (!jdBuffer || !Buffer.isBuffer(jdBuffer) || jdBuffer.length === 0) {
    const err = new Error("Attach a job description (PDF or DOCX).");
    err.code = "JD_REQUIRED";
    throw err;
  }
  const jdText = await extractJdText({
    buffer: jdBuffer,
    mime: jdMime,
    originalName: jdOriginalName,
  });
  const jdDigest = buildJdDigest(jdText, 2000);
  if (!jdDigest) {
    const err = new Error("Could not read text from the job description. Try another PDF or DOCX.");
    err.code = "JD_EMPTY";
    throw err;
  }
  const companyCtx = await loadCompanyPrepContext(companyId, {
    track: trackNorm,
    scope: platformScope ? "platform" : undefined,
    collegeId: platformScope ? undefined : collegeId,
  });

  const quota = skipDailyQuota
    ? await getPrepPathQuota(uid)
    : await consumePrepPathQuota(uid);

  try {
    let web = { snippets: [], sources: [], webAugmented: false };
    if (companyCtx.needsWebEnrichment) {
      web = await fetchPrepWebSnippets({
        companyName: companyCtx.companyName,
        role: roleClean,
        track: trackNorm,
      });
    }

    let roadmap = await generatePrepPathRoadmapWithLLM({
      role: roleClean,
      track: trackNorm,
      days: dayCount,
      hoursPerDay: hpd,
      resumeDigest,
      jdDigest,
      companyPromptBlock: formatCompanyContextForPrompt(companyCtx, {
        targetRole: roleClean,
      }),
      webSnippets: web.snippets,
      limitedData: companyCtx.limitedData,
      contextFlags: companyCtx.flags || {},
    });

    roadmap = attachCampusEvidenceToRoadmap(roadmap, companyCtx.evidenceBank || [], {
      contentSource: companyCtx.contentSource,
    });

    if (companyCtx.limitedData && !roadmap.dataQualityNote) {
      roadmap.dataQualityNote =
        (companyCtx.contentSource === "platform"
          ? "Company prep data on /general was limited. Plan uses careful general guidance"
          : "Campus data for this company was limited. Plan uses careful general guidance") +
        (web.webAugmented ? " plus allowlisted web snippets." : ".");
    }

    const sources = [...(companyCtx.sources || []), ...(web.sources || [])];

    const mockSuggestion = platformScope
      ? suggestGeneralMockInterview({
          role: roleClean,
          track: trackNorm,
          days: dayCount,
          flags: companyCtx.flags || {},
          limitedData: Boolean(companyCtx.limitedData),
          skillGaps: roadmap.skillGaps,
          topicTitles: (roadmap.topicSections || []).map((t) => t.title).filter(Boolean),
        })
      : undefined;

    const plan = await PrepPathPlan.create({
      userId: uid,
      companyId: companyCtx.companyId,
      companyName: companyCtx.companyName,
      role: roleClean,
      track: trackNorm || PREP_PATH_TRACKS.FULL_TIME,
      days: dayCount,
      hoursPerDay: hpd,
      resumeMeta,
      resumeDigest,
      contextFlags: {
        ...companyCtx.flags,
        webAugmented: Boolean(web.webAugmented),
        limitedData: Boolean(companyCtx.limitedData),
        jdProvided: true,
        reusedResumeDigest: reusedStoredDigest && !provided,
      },
      roadmap,
      sources,
      ...(mockSuggestion ? { mockSuggestion } : {}),
    });

    if (shouldPersistDigest) {
      await createUserPrepResumeDigest({
        userId: uid,
        digest: resumeDigest,
        resumeMeta,
        source: "prep_path",
      }).catch((err) => {
        console.warn("[prepPath] resume digest save failed", err?.message || err);
      });
    }

    const peerDemand = await getCompanyPrepPathPeerDemand(companyCtx.companyId, {
      windowDays: 7,
    });
    await PrepPathPlan.updateOne({ _id: plan._id }, { $set: { peerDemand } }).catch(
      () => {}
    );

    const out = plan.toObject();
    out.peerDemand = peerDemand;
    return { plan: out, quota, peerDemand };
  } catch (err) {
    if (!skipDailyQuota) {
      await refundPrepPathQuota(uid).catch(() => {});
    }
    throw err;
  }
}

/**
 * Cut an existing plan's day tasks into the student's stretch/batch slots.
 * Does not consume quota or call the LLM.
 */
export async function applyPrepPathStudySchedule({
  userId,
  planId,
  style,
  slotMinutes,
  slotsPerDay,
}) {
  const uid = String(userId || "").trim();
  const id = String(planId || "").trim();
  if (!uid || !id) return null;

  const plan = await PrepPathPlan.findOne({ _id: id, userId: uid }).lean().catch(() => null);
  if (!plan) return null;

  const choice = normalizeStudyScheduleChoice({
    hoursPerDay: plan.hoursPerDay,
    style,
    slotMinutes,
    slotsPerDay,
  });
  const days = applyStudyScheduleToDays(
    plan.roadmap?.days,
    choice,
    plan.hoursPerDay
  );

  await PrepPathPlan.updateOne(
    { _id: plan._id, userId: uid },
    {
      $set: {
        studySchedule: {
          style: choice.style,
          slotMinutes: choice.slotMinutes,
          slotsPerDay: choice.slotsPerDay,
          label: choice.label,
        },
        "roadmap.days": days,
      },
    }
  );

  return getPrepPathPlanForUser(uid, id);
}

export { getPrepPathQuota, getCompanyPrepPathPeerDemand };
