import CompanyPlatformContent from "../../models/CompanyPlatformContent.js";
import ContentBookmark from "../../models/ContentBookmark.js";
import Entitlement from "../../models/Entitlement.js";
import { PLAN_IDS } from "../../config/billingPlans.js";
import { invalidateTeaserCompanyCache } from "../../services/billing/teaserCompanies.js";
import {
  BOOKMARKS_PER_DAY,
  attachMyContentBookmarks,
  createContentBookmark,
  deleteContentBookmark,
  getBookmarkQuota,
  listMyContentBookmarks,
} from "../../services/contentBookmarkService.js";
import { seedApprovedSplitCompany } from "../helpers/seedSplitCompany.js";

const student = {
  userId: "g-bookmark-1",
  _id: "507f1f77bcf86cd799439011",
  email: "bookmark-student@example.com",
  username: "Bookmark Student",
  role: "student",
};

async function seedCompany(name) {
  const { staticRow } = await seedApprovedSplitCompany({
    name,
    business_model: "SaaS",
  });
  const content = await CompanyPlatformContent.create({
    companyId: staticRow._id,
    onlineQuestions: [
      {
        kind: "coding",
        status: "approved",
        question: "Two Sum",
        answer: "Use a hash map.",
        solutions: { cpp: "cpp-code", java: "", python: "" },
      },
      { kind: "coding", status: "pending", question: "Hidden OA" },
    ],
    interviewQuestions: [
      { kind: "non_coding", status: "approved", question: "What is REST?" },
    ],
    interviewExperiences: [{ status: "approved", content: "Two rounds, then HR." }],
    mcqQuestions: [{ question: "Which structure gives O(1) lookup?", status: "approved" }],
  });
  return {
    companyId: String(staticRow._id),
    oaId: String(content.onlineQuestions[0]._id),
    pendingOaId: String(content.onlineQuestions[1]._id),
    iqId: String(content.interviewQuestions[0]._id),
    experienceKey: `p:${String(content.interviewExperiences[0]._id)}`,
  };
}

async function grantAllCards(userId) {
  await Entitlement.create({
    userId,
    planId: PLAN_IDS.CATEGORY,
    startsAt: new Date(),
    expiresAt: new Date(Date.now() + 86400000 * 30),
    grants: { allCards: true, mocks: false, prepPath: false },
  });
}

describe("contentBookmarkService", () => {
  beforeEach(() => {
    invalidateTeaserCompanyCache();
  });

  it("lets a free student bookmark teaser-company OA, interview questions, and experiences", async () => {
    const teaser = await seedCompany("Alpha Bookmark Co");

    const oa = await createContentBookmark({
      user: student,
      companyId: teaser.companyId,
      kind: "onlineQuestions",
      itemId: teaser.oaId,
    });
    expect(oa.alreadyBookmarked).toBe(false);

    await createContentBookmark({
      user: student,
      companyId: teaser.companyId,
      kind: "interviewQuestions",
      itemId: teaser.iqId,
    });
    await createContentBookmark({
      user: student,
      companyId: teaser.companyId,
      kind: "interviewExperiences",
      itemId: teaser.experienceKey,
    });

    const listed = await listMyContentBookmarks(student);
    expect(listed).toHaveLength(3);
    expect(listed.map((row) => row.kind).sort()).toEqual([
      "interviewExperiences",
      "interviewQuestions",
      "onlineQuestions",
    ]);
    const oaRow = listed.find((row) => row.kind === "onlineQuestions");
    expect(oaRow.locked).toBe(false);
    expect(oaRow.content.question).toBe("Two Sum");
    expect(oaRow.content.explanation).toBe("Use a hash map.");

    const attached = await attachMyContentBookmarks(
      { _id: teaser.companyId },
      student
    );
    expect(attached.myBookmarks[`onlineQuestions:${teaser.oaId}`]).toBe(oa.bookmarkId);
  });

  it("blocks premium-company bookmarks until the student has card access, then hides the body if access expires", async () => {
    await seedCompany("Alpha Bookmark Co");
    const premium = await seedCompany("Zeta Bookmark Co");

    await expect(
      createContentBookmark({
        user: student,
        companyId: premium.companyId,
        kind: "onlineQuestions",
        itemId: premium.oaId,
      })
    ).rejects.toMatchObject({ status: 402 });

    await grantAllCards(student.userId);
    const created = await createContentBookmark({
      user: student,
      companyId: premium.companyId,
      kind: "onlineQuestions",
      itemId: premium.oaId,
    });
    expect(created.bookmarkId).toMatch(/^[a-f0-9]{24}$/);

    await Entitlement.deleteMany({ userId: student.userId });
    invalidateTeaserCompanyCache();

    const listed = await listMyContentBookmarks(student);
    expect(listed).toHaveLength(1);
    expect(listed[0].locked).toBe(true);
    expect(listed[0].content).toBeNull();
    expect(listed[0].titleSnapshot).toBe("Two Sum");

    const unmarked = await deleteContentBookmark(created.bookmarkId, student);
    expect(unmarked.unmarked).toBe(true);
    expect(await listMyContentBookmarks(student)).toHaveLength(0);
    expect(await ContentBookmark.countDocuments({ userId: student.userId, status: "unmarked" })).toBe(1);
  });

  it("rejects MCQs, pending questions, and another student's unmark", async () => {
    const teaser = await seedCompany("Alpha Bookmark Co");

    await expect(
      createContentBookmark({
        user: student,
        companyId: teaser.companyId,
        kind: "mcqQuestions",
        itemId: teaser.oaId,
      })
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      createContentBookmark({
        user: student,
        companyId: teaser.companyId,
        kind: "onlineQuestions",
        itemId: teaser.pendingOaId,
      })
    ).rejects.toMatchObject({ status: 404 });

    const created = await createContentBookmark({
      user: student,
      companyId: teaser.companyId,
      kind: "interviewQuestions",
      itemId: teaser.iqId,
    });

    await expect(
      deleteContentBookmark(created.bookmarkId, {
        ...student,
        userId: "someone-else",
      })
    ).rejects.toMatchObject({ status: 404 });
  });

  it("caps bookmarks at 10 per day and does not refund the cap after unmark or re-bookmark", async () => {
    const { staticRow } = await seedApprovedSplitCompany({
      name: "Alpha Bookmark Co",
      business_model: "SaaS",
    });
    const questions = Array.from({ length: BOOKMARKS_PER_DAY + 1 }, (_, index) => ({
      kind: "non_coding",
      status: "approved",
      question: `Question ${index + 1}`,
    }));
    const content = await CompanyPlatformContent.create({
      companyId: staticRow._id,
      onlineQuestions: questions,
    });
    const companyId = String(staticRow._id);
    const ids = content.onlineQuestions.map((item) => String(item._id));

    const created = [];
    for (let i = 0; i < BOOKMARKS_PER_DAY; i += 1) {
      created.push(
        await createContentBookmark({
          user: student,
          companyId,
          kind: "onlineQuestions",
          itemId: ids[i],
        })
      );
    }

    await expect(
      createContentBookmark({
        user: student,
        companyId,
        kind: "onlineQuestions",
        itemId: ids[BOOKMARKS_PER_DAY],
      })
    ).rejects.toMatchObject({ status: 429, code: "BOOKMARK_DAILY_LIMIT" });

    await deleteContentBookmark(created[0].bookmarkId, student);
    await expect(
      createContentBookmark({
        user: student,
        companyId,
        kind: "onlineQuestions",
        itemId: ids[0],
      })
    ).rejects.toMatchObject({ status: 429 });

    const quota = await getBookmarkQuota(student);
    expect(quota.used).toBe(BOOKMARKS_PER_DAY);
    expect(quota.remaining).toBe(0);
    expect(await listMyContentBookmarks(student)).toHaveLength(BOOKMARKS_PER_DAY - 1);
  });
});
