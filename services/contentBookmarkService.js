import mongoose from "mongoose";
import CompanyPlatformContent from "../models/CompanyPlatformContent.js";
import CompanyStatic from "../models/CompanyStatic.js";
import ContentBookmark, { CONTENT_BOOKMARK_KINDS } from "../models/ContentBookmark.js";
import { preserveStoredSourceForDisplay } from "../utils/prepareSourceCodeForDisplay.js";
import { evaluateCompanyCardAccess, paywallPayload } from "./billing/accessService.js";
import { platformExperienceKey } from "./interviewExperienceLikeService.js";

const TITLE_MAX = 500;

function httpError(status, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  Object.assign(err, extra);
  return err;
}

export function bookmarkUserIdFromUser(user) {
  return String(user?.userId || user?._id || "").trim();
}

export function bookmarkMapKey(kind, itemId) {
  return `${String(kind || "").trim()}:${String(itemId || "").trim()}`;
}

function asObjectId(value, label) {
  try {
    return new mongoose.Types.ObjectId(String(value || ""));
  } catch {
    throw httpError(400, `Invalid ${label}`);
  }
}

function text(value) {
  return String(value || "").trim();
}

function isApproved(item) {
  return !item?.status || item.status === "approved";
}

function clipTitle(value) {
  return text(value).slice(0, TITLE_MAX);
}

function mapQuestionContent(item) {
  const sols = item?.solutions && typeof item.solutions === "object" ? item.solutions : {};
  return {
    question: text(item?.question),
    kind: text(item?.kind) || "non_coding",
    solutions: {
      cpp: preserveStoredSourceForDisplay(sols.cpp),
      java: preserveStoredSourceForDisplay(sols.java),
      python: preserveStoredSourceForDisplay(sols.python),
    },
    intuition: preserveStoredSourceForDisplay(item?.intuition),
    explanation: preserveStoredSourceForDisplay(item?.answer),
    fallbackCode: preserveStoredSourceForDisplay(
      sols.cpp || sols.java || sols.python || item?.answer
    ),
  };
}

function mapExperienceContent(item) {
  return {
    content: text(item?.content),
    polishedContent: item?.polishedContent || null,
  };
}

function findQuestion(items, itemId) {
  const id = String(itemId || "");
  return (
    (Array.isArray(items) ? items : []).find(
      (item) => String(item?._id || "") === id && isApproved(item) && text(item?.question)
    ) || null
  );
}

function findExperience(items, itemId) {
  const key = String(itemId || "");
  if (!key.startsWith("p:")) return null;
  const id = key.slice(2);
  return (
    (Array.isArray(items) ? items : []).find(
      (item) => String(item?._id || "") === id && isApproved(item) && text(item?.content)
    ) || null
  );
}

function resolveLiveItem(doc, kind, itemId) {
  if (kind === "onlineQuestions") return findQuestion(doc?.onlineQuestions, itemId);
  if (kind === "interviewQuestions") return findQuestion(doc?.interviewQuestions, itemId);
  if (kind === "interviewExperiences") return findExperience(doc?.interviewExperiences, itemId);
  return null;
}

function titleFromItem(kind, item) {
  if (kind === "interviewExperiences") return clipTitle(item?.content);
  return clipTitle(item?.question);
}

function contentFromItem(kind, item) {
  if (kind === "interviewExperiences") return mapExperienceContent(item);
  return mapQuestionContent(item);
}

async function assertCanBookmarkCompany({ user, companyId }) {
  const access = await evaluateCompanyCardAccess({
    userId: bookmarkUserIdFromUser(user),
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
 * Save one OA question, interview question, or interview experience for this student.
 * Writes only `content_bookmarks`. Company and question collections are read, never updated.
 */
export async function createContentBookmark({ user, companyId, kind, itemId }) {
  const userId = bookmarkUserIdFromUser(user);
  if (!userId) throw httpError(401, "You must be logged in to bookmark this");

  const normalizedKind = text(kind);
  if (!CONTENT_BOOKMARK_KINDS.includes(normalizedKind)) {
    throw httpError(400, "Invalid bookmark type");
  }

  const companyOid = asObjectId(companyId, "company");
  const normalizedItemId = text(itemId);
  if (!normalizedItemId) throw httpError(400, "Item id is required");

  if (normalizedKind === "interviewExperiences") {
    if (!normalizedItemId.startsWith("p:") || !mongoose.Types.ObjectId.isValid(normalizedItemId.slice(2))) {
      throw httpError(400, "Invalid interview experience");
    }
  } else {
    asObjectId(normalizedItemId, "item");
  }

  await assertCanBookmarkCompany({ user, companyId: String(companyOid) });

  const [company, doc] = await Promise.all([
    CompanyStatic.findById(companyOid).select("name").lean(),
    CompanyPlatformContent.findOne({ companyId: companyOid }).lean(),
  ]);
  if (!company) throw httpError(404, "Company not found");

  const item = resolveLiveItem(doc, normalizedKind, normalizedItemId);
  if (!item) throw httpError(404, "This item is not available");

  const existing = await ContentBookmark.findOne({
    userId,
    companyId: companyOid,
    kind: normalizedKind,
    itemId: normalizedItemId,
  }).lean();
  if (existing) {
    return {
      alreadyBookmarked: true,
      bookmarkId: String(existing._id),
      kind: existing.kind,
      itemId: existing.itemId,
    };
  }

  try {
    const row = await ContentBookmark.create({
      userId,
      userEmail: text(user?.email).toLowerCase(),
      companyId: companyOid,
      companyName: text(company.name),
      kind: normalizedKind,
      itemId: normalizedItemId,
      titleSnapshot: titleFromItem(normalizedKind, item),
    });
    return {
      alreadyBookmarked: false,
      bookmarkId: String(row._id),
      kind: row.kind,
      itemId: row.itemId,
    };
  } catch (error) {
    if (error?.code === 11000) {
      const again = await ContentBookmark.findOne({
        userId,
        companyId: companyOid,
        kind: normalizedKind,
        itemId: normalizedItemId,
      }).lean();
      if (again) {
        return {
          alreadyBookmarked: true,
          bookmarkId: String(again._id),
          kind: again.kind,
          itemId: again.itemId,
        };
      }
    }
    throw error;
  }
}

export async function deleteContentBookmark(bookmarkId, user) {
  const userId = bookmarkUserIdFromUser(user);
  if (!userId) throw httpError(401, "You must be logged in to unmark this");
  const oid = asObjectId(bookmarkId, "bookmark");
  const row = await ContentBookmark.findOne({ _id: oid, userId });
  if (!row) throw httpError(404, "Bookmark not found");
  await ContentBookmark.deleteOne({ _id: oid, userId });
  return { unmarked: true, bookmarkId: String(oid) };
}

export async function listMyContentBookmarks(user) {
  const userId = bookmarkUserIdFromUser(user);
  if (!userId) return [];

  const rows = await ContentBookmark.find({ userId }).sort({ createdAt: -1 }).lean();
  if (rows.length === 0) return [];

  const companyIds = [...new Set(rows.map((row) => String(row.companyId)))];
  const accessByCompany = new Map();
  await Promise.all(
    companyIds.map(async (companyId) => {
      try {
        const access = await evaluateCompanyCardAccess({
          userId,
          companyId,
          user,
        });
        accessByCompany.set(companyId, access);
      } catch {
        accessByCompany.set(companyId, { allowed: false, error: null });
      }
    })
  );

  const docs = await CompanyPlatformContent.find({
    companyId: { $in: companyIds.map((id) => new mongoose.Types.ObjectId(id)) },
  }).lean();
  const docByCompany = new Map(docs.map((doc) => [String(doc.companyId), doc]));

  const bookmarks = [];
  for (const row of rows) {
    const companyId = String(row.companyId);
    const access = accessByCompany.get(companyId) || { allowed: false };
    const base = {
      _id: String(row._id),
      companyId,
      companyName: text(row.companyName),
      kind: row.kind,
      itemId: row.itemId,
      titleSnapshot: text(row.titleSnapshot),
      createdAt: row.createdAt,
    };

    if (!access.allowed) {
      bookmarks.push({
        ...base,
        locked: true,
        unavailable: false,
        content: null,
        paywall: access.error ? paywallPayload(access.error) : null,
      });
      continue;
    }

    const item = resolveLiveItem(docByCompany.get(companyId), row.kind, row.itemId);
    if (!item) {
      bookmarks.push({
        ...base,
        locked: false,
        unavailable: true,
        content: null,
        paywall: null,
      });
      continue;
    }

    bookmarks.push({
      ...base,
      locked: false,
      unavailable: false,
      content: contentFromItem(row.kind, item),
      paywall: null,
      titleSnapshot: titleFromItem(row.kind, item) || base.titleSnapshot,
    });
  }
  return bookmarks;
}

/** Adds `myBookmarks` ({ [`${kind}:${itemId}`]: bookmarkId }) for the signed-in student. */
export async function attachMyContentBookmarks(payload, user) {
  const userId = bookmarkUserIdFromUser(user);
  if (!payload || !userId || !payload._id) return payload;

  const rows = await ContentBookmark.find({
    userId,
    companyId: payload._id,
  })
    .select("kind itemId")
    .lean();

  const myBookmarks = {};
  for (const row of rows) {
    myBookmarks[bookmarkMapKey(row.kind, row.itemId)] = String(row._id);
  }
  return { ...payload, myBookmarks };
}

export function experienceBookmarkItemId(entry) {
  const id =
    entry && typeof entry === "object" && !Array.isArray(entry)
      ? text(entry.id || entry._id)
      : "";
  if (id && mongoose.Types.ObjectId.isValid(id)) return platformExperienceKey(id);
  return "";
}
