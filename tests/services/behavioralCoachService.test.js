import { jest } from "@jest/globals";
import crypto from "crypto";

jest.unstable_mockModule("../../src/utils/redisClient.js", () => ({
  default: {
    get: jest.fn(async () => null),
    set: jest.fn(async () => "OK"),
    del: jest.fn(async () => 1),
  },
  redisUrl: "",
  connectRedis: jest.fn(async () => {}),
}));

jest.unstable_mockModule("../../services/llmClient.js", () => ({
  callLLM: jest.fn(async () => {
    throw new Error("llm disabled in test");
  }),
}));

const mockEvaluateAnswer = jest.fn(async () => ({
  feedback: "Clear ownership and a concrete result.",
  verdict: "solid",
  evaluationTrace: {
    verdict: "solid",
    missingRubricPoints: [],
    matchedRubricPoints: [],
    subscores: {
      situationClarity: 0.8,
      taskClarity: 0.75,
      actionOwnership: 0.85,
      resultSpecificity: 0.7,
      reflection: 0.65,
    },
  },
}));

jest.unstable_mockModule("../../services/mcp/evaluateAnswer.js", () => ({
  evaluateAnswer: mockEvaluateAnswer,
}));

const BehavioralCoachAttempt = (await import("../../models/BehavioralCoachAttempt.js")).default;
const {
  startBehavioralCoachPractice,
  resumeBehavioralCoachAttempt,
  evaluateBehavioralCoachPractice,
  getBehavioralCoachAnalytics,
  isCoachAttemptEvaluated,
} = await import("../../services/behavioralCoachService.js");

const STAR_ANSWER = [
  "Situation: During my final-year project our demo login kept failing two days before review.",
  "Task: I owned fixing the auth flow so the faculty demo could run without mentor help.",
  "Action: I reproduced the bug, patched token refresh, and added a fallback login check.",
  "Result: The demo completed on time and the mentor reused the same checklist later.",
].join("\n\n");

describe("behavioralCoachService generated questions", () => {
  it("treats legacy scored rows as evaluated and generated rows as pending", () => {
    expect(isCoachAttemptEvaluated({ score: 7 })).toBe(true);
    expect(isCoachAttemptEvaluated({ evaluated: false, score: null })).toBe(false);
    expect(isCoachAttemptEvaluated({ evaluated: true, score: 6 })).toBe(true);
  });

  it("stores a generated question before any answer is submitted", async () => {
    const userId = "coach-user-generated";
    const started = await startBehavioralCoachPractice({ userId, focus: "teamwork" });

    expect(started.practiceId).toBeTruthy();
    expect(started.attemptId).toBeTruthy();
    expect(started.question.length).toBeGreaterThan(20);
    expect(started.evaluated).toBe(false);

    const stored = await BehavioralCoachAttempt.findOne({ userId }).lean();
    expect(stored).toBeTruthy();
    expect(stored.question).toBe(started.question);
    expect(stored.evaluated).toBe(false);
    expect(stored.score).toBeNull();
    expect(stored.answer).toBe("");

    const analytics = await getBehavioralCoachAnalytics({ userId, limit: 10 });
    expect(analytics.summary.totalAttempts).toBe(1);
    expect(analytics.summary.evaluatedAttempts).toBe(0);
    expect(analytics.summary.pendingAttempts).toBe(1);
    expect(analytics.attempts[0].evaluated).toBe(false);
    expect(analytics.attempts[0].question).toBe(started.question);
    expect(analytics.attempts[0].score).toBeNull();
    expect(analytics.pendingAttempts).toHaveLength(1);
  });

  it("lets the user resume and evaluate the same generated question", async () => {
    const userId = "coach-user-resume";
    const practiceId = crypto.randomUUID();
    const created = await BehavioralCoachAttempt.create({
      userId,
      practiceId,
      focus: "general",
      question: "Tell me about a time you took ownership of a failing project task.",
      expectedPoints: [],
      evaluated: false,
      answer: "",
      score: null,
    });

    const resumed = await resumeBehavioralCoachAttempt({
      userId,
      attemptId: String(created._id),
    });
    expect(resumed.practiceId).toBe(practiceId);
    expect(resumed.question).toBe(created.question);
    expect(resumed.evaluated).toBe(false);

    const evaluated = await evaluateBehavioralCoachPractice({
      userId,
      practiceId,
      answer: STAR_ANSWER,
    });
    expect(evaluated.practiceId).toBe(practiceId);
    expect(evaluated.question).toBe(created.question);
    expect(Number.isFinite(evaluated.score)).toBe(true);

    const stored = await BehavioralCoachAttempt.findById(created._id).lean();
    expect(stored.evaluated).toBe(true);
    expect(stored.answer).toContain("Situation:");
    expect(Number.isFinite(stored.score)).toBe(true);

    const analytics = await getBehavioralCoachAnalytics({ userId, limit: 10 });
    expect(analytics.summary.evaluatedAttempts).toBe(1);
    expect(analytics.summary.pendingAttempts).toBe(0);
    expect(analytics.attempts[0].evaluated).toBe(true);
    expect(analytics.attempts[0].score).toBe(evaluated.score);

    await expect(
      resumeBehavioralCoachAttempt({ userId, attemptId: String(created._id) })
    ).rejects.toMatchObject({ code: "ALREADY_EVALUATED" });
  });
});
