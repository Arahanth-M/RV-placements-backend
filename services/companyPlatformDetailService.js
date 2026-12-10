import mongoose from "mongoose";
import CompanyStatic from "../models/CompanyStatic.js";
import CompanyPlatformContent from "../models/CompanyPlatformContent.js";
import { getCompanyFocusTags } from "../utils/companyFocusTags.js";
import { preserveStoredSourceForDisplay } from "../utils/prepareSourceCodeForDisplay.js";
import { mapResearchSourcesForClient } from "../utils/researchSources.js";
import { mapResearchLinksSummariesForClient } from "../utils/researchLinksSummaries.js";
import {
  platformPrepCoverageByRoleFromDoc,
  platformPrepCoverageFromDoc,
} from "../utils/platformPrepCoverage.js";
import { uniquePrepRoles } from "../utils/prepRole.js";
import { normalizeEnhanceCompletionDoc } from "./platformEnhanceCompletionService.js";

function approvedItems(arr) {
  return (Array.isArray(arr) ? arr : []).filter(
    (item) => !item?.status || item.status === "approved"
  );
}

function text(value) {
  return String(value || "").trim();
}

function mapQuestionArrays(items) {
  const questions = [];
  const solutionsLegacy = [];
  const solutionsByLang = [];
  const intuitions = [];
  const explanations = [];
  const prepRoleKeys = [];
  const kinds = [];
  const ids = [];

  for (const item of approvedItems(items)) {
    const question = text(item?.question);
    if (!question) continue;
    const sols = item?.solutions && typeof item.solutions === "object" ? item.solutions : {};
    // Keep indentation/spacing exactly as stored in Mongo (no reflow/re-indent).
    const cpp = preserveStoredSourceForDisplay(sols.cpp);
    const java = preserveStoredSourceForDisplay(sols.java);
    const python = preserveStoredSourceForDisplay(sols.python);
    const answer = preserveStoredSourceForDisplay(item?.answer);
    questions.push(question);
    solutionsLegacy.push(cpp || java || python || answer);
    solutionsByLang.push({ cpp, java, python });
    intuitions.push(preserveStoredSourceForDisplay(item?.intuition));
    explanations.push(answer);
    prepRoleKeys.push(text(item?.prepRoleKey));
    kinds.push(text(item?.kind) || "non_coding");
    ids.push(item?._id ? String(item._id) : "");
  }

  return {
    questions,
    solutionsLegacy,
    solutionsByLang,
    intuitions,
    explanations,
    prepRoleKeys,
    kinds,
    ids,
  };
}

function mapMcqQuestionsForClient(items) {
  return approvedItems(items)
    .map((item) => {
      const question = text(item?.question);
      if (!question) return null;
      const meta =
        item?.mcqMetadata && typeof item.mcqMetadata === "object" ? item.mcqMetadata : null;
      const options = meta && Array.isArray(meta.options) ? meta.options : [];
      const byId = Object.fromEntries(
        options.map((opt) => [String(opt?.id || "").toUpperCase(), text(opt?.text)])
      );
      return {
        question,
        prepRoleKey: text(item?.prepRoleKey),
        mcqMetadata: meta,
        optionA: text(item?.optionA) || byId.A || "",
        optionB: text(item?.optionB) || byId.B || "",
        optionC: text(item?.optionC) || byId.C || "",
        optionD: text(item?.optionD) || byId.D || "",
        answer: text(meta?.correctOptionId || item?.answer),
        explanation: text(meta?.explanation || item?.intuition),
      };
    })
    .filter(Boolean);
}

function mapExperiences(items) {
  return approvedItems(items)
    .map((item) => {
      const content = text(item?.content);
      if (!content) return null;
      return {
        id: item?._id ? String(item._id) : "",
        content,
        prepRoleKey: text(item?.prepRoleKey),
        isAnonymous: item?.isAnonymous === true,
        submittedBy: item?.submittedBy,
        approvedAt: item?.approvedAt,
        createdAt: item?.createdAt,
        polishedContent: item?.polishedContent || null,
      };
    })
    .filter(Boolean);
}

function mapCodingQuestions(items) {
  const out = [];
  for (const item of approvedItems(items)) {
    const raw = item?.question;
    const base =
      raw && typeof raw === "object" && !Array.isArray(raw)
        ? { ...raw }
        : raw
          ? { Title: text(raw) }
          : null;
    if (!base) continue;
    const intuition = text(item?.intuition || base.intuition);
    if (intuition) base.intuition = intuition;
    const sols = item?.solutions && typeof item.solutions === "object" ? item.solutions : {};
    // Same as OA/interview: keep stored indentation (do not reflow via prepareSourceCodeForDisplay).
    const cpp = preserveStoredSourceForDisplay(sols.cpp);
    const java = preserveStoredSourceForDisplay(sols.java);
    const python = preserveStoredSourceForDisplay(sols.python);
    if (cpp) base.solution_cpp = cpp;
    if (java) base.solution_java = java;
    if (python) base.solution_python = python;
    out.push(base);
  }
  return out;
}

/**
 * Company detail for `/general`: static identity + merged platform prep.
 * Does not read or write company visits.
 * @param {string} companyId
 * @returns {Promise<object|null>}
 */
export async function getCompanyPlatformDetailById(companyId) {
  let oid;
  try {
    oid = new mongoose.Types.ObjectId(String(companyId));
  } catch {
    return null;
  }

  const [staticRow, platform] = await Promise.all([
    CompanyStatic.findById(oid).lean(),
    CompanyPlatformContent.findOne({ companyId: oid }).lean(),
  ]);

  if (!staticRow) return null;

  const oa = mapQuestionArrays(platform?.onlineQuestions);
  const mcqQuestions = mapMcqQuestionsForClient(platform?.mcqQuestions);
  const iq = mapQuestionArrays(platform?.interviewQuestions);
  const mustDo = approvedItems(platform?.mustDoTopics)
    .map((item) => text(item?.topic))
    .filter(Boolean);
  const mustDoMerged = [...new Set([...mustDo, ...(Array.isArray(staticRow.must_do_topics) ? staticRow.must_do_topics.map(text).filter(Boolean) : [])])];

  const interviewProcess = mapExperiences(platform?.interviewExperiences);
  const internshipExperience = mapExperiences(platform?.internshipExperiences);
  const prev_coding_ques = mapCodingQuestions(platform?.codingQuestions);

  const payload = {
    _id: staticRow._id,
    name: staticRow.name,
    logo: staticRow.logo,
    about: staticRow.about,
    "About The Company": staticRow.about,
    business_model: staticRow.business_model,
    helpfulCount: staticRow.helpfulCount || 0,
    verified: staticRow.verified === true,
    verifiedAt: staticRow.verifiedAt || null,
    verifiedNotes: String(staticRow.verifiedNotes || "").trim(),
    contentSource: "platform",
    onlineQuestions: oa.questions,
    onlineQuestions_solution: oa.solutionsLegacy,
    onlineQuestions_solutions: oa.solutionsByLang,
    onlineQuestions_intuition: oa.intuitions,
    onlineQuestions_explanation: oa.explanations,
    interviewQuestions: iq.questions,
    interviewQuestions_solution: iq.solutionsLegacy,
    interviewQuestions_solutions: iq.solutionsByLang,
    interviewQuestions_intuition: iq.intuitions,
    interviewQuestions_explanation: iq.explanations,
    interviewQuestions_prepRoleKey: iq.prepRoleKeys,
    onlineQuestions_prepRoleKey: [
      ...oa.prepRoleKeys,
      ...mcqQuestions.map((item) => item.prepRoleKey),
    ],
    onlineQuestions_kind: oa.kinds,
    onlineQuestions_id: oa.ids,
    interviewQuestions_kind: iq.kinds,
    interviewQuestions_id: iq.ids,
    prepRoles: uniquePrepRoles(platform?.prepRoles),
    researchLinksSummaries: mapResearchLinksSummariesForClient(platform),
    interviewProcess,
    internshipExperience,
    must_do_topics: mustDoMerged,
    Must_Do_Topics: mustDoMerged,
    prev_coding_ques,
    mcqQuestions,
    researchSources: mapResearchSourcesForClient(platform),
    platformPrepCoverage: platformPrepCoverageFromDoc(platform),
    platformPrepCoverageByRole: platformPrepCoverageByRoleFromDoc(platform),
    platformEnhanceCompletion: normalizeEnhanceCompletionDoc(platform?.enhanceCompletion),
    platformContentUpdatedAt: platform?.updatedAt || platform?.createdAt || null,
    placementYearsAvailable: [],
    roles: [],
    date_of_visit: "",
    type: "",
    eligibility: "",
  };

  payload.focusTags = getCompanyFocusTags(payload);
  return payload;
}

const PAID_PLATFORM_DETAIL_KEYS = [
  "onlineQuestions",
  "onlineQuestions_solution",
  "onlineQuestions_solutions",
  "onlineQuestions_intuition",
  "onlineQuestions_explanation",
  "onlineQuestions_prepRoleKey",
  "onlineQuestions_kind",
  "onlineQuestions_id",
  "interviewQuestions",
  "interviewQuestions_solution",
  "interviewQuestions_solutions",
  "interviewQuestions_intuition",
  "interviewQuestions_explanation",
  "interviewQuestions_prepRoleKey",
  "interviewQuestions_kind",
  "interviewQuestions_id",

  "interviewProcess",
  "internshipExperience",
  "prev_coding_ques",
  "mcqQuestions",
];

/** About, quick links, and must-do stay on the payload. Other prep tabs are emptied. */
export function stripPaidPlatformDetailTabs(payload) {
  if (!payload || typeof payload !== "object") return payload;
  const next = { ...payload };
  for (const key of PAID_PLATFORM_DETAIL_KEYS) {
    next[key] = [];
  }
  return next;
}

export function isPlatformCompanyScope(query) {
  return String(query?.scope || "").trim().toLowerCase() === "platform";
}
