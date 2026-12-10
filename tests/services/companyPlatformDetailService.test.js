import CompanyPlatformContent from "../../models/CompanyPlatformContent.js";
import { getCompanyPlatformDetailById } from "../../services/companyPlatformDetailService.js";
import { seedApprovedSplitCompany } from "../helpers/seedSplitCompany.js";

describe("getCompanyPlatformDetailById", () => {
  it("maps platform prep without visit years or campus roles", async () => {
    const { staticRow } = await seedApprovedSplitCompany({
      name: "Platform Detail Co",
      business_model: "SaaS",
      about: "Cohesity builds backup software.",
    });
    await CompanyPlatformContent.create({
      companyId: staticRow._id,
      onlineQuestions: [
        {
          kind: "coding",
          status: "approved",
          question: "Two Sum",
          solutions: { cpp: "cpp-code", java: "java-code", python: "py-code" },
          intuition: "hash map",
          answer: "Use a hash map.",
        },
      ],
      interviewQuestions: [
        {
          kind: "non_coding",
          status: "approved",
          question: "What is REST?",
          answer: "HTTP API style",
        },
      ],
      interviewExperiences: [
        { status: "approved", content: "Two rounds, then HR." },
      ],
      mustDoTopics: [{ status: "approved", topic: "Arrays" }],
    });

    const payload = await getCompanyPlatformDetailById(String(staticRow._id));
    expect(payload.contentSource).toBe("platform");
    expect(payload.name).toBe("Platform Detail Co");
    expect(payload.about).toBe("Cohesity builds backup software.");
    expect(payload["About The Company"]).toBe("Cohesity builds backup software.");
    expect(payload.placementYearsAvailable).toEqual([]);
    expect(payload.roles).toEqual([]);
    expect(payload.onlineQuestions).toEqual(["Two Sum"]);
    expect(payload.onlineQuestions_solutions[0]).toEqual({
      cpp: "cpp-code",
      java: "java-code",
      python: "py-code",
    });
    expect(payload.onlineQuestions_intuition[0]).toBe("hash map");
    expect(payload.onlineQuestions_explanation[0]).toBe("Use a hash map.");
    expect(payload.onlineQuestions_kind).toEqual(["coding"]);
    expect(payload.onlineQuestions_id).toHaveLength(1);
    expect(payload.onlineQuestions_id[0]).toMatch(/^[a-f0-9]{24}$/);
    expect(payload.interviewQuestions_id).toHaveLength(1);
    expect(payload.interviewQuestions_explanation[0]).toBe("HTTP API style");
    expect(payload.interviewQuestions).toEqual(["What is REST?"]);
    expect(payload.interviewQuestions_kind).toEqual(["non_coding"]);
    expect(payload.interviewProcess[0].content).toBe("Two rounds, then HR.");
    expect(payload.Must_Do_Topics).toContain("Arrays");
    expect(payload.prev_coding_ques).toEqual([]);
    expect(payload.platformPrepCoverage).toEqual({
      oa: 1,
      interview: 1,
      experiences: 1,
    });
    expect(payload.platformPrepCoverageByRole).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "", oa: 1, interview: 1, experiences: 1 }),
      ])
    );
  });

  it("maps codingQuestions without throwing on solution helpers", async () => {
    const { staticRow } = await seedApprovedSplitCompany({
      name: "Coding Bank Co",
      business_model: "Fintech",
      about: "Banking software.",
    });
    await CompanyPlatformContent.create({
      companyId: staticRow._id,
      codingQuestions: [
        {
          status: "approved",
          question: { Title: "Reverse Linked List" },
          intuition: "iterative pointers",
          solutions: {
            cpp: "ListNode* reverse(ListNode* h){return h;}",
            java: "class S{ListNode reverse(ListNode h){return h;}}",
            python: "def reverse(h):\n  return h",
          },
        },
      ],
    });

    const payload = await getCompanyPlatformDetailById(String(staticRow._id));
    expect(payload).not.toBeNull();
    expect(payload.prev_coding_ques).toHaveLength(1);
    expect(payload.prev_coding_ques[0].Title).toBe("Reverse Linked List");
    expect(payload.prev_coding_ques[0].intuition).toBe("iterative pointers");
    expect(payload.prev_coding_ques[0].solution_cpp).toContain("reverse");
    expect(payload.prev_coding_ques[0].solution_python).toContain("def reverse");
  });

  it("returns null for an unknown company id", async () => {
    const payload = await getCompanyPlatformDetailById("64b0f0f0f0f0f0f0f0f0f0f0");
    expect(payload).toBeNull();
  });
});
