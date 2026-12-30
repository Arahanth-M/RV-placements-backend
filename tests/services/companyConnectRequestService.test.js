import CompanyConnectRequest from "../../models/CompanyConnectRequest.js";
import CompanyStatic from "../../models/CompanyStatic.js";
import Entitlement from "../../models/Entitlement.js";
import { PLAN_IDS } from "../../config/billingPlans.js";
import { seedApprovedSplitCompany } from "../helpers/seedSplitCompany.js";
import { invalidateTeaserCompanyCache } from "../../services/billing/teaserCompanies.js";
import {
  connectRequestMonthKey,
  getCompanyConnectRequestStatus,
  listCompanyConnectRequests,
  submitCompanyConnectRequest,
} from "../../services/companyConnectRequestService.js";

const student = (n = 1) => ({
  userId: `connect-user-${n}`,
  username: `Student ${n}`,
  email: `connect${n}@example.com`,
});

async function grantAllCards(userId) {
  await Entitlement.create({
    userId,
    planId: PLAN_IDS.CATEGORY,
    startsAt: new Date(),
    expiresAt: new Date(Date.now() + 86400000 * 30),
    grants: { allCards: true },
  });
}

async function seedCompany(name) {
  const { staticRow } = await seedApprovedSplitCompany({
    name,
    nameKey: `${name.trim().toLowerCase()}-${Date.now()}-${Math.random()}`,
    business_model: "Product",
  });
  return staticRow;
}

describe("companyConnectRequestService", () => {
  beforeAll(async () => {
    await CompanyConnectRequest.init();
  });

  beforeEach(() => {
    invalidateTeaserCompanyCache();
  });

  it("stores one monthly request and blocks a second company in the same month", async () => {
    const user = student(1);
    await grantAllCards(user.userId);
    const first = await seedCompany("Connect Alpha");
    const second = await seedCompany("Connect Beta");

    const before = await getCompanyConnectRequestStatus({
      user,
      companyId: first._id,
    });
    expect(before.hasRequestedThisMonth).toBe(false);

    const submitted = await submitCompanyConnectRequest({
      user,
      companyId: first._id,
      consentAccepted: true,
    });
    expect(submitted.ok).toBe(true);
    expect(submitted.requestedForThisCompany).toBe(true);
    expect(submitted.message).toMatch(/notify you over mail/i);

    const stored = await CompanyConnectRequest.findOne({ userId: user.userId }).lean();
    expect(stored.email).toBe(user.email);
    expect(stored.username).toBe(user.username);
    expect(stored.companyName).toBe("Connect Alpha");
    expect(stored.monthKey).toBe(connectRequestMonthKey());
    expect(stored.consentAccepted).toBe(true);

    await expect(
      submitCompanyConnectRequest({
        user,
        companyId: second._id,
        consentAccepted: true,
      })
    ).rejects.toMatchObject({ status: 429, code: "MONTHLY_CONNECT_LIMIT" });

    const otherCompanyStatus = await getCompanyConnectRequestStatus({
      user,
      companyId: second._id,
    });
    expect(otherCompanyStatus.hasRequestedThisMonth).toBe(true);
    expect(otherCompanyStatus.requestedForThisCompany).toBe(false);
    expect(otherCompanyStatus.requestedCompanyName).toBe("Connect Alpha");
  });

  it("requires consent and a paid company card", async () => {
    const user = student(2);
    await seedCompany("Alpha Connect Co");
    const locked = await seedCompany("Zulu Connect Co");
    invalidateTeaserCompanyCache();

    await grantAllCards(user.userId);
    await expect(
      submitCompanyConnectRequest({
        user,
        companyId: locked._id,
        consentAccepted: false,
      })
    ).rejects.toMatchObject({ status: 400 });

    await Entitlement.deleteMany({ userId: user.userId });
    await expect(
      submitCompanyConnectRequest({
        user,
        companyId: locked._id,
        consentAccepted: true,
      })
    ).rejects.toMatchObject({ status: 402 });
  });

  it("lists requests for platform admins with name, email, company, and time", async () => {
    const user = student(3);
    await grantAllCards(user.userId);
    const company = await seedCompany("Admin List Co");
    await submitCompanyConnectRequest({
      user,
      companyId: company._id,
      consentAccepted: true,
    });

    const listed = await listCompanyConnectRequests({ page: 1, limit: 10 });
    expect(listed.total).toBe(1);
    expect(listed.requests[0]).toMatchObject({
      username: user.username,
      email: user.email,
      companyName: "Admin List Co",
    });
    expect(listed.requests[0].requestedAt).toBeTruthy();
  });

  it("rejects campus accounts, missing companies, and admin sessions", async () => {
    const company = await seedCompany("Gate Connect Co");
    await grantAllCards("connect-user-5");

    await expect(
      submitCompanyConnectRequest({
        user: {
          userId: "connect-user-5",
          username: "Campus Student",
          email: "campus.student@rvce.edu.in",
        },
        companyId: company._id,
        consentAccepted: true,
      })
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      submitCompanyConnectRequest({
        user: { ...student(5), isAdminSession: true, adminScope: "platform" },
        companyId: company._id,
        consentAccepted: true,
      })
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      submitCompanyConnectRequest({
        user: student(5),
        companyId: "507f1f77bcf86cd799439011",
        consentAccepted: true,
      })
    ).rejects.toMatchObject({ status: 404 });
  });

  it("does not write connect requests onto the company document", async () => {
    const user = student(4);
    await grantAllCards(user.userId);
    const company = await seedCompany("Unchanged Company Co");
    await submitCompanyConnectRequest({
      user,
      companyId: company._id,
      consentAccepted: true,
    });

    const row = await CompanyStatic.findById(company._id).lean();
    expect(row.connectRequestUsers).toBeUndefined();
    expect(Array.isArray(row.detailRequestUsers) ? row.detailRequestUsers : []).toEqual([]);
  });
});
