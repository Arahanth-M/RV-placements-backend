import mongoose from "mongoose";
import CompanyPlatformContent from "../models/CompanyPlatformContent.js";
import CompanyInterviewProgress from "../models/CompanyInterviewProgress.js";
import { evaluateCompanyCardAccess, paywallPayload } from "./billing/accessService.js";

function httpError(status, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  Object.assign(err, extra);
  return err;
}

function asObjectId(value, label) {
  try {
    return new mongoose.Types.ObjectId(String(value || ""));
  } catch {
    throw httpError(400, `Invalid ${label}`);
  }
}

export function progressUserIdFromUser(user) {
  return String(user?.userId || user?._id || "").trim();
}

function isApprovedQuestion(item) {
  return (!item?.status || item.status === "approved") && String(item?.question || "").trim() !== "";
}

function uniqueIds(values) {
  const seen = new Set();
  const out = [];
  for (const value of Array.isArray(values) ? values : []) {
    const id = String(value || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** Read-only: approved interview question ids from platform content. */
export async function listApprovedInterviewQuestionIds(companyId) {
  const companyOid = asObjectId(companyId, "company");
  const doc = await CompanyPlatformContent.findOne({ companyId: companyOid })
    .select("interviewQuestions._id interviewQuestions.status interviewQuestions.question")
    .lean();
  const ids = [];
  for (const item of Array.isArray(doc?.interviewQuestions) ? doc.interviewQuestions : []) {
    if (!isApprovedQuestion(item) || !item?._id) continue;
    ids.push(String(item._id));
  }
  return ids;
}

export function summarizeInterviewProgress(questionIds, doneQuestionIds) {
  const currentIds = uniqueIds(questionIds);
  const current = new Set(currentIds);
  const done = uniqueIds(doneQuestionIds).filter((id) => current.has(id));
  return {
    doneQuestionIds: done,
    doneCount: done.length,
    totalCount: currentIds.length,
  };
}

export async function getInterviewProgressForUser(userId, companyId, questionIds) {
  const uid = String(userId || "").trim();
  const ids = Array.isArray(questionIds)
    ? uniqueIds(questionIds)
    : await listApprovedInterviewQuestionIds(companyId);
  if (!uid) return summarizeInterviewProgress(ids, []);

  const companyOid = asObjectId(companyId, "company");
  const row = await CompanyInterviewProgress.findOne({ userId: uid, companyId: companyOid })
    .select("doneQuestionIds")
    .lean();
  return summarizeInterviewProgress(ids, row?.doneQuestionIds);
}

/**
 * Attach personal interview progress onto a /general company detail payload.
 * Read-only against existing company content. Does not write.
 */
export async function attachMyInterviewProgress(payload, user) {
  if (!payload || typeof payload !== "object") return payload;
  const questionIds = Array.isArray(payload.interviewQuestions_id)
    ? payload.interviewQuestions_id
    : [];
  if (!questionIds.length) {
    return {
      ...payload,
      myInterviewProgress: summarizeInterviewProgress([], []),
    };
  }
  const progress = await getInterviewProgressForUser(
    progressUserIdFromUser(user),
    payload._id,
    questionIds
  );
  return { ...payload, myInterviewProgress: progress };
}

async function assertCanTrackCompany({ user, companyId }) {
  const access = await evaluateCompanyCardAccess({
    userId: progressUserIdFromUser(user),
    companyId,
    user,
  });
  if (access.allowed) return access;
  throw httpError(402, access.error?.message || "This feature requires a paid plan.", {
    code: access.error?.code,
    paywall: paywallPayload(access.error),
  });
}

/**
 * Mark or unmark one interview question. Writes only `company_interview_questions_progress`.
 */
export async function setInterviewQuestionDone({ user, companyId, questionId, done }) {
  const userId = progressUserIdFromUser(user);
  if (!userId) throw httpError(401, "You must be logged in to track progress");

  const companyOid = asObjectId(companyId, "company");
  const questionKey = String(questionId || "").trim();
  if (!questionKey) throw httpError(400, "Question id is required");
  asObjectId(questionKey, "question");

  await assertCanTrackCompany({ user, companyId: String(companyOid) });

  const approvedIds = await listApprovedInterviewQuestionIds(companyOid);
  if (!approvedIds.includes(questionKey)) {
    throw httpError(404, "This interview question is not available");
  }

  const markDone = done !== false;
  if (markDone) {
    const row = await CompanyInterviewProgress.findOneAndUpdate(
      { userId, companyId: companyOid },
      {
        $addToSet: { doneQuestionIds: questionKey },
        $setOnInsert: { userId, companyId: companyOid },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    return summarizeInterviewProgress(approvedIds, row?.doneQuestionIds);
  }

  const row = await CompanyInterviewProgress.findOneAndUpdate(
    { userId, companyId: companyOid },
    { $pull: { doneQuestionIds: questionKey } },
    { new: true }
  ).lean();
  return summarizeInterviewProgress(approvedIds, row?.doneQuestionIds);
}
