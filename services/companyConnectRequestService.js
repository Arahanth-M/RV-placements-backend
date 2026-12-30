import mongoose from "mongoose";
import CompanyConnectRequest from "../models/CompanyConnectRequest.js";
import CompanyStatic from "../models/CompanyStatic.js";
import {
  evaluateCompanyCardAccess,
  paywallPayload,
} from "./billing/accessService.js";
import { isAllowedCollegeEmail } from "../utils/collegeScope.js";

export const CONNECT_REQUEST_SUCCESS_MESSAGE =
  "We will help you connect, we will notify you over mail.";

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

export function connectRequestUserIdFromUser(user) {
  return String(user?.userId || user?._id || "").trim();
}

/** Asia/Kolkata calendar month, e.g. 2026-12. */
export function connectRequestMonthKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value || "";
  const month = parts.find((part) => part.type === "month")?.value || "";
  return `${year}-${month}`;
}

function isPlatformAdminSession(user) {
  if (user?.isAdminSession !== true) return false;
  if (user?.isSuperAdmin === true) return true;
  return String(user?.adminScope || "")
    .trim()
    .toLowerCase() === "platform";
}

function assertGeneralConnectUser(user, { allowPlatformAdmin = false } = {}) {
  if (allowPlatformAdmin && isPlatformAdminSession(user)) return;
  if (user?.isAdminSession === true) {
    throw httpError(403, "Admins cannot use connect requests");
  }
  if (isAllowedCollegeEmail(user?.email)) {
    throw httpError(403, "Connect with Company is available on the general platform only");
  }
}

function personFromUser(user) {
  const email = String(user?.email || "")
    .trim()
    .toLowerCase();
  const userId = connectRequestUserIdFromUser(user);
  const username =
    String(user?.username || user?.name || "").trim() ||
    (email ? email.split("@")[0] : "") ||
    "Student";
  return { userId, email, username };
}

function mapStatus(doc, companyId) {
  if (!doc) {
    return {
      hasRequestedThisMonth: false,
      requestedForThisCompany: false,
      requestedCompanyId: "",
      requestedCompanyName: "",
      requestedAt: null,
    };
  }
  const requestedCompanyId = doc.companyId ? String(doc.companyId) : "";
  return {
    hasRequestedThisMonth: true,
    requestedForThisCompany: requestedCompanyId === String(companyId || ""),
    requestedCompanyId,
    requestedCompanyName: String(doc.companyName || "").trim(),
    requestedAt: doc.createdAt || null,
  };
}

async function assertCanUseConnect({ user, companyId }) {
  try {
    const access = await evaluateCompanyCardAccess({
      userId: connectRequestUserIdFromUser(user),
      companyId,
      user,
    });
    if (access.allowed) return access;
    throw httpError(402, access.error?.message || "This feature requires a paid plan.", {
      code: access.error?.code,
      paywall: paywallPayload(access.error),
    });
  } catch (error) {
    if (error?.code === "COMPANY_NOT_FOUND") {
      throw httpError(404, "Company not found");
    }
    throw error;
  }
}

export async function getCompanyConnectRequestStatus({ user, companyId }) {
  const person = personFromUser(user);
  if (!person.userId || !person.email) {
    throw httpError(401, "You must be logged in to view this request");
  }
  assertGeneralConnectUser(user, { allowPlatformAdmin: true });
  const companyOid = asObjectId(companyId, "company");
  await assertCanUseConnect({ user, companyId: companyOid });

  const company = await CompanyStatic.findById(companyOid).select("name").lean();
  if (!company) throw httpError(404, "Company not found");

  const existing = await CompanyConnectRequest.findOne({
    userId: person.userId,
    monthKey: connectRequestMonthKey(),
  }).lean();

  return mapStatus(existing, companyOid);
}

export async function submitCompanyConnectRequest({ user, companyId, consentAccepted }) {
  if (consentAccepted !== true) {
    throw httpError(400, "Please confirm that we may share your name and email to help connect you");
  }

  const person = personFromUser(user);
  if (!person.userId || !person.email) {
    throw httpError(401, "You must be logged in to request a connection");
  }
  assertGeneralConnectUser(user);

  const companyOid = asObjectId(companyId, "company");
  await assertCanUseConnect({ user, companyId: companyOid });

  const company = await CompanyStatic.findById(companyOid).select("name").lean();
  if (!company) throw httpError(404, "Company not found");

  const monthKey = connectRequestMonthKey();
  const existing = await CompanyConnectRequest.findOne({
    userId: person.userId,
    monthKey,
  }).lean();
  if (existing) {
    throw httpError(429, "You can send one connect request per month.", {
      code: "MONTHLY_CONNECT_LIMIT",
      statusPayload: mapStatus(existing, companyOid),
    });
  }

  const now = new Date();
  try {
    const created = await CompanyConnectRequest.create({
      userId: person.userId,
      username: person.username,
      email: person.email,
      companyId: companyOid,
      companyName: String(company.name || "").trim(),
      monthKey,
      consentAccepted: true,
      consentAcceptedAt: now,
    });
    return {
      ok: true,
      message: CONNECT_REQUEST_SUCCESS_MESSAGE,
      ...mapStatus(created, companyOid),
    };
  } catch (error) {
    if (error?.code === 11000) {
      const raced = await CompanyConnectRequest.findOne({
        userId: person.userId,
        monthKey,
      }).lean();
      throw httpError(429, "You can send one connect request per month.", {
        code: "MONTHLY_CONNECT_LIMIT",
        statusPayload: mapStatus(raced, companyOid),
      });
    }
    throw error;
  }
}

export async function listCompanyConnectRequests({ page = 1, limit = 25 } = {}) {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 25));

  const [docs, total] = await Promise.all([
    CompanyConnectRequest.find({})
      .sort({ createdAt: -1, _id: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .lean(),
    CompanyConnectRequest.countDocuments({}),
  ]);

  return {
    requests: docs.map((doc) => ({
      id: String(doc._id),
      username: String(doc.username || "").trim() || "Student",
      email: String(doc.email || "").trim(),
      companyId: doc.companyId ? String(doc.companyId) : "",
      companyName: String(doc.companyName || "").trim() || "Company",
      requestedAt: doc.createdAt || null,
    })),
    total,
    page: safePage,
    limit: safeLimit,
  };
}

export async function countCompanyConnectRequests() {
  return CompanyConnectRequest.countDocuments({});
}
