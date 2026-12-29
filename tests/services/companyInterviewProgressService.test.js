import CompanyPlatformContent from "../../models/CompanyPlatformContent.js";
import CompanyInterviewProgress from "../../models/CompanyInterviewProgress.js";
import Entitlement from "../../models/Entitlement.js";
import { PLAN_IDS } from "../../config/billingPlans.js";
import {
  attachMyInterviewProgress,
  setInterviewQuestionDone,
} from "../../services/companyInterviewProgressService.js";
import { seedApprovedSplitCompany } from "../helpers/seedSplitCompany.js";

const student = { userId: "g-progress-1", _id: "u-progress-1", email: "progress@example.com" };

async function seedCompanyWithQuestions() {
  const { staticRow } = await seedApprovedSplitCompany({
    name: "Progress Co",
    business_model: "SaaS",
  });
  const content = await CompanyPlatformContent.create({
    companyId: staticRow._id,
    interviewQuestions: [
      { kind: "non_coding", status: "approved", question: "What is REST?" },
      { kind: "non_coding", status: "approved", question: "What is a process?" },
      { kind: "non_coding", status: "pending", question: "Hidden pending" },
    ],
  });
  await Entitlement.create({
    userId: student.userId,
    planId: PLAN_IDS.CATEGORY,
    startsAt: new Date(),
    expiresAt: new Date(Date.now() + 86400000 * 30),
    grants: { allCards: true },
  });
  return {
    companyId: String(staticRow._id),
    q1: String(content.interviewQuestions[0]._id),
    q2: String(content.interviewQuestions[1]._id),
    pendingId: String(content.interviewQuestions[2]._id),
    contentId: content._id,
    originalQuestions: content.interviewQuestions.map((item) => ({
      id: String(item._id),
      question: item.question,
      status: item.status,
    })),
  };
}

describe("companyInterviewProgressService", () => {
  it("marks a question done in a new collection and leaves company content unchanged", async () => {
    const seed = await seedCompanyWithQuestions();
    const before = await CompanyPlatformContent.findById(seed.contentId).lean();

    const progress = await setInterviewQuestionDone({
      user: student,
      companyId: seed.companyId,
      questionId: seed.q1,
      done: true,
    });

    expect(progress).toEqual({
      doneQuestionIds: [seed.q1],
      doneCount: 1,
      totalCount: 2,
    });

    const rows = await CompanyInterviewProgress.find({}).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].userId).toBe(student.userId);
    expect(String(rows[0].companyId)).toBe(seed.companyId);
    expect(rows[0].doneQuestionIds).toEqual([seed.q1]);

    const after = await CompanyPlatformContent.findById(seed.contentId).lean();
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect(
      after.interviewQuestions.map((item) => ({
        id: String(item._id),
        question: item.question,
        status: item.status,
      }))
    ).toEqual(seed.originalQuestions);
  });

  it("does not mark pending questions and can unmark a done question", async () => {
    const seed = await seedCompanyWithQuestions();
    await expect(
      setInterviewQuestionDone({
        user: student,
        companyId: seed.companyId,
        questionId: seed.pendingId,
        done: true,
      })
    ).rejects.toMatchObject({ status: 404 });

    await setInterviewQuestionDone({
      user: student,
      companyId: seed.companyId,
      questionId: seed.q1,
      done: true,
    });
    const unmarked = await setInterviewQuestionDone({
      user: student,
      companyId: seed.companyId,
      questionId: seed.q1,
      done: false,
    });
    expect(unmarked.doneCount).toBe(0);
    expect(unmarked.doneQuestionIds).toEqual([]);
  });

  it("attaches personal progress without writing company content", async () => {
    const seed = await seedCompanyWithQuestions();
    await setInterviewQuestionDone({
      user: student,
      companyId: seed.companyId,
      questionId: seed.q2,
      done: true,
    });
    const payload = await attachMyInterviewProgress(
      {
        _id: seed.companyId,
        interviewQuestions_id: [seed.q1, seed.q2],
      },
      student
    );
    expect(payload.myInterviewProgress).toEqual({
      doneQuestionIds: [seed.q2],
      doneCount: 1,
      totalCount: 2,
    });
  });
});
