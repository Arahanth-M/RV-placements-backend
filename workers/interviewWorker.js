import dotenv from "dotenv";
dotenv.config();

import { Worker } from "bullmq";
import { connectRedis, redisUrl } from "../src/utils/redisClient.js";
import { connectDB } from "../config/db.js";
import { config } from "../config/constants.js";
import { EVALUATE_ANSWER, INTERVIEW_QUEUE } from "../services/queues/jobTypes.js";
import { evaluateAnswer } from "../services/mcp/evaluateAnswer.js";
import {
  generateQuestion,
  inferEvaluationStrategyForRound,
} from "../services/mcp/generateQuestion.js";
import {
  BANK_QUESTION_EVAL_SELECT,
  resolveExpectedPoints,
} from "../services/interviewRubricResolution.js";
import {
  logCodeGradingGuard,
  roundTypeImpliesCodeExecutionInterview,
} from "../services/interviewCodeGradingGuards.js";
import { logInterviewDsaLlmDebug, tailId } from "../services/interviewDebugLog.js";
import {
  getSession,
  generateRoundFeedback as generateRoundFeedbackForRound,
  resolveInterviewMergedCompanyForSession,
  enrichCompanyContextForInterviewSession,
} from "../services/interviewSessionService.js";
import { collectSessionQuestionExclusions } from "../services/interviewQuestionExclusions.js";
import { buildResolvedFieldsForQuestionSlot } from "../utils/interviewQuestionSlotSnapshot.js";
import { generateFinalReport } from "../services/interviewEngine.js";
import { callLLM } from "../services/llmClient.js";
import { getCompanyContext } from "../services/mcp/getCompanyContext.js";
import { getEmbedding } from "../utils/embedding.js";
import { handleEvaluationResult } from "../services/interviewOrchestrator.js";
import {
  assertValidTransition,
  INTERVIEW_STATES,
} from "../services/interviewStateMachine.js";
import {
  clearInterviewProcessing,
  invalidateInterviewDetail,
  invalidateInterviewSummaries,
  invalidateInterviewAnalytics,
  markInterviewProcessing,
} from "../services/interviewCache.js";
import {
  mirrorLegacyAttemptsIntoSlot,
  normalizedQuestionAttempts,
  resolvedQuestionScore,
} from "../utils/interviewQuestionAttempts.js";
import { dedupeTestCases } from "../utils/dedupeTestCases.js";
import InterviewQuestion from "../models/InterviewQuestion.js";
import { normalizeExecutionLanguage } from "../services/codeExecution/executeCode.js";
import {
  capTextForLlmPath,
  compactCompanyContextForPrompt,
  formatCandidateProfileForPrompt,
  mergeCandidateProfile,
  PROMPT_BUDGET,
  trimForPrompt,
} from "../utils/interviewLlmPromptBudget.js";

await connectDB(config.MONGO_URI);
await connectRedis().catch(() => {});

const connection = redisUrl ? { url: redisUrl } : {};
const toClientStatus = (state) =>
  state === INTERVIEW_STATES.INTERVIEW_COMPLETE ? "completed" : "in_progress";
const toClientInterviewStatus = (state) =>
  state === INTERVIEW_STATES.INTERVIEW_COMPLETE ? "COMPLETED" : "IN_PROGRESS";

const toSafeString = (value) =>
  typeof value === "string" && value.trim() ? value.trim() : "";

/** Reserved for tests / future wiring. */
export const interviewWorkerDeps = {
  evaluateAnswer,
  generateQuestion,
  getSession,
};

function syncStoredRoundIndexFromCurrentRound(sess) {
  const rounds = Array.isArray(sess.rounds) ? sess.rounds : [];
  const currentRoundNumber = Number(sess.currentRound) || 1;
  sess.currentRoundIndex = Math.max(0, Math.min(rounds.length - 1, currentRoundNumber - 1));
}

/**
 * Same control flow as routes/interviewRoutes.js POST /submit-answer (heavy path).
 * Returns { httpStatus, body } for the HTTP layer to send after waitUntilFinished.
 */
async function processEvaluateAnswerJob(sessionId, answer, options = {}) {
  const trimmedAnswer = typeof answer === "string" ? answer.trim() : "";
  const codingLanguage = normalizeExecutionLanguage(options?.language);

  // 1) Fetch session
  const session = await getSession(sessionId);
  if (!session) {
    return { httpStatus: 404, body: { error: "Session not found" } };
  }
  if (session.state === INTERVIEW_STATES.INTERVIEW_COMPLETE) {
    return { httpStatus: 400, body: { error: "Interview already completed" } };
  }
  if (!Array.isArray(session.rounds) || session.rounds.length === 0) {
    return { httpStatus: 400, body: { error: "Interview rounds are not initialized" } };
  }

  // 2) Identify current round and current question (currentRound is 1-based; index = round - 1, clamped)
  const currentRoundNumber = Number(session.currentRound) || 1;
  const currentRoundIndex = Math.max(
    0,
    Math.min(session.rounds.length - 1, currentRoundNumber - 1)
  );
  const currentRound = session.rounds[currentRoundIndex];
  if (!currentRound) {
    return { httpStatus: 400, body: { error: "Current round not found" } };
  }

  const currentQuestionIndex = Number(session.currentQuestionIndex) || 0;
  const currentQuestionEntry = currentRound.questions?.[currentQuestionIndex];
  const currentQuestion = currentQuestionEntry?.question || session.currentQuestion;
  if (!currentQuestion) {
    return { httpStatus: 400, body: { error: "Current question not found for this round" } };
  }

  const existingSlot = currentRound.questions?.[currentQuestionIndex];
  let mirroredLegacy = false;
  if (existingSlot) {
    mirroredLegacy = mirrorLegacyAttemptsIntoSlot(existingSlot);
  }
  if (
    existingSlot &&
    typeof existingSlot.answer === "string" &&
    existingSlot.answer.trim() !== ""
  ) {
    if (mirroredLegacy) {
      session.markModified("rounds");
      await session.save();
    }
    console.log(
      "[interviewWorker] idempotent skip — answer already exists for current question slot",
      {
        sessionId,
        currentQuestionIndex,
      }
    );
    return {
      httpStatus: 200,
      body: {
        question: session.currentQuestion,
        feedback: existingSlot.feedback || "",
        score: existingSlot.score ?? null,
        status: toClientStatus(session.state),
        interviewStatus: toClientInterviewStatus(session.state),
        roundStatus: session.roundStatus,
        currentRound: session.currentRound,
        currentQuestionIndex: session.currentQuestionIndex,
      },
    };
  }

  // Company context for MCP tools
  const companyData = (await resolveInterviewMergedCompanyForSession(session)) ?? null;
  const companyContext = enrichCompanyContextForInterviewSession(
    session,
    await getCompanyContext(companyData || {}, { role: session.role }),
    companyData
  );

  const questionSlot = currentRound.questions[currentQuestionIndex];

  // 3) Pre-evaluation LLM reasoning — skipped for DSA / coding-style rounds and MCQ (deterministic grading).
  const isMcqQuestion =
    toSafeString(questionSlot?.evaluationStrategy).toLowerCase() === "mcq_exact" ||
    Boolean(questionSlot?.resolvedMcqMetadata);
  const suppressInterviewLlm =
    roundTypeImpliesCodeExecutionInterview(currentRound.type) || isMcqQuestion;
  logInterviewDsaLlmDebug("submit_answer_pre_eval", {
    sessionIdTail: tailId(sessionId),
    roundNumber: currentRound.roundNumber ?? currentRoundNumber,
    roundTypeStored: currentRound.type ?? null,
    impliesCodeExecutionInterviewRound: suppressInterviewLlm,
    willCallPreEvalReasoningLlm: !suppressInterviewLlm,
    currentQuestionIndex,
  });
  const questionSource =
    toSafeString(questionSlot?.sourceType) ||
    (toSafeString(questionSlot?.questionId) ? "retrieved" : "generated");
  const isLlmGeneratedQuestion = questionSource === "generated";

  let llmReasoning = "";
  if (!suppressInterviewLlm && !isLlmGeneratedQuestion) {
    // Prompt-only trims — full trimmedAnswer is still persisted to the session below.
    const isCodeAnswer =
      roundTypeImpliesCodeExecutionInterview(currentRound.type) ||
      toSafeString(questionSlot?.evaluationStrategy).toLowerCase() === "code_execution";
    const promptAnswer = trimForPrompt(
      capTextForLlmPath(trimmedAnswer, { isCode: isCodeAnswer }),
      PROMPT_BUDGET.answer
    );
    const promptQuestion = trimForPrompt(currentQuestion, PROMPT_BUDGET.question);
    const promptCompany = compactCompanyContextForPrompt(companyContext);
    const reasoningMessages = [
      {
        role: "system",
        content: "Return reasoning text only. Do not provide score or control-flow decisions.",
      },
      {
        role: "user",
        content: `Question: ${promptQuestion}
Candidate answer: ${promptAnswer}
Round type: ${currentRound.type}
Difficulty: ${currentRound.difficulty}
Company context: ${JSON.stringify(promptCompany)}

Give brief reasoning on answer quality, technical correctness, clarity, and gaps.`,
      },
    ];
    try {
      llmReasoning = await callLLM(reasoningMessages, { tier: "paid" });
    } catch (error) {
      // Keep submit-answer resilient even if provider/network has transient issues.
      console.warn(
        "⚠️ LLM reasoning call failed, continuing with fallback reasoning:",
        error?.message || error
      );
      llmReasoning = "";
    }
  }

  const stateBeforeEval = session.state;

  assertValidTransition(session.state, INTERVIEW_STATES.EVALUATING);
  session.state = INTERVIEW_STATES.EVALUATING;
  console.log("State → EVALUATING");
  await session.save();

  const questionObj = currentRound.questions[currentQuestionIndex];
  mirrorLegacyAttemptsIntoSlot(questionObj);
  if (normalizedQuestionAttempts(questionObj).length >= 2) {
    session.state = stateBeforeEval;
    await session.save();
    return {
      httpStatus: 400,
      body: {
        error: "Maximum submission attempts reached for this question (initial answer plus one reattempt).",
      },
    };
  }

  const questionIdHint = String(questionObj?.questionId || "").trim();
  const questionTextHint = String(currentQuestion || "").trim();
  const resolvedSlotCases = Array.isArray(questionObj?.resolvedCodeTestCases)
    ? questionObj.resolvedCodeTestCases
    : [];
  const resolvedSlotMeta =
    questionObj?.resolvedDsaMetadata && typeof questionObj.resolvedDsaMetadata === "object"
      ? questionObj.resolvedDsaMetadata
      : null;

  let questionMetadataDoc = null;
  if (questionIdHint) {
    questionMetadataDoc = await InterviewQuestion.findOne({ questionId: questionIdHint })
      .select(BANK_QUESTION_EVAL_SELECT)
      .lean();
  }
  if (!questionMetadataDoc && questionTextHint) {
    questionMetadataDoc = await InterviewQuestion.findOne({ question: questionTextHint })
      .select(BANK_QUESTION_EVAL_SELECT)
      .lean();
  }

  const resolvedExpectedPoints = resolveExpectedPoints({
    slotPoints: questionObj?.expectedPoints,
    bankRubric: questionMetadataDoc?.rubric,
    roundType: questionMetadataDoc?.roundType || currentRound.type,
    expectedAnswerMode: questionObj?.expectedAnswerMode,
  });
  if (resolvedExpectedPoints.length > 0) {
    questionObj.expectedPoints = resolvedExpectedPoints;
    try {
      let didGenerateEmbeddings = false;
      for (const point of resolvedExpectedPoints) {
        if (!point.embedding || point.embedding.length === 0) {
          point.embedding = await getEmbedding(point.text);
          didGenerateEmbeddings = true;
        }
      }
      if (didGenerateEmbeddings) {
        session.markModified("rounds");
        await session.save();
      }
    } catch (embedError) {
      console.warn(
        "⚠️ rubric embedding precompute failed, continuing with token-overlap grading:",
        embedError?.message || embedError
      );
    }
  }

  // 4) MCP evaluateAnswer
  let evaluation;
  try {

    const fromBankCases = Array.isArray(questionMetadataDoc?.testCases)
      ? questionMetadataDoc.testCases
      : [];
    const executionTestCases = dedupeTestCases(
      resolvedSlotCases.length > 0 ? resolvedSlotCases : fromBankCases
    );

    const functionSignature =
      (resolvedSlotCases.length > 0 && String(resolvedSlotMeta?.functionSignature || "").trim()) ||
      String(questionMetadataDoc?.dsaMetadata?.functionSignature || "").trim() ||
      String(questionObj?.functionSignature || "").trim();

    const sqlMetadata = questionMetadataDoc?.sqlMetadata || null;

    const slotEvalStrategy =
      typeof questionObj?.evaluationStrategy === "string" ? questionObj.evaluationStrategy.trim() : "";
    const bankEvalStrategy =
      typeof questionMetadataDoc?.evaluationStrategy === "string"
        ? questionMetadataDoc.evaluationStrategy.trim()
        : "";
    const bankRoundTypeLabel = String(questionMetadataDoc?.roundType || "").toUpperCase();
    const isBankSqlTheoreticalRound = bankRoundTypeLabel === "SQL";
    const bankRoundTypeIsDsa =
      questionMetadataDoc &&
      String(questionMetadataDoc.roundType || "").toUpperCase() === "DSA";

    const hasTests = executionTestCases.length > 0;

    let effectiveEvaluationStrategy = slotEvalStrategy || bankEvalStrategy || "";

    if (
      slotEvalStrategy === "mcq_exact" ||
      Boolean(questionObj?.resolvedMcqMetadata)
    ) {
      effectiveEvaluationStrategy = "mcq_exact";
    } else if (hasTests && !isBankSqlTheoreticalRound && bankEvalStrategy !== "sql_execution") {
      effectiveEvaluationStrategy = "code_execution";
    } else if (
      roundTypeImpliesCodeExecutionInterview(currentRound.type) &&
      bankEvalStrategy !== "sql_execution" &&
      !isBankSqlTheoreticalRound
    ) {
      effectiveEvaluationStrategy = "code_execution";
    } else if (bankRoundTypeIsDsa && bankEvalStrategy !== "sql_execution") {
      effectiveEvaluationStrategy = "code_execution";
    } else if (
      !effectiveEvaluationStrategy &&
      (bankEvalStrategy === "rubric_llm" ||
        bankEvalStrategy === "behavioral_llm" ||
        resolvedExpectedPoints.length > 0)
    ) {
      effectiveEvaluationStrategy = bankEvalStrategy || "rubric_llm";
    }

    if (effectiveEvaluationStrategy === "code_execution" && !hasTests) {
      logCodeGradingGuard("evaluate_code_missing_tests", {
        sessionId,
        questionId: questionIdHint || questionMetadataDoc?.questionId || "",
        usedResolvedSlot: resolvedSlotCases.length > 0,
        roundType: currentRound.type,
      });
    }

    if (suppressInterviewLlm && effectiveEvaluationStrategy !== "code_execution") {
      logInterviewDsaLlmDebug("coding_style_round_using_non_code_evaluator", {
        sessionIdTail: tailId(sessionId),
        roundTypeStored: currentRound.type ?? null,
        effectiveEvaluationStrategy,
        slotEvalStrategy,
        bankEvalStrategy,
        bankRoundTypeLabel,
        hasTests,
        isBankSqlTheoreticalRound,
        questionIdTail: tailId(questionIdHint || questionMetadataDoc?.questionId || ""),
        hint: "Per-question feedback can follow rubric/LLM. Check bank evaluationStrategy, SQL flags, and resolved testcases on the session slot.",
      });
    }

    evaluation = await evaluateAnswer({
      answer: trimmedAnswer,
      question: currentQuestion,
      companyContext,
      llmReasoning,
      suppressLlm: suppressInterviewLlm,
      expectedPoints: resolvedExpectedPoints,
      evaluationStrategy: effectiveEvaluationStrategy,
      questionSource,
      language: codingLanguage,
      testCases: executionTestCases,
      functionSignature,
      mcqMetadata: questionObj?.resolvedMcqMetadata || null,
      metadata: {
        testCases: executionTestCases,
        functionSignature,
        sqlMetadata,
        questionId: questionIdHint || questionMetadataDoc?.questionId || "",
        questionSource,
        mcqMetadata: questionObj?.resolvedMcqMetadata || null,
      },
    });
    logInterviewDsaLlmDebug("submit_answer_evaluated", {
      sessionIdTail: tailId(sessionId),
      roundNumber: currentRound.roundNumber ?? currentRoundNumber,
      roundTypeStored: currentRound.type ?? null,
      impliesCodeExecutionInterviewRound: suppressInterviewLlm,
      evaluationStrategy: effectiveEvaluationStrategy,
      suppressLlmPassedToEvaluator: suppressInterviewLlm,
      testcaseCount: executionTestCases.length,
      questionIdTail: tailId(questionIdHint || questionMetadataDoc?.questionId || ""),
      score: evaluation?.score ?? null,
      verdict: evaluation?.verdict ?? null,
      evalType: evaluation?.type ?? null,
    });
    if (effectiveEvaluationStrategy === "code_execution") {
      console.log("[interviewWorker] code-eval payload summary", {
        sessionId,
        questionId: questionIdHint || questionMetadataDoc?.questionId || "",
        testcaseCount: executionTestCases.length,
        functionSignature: functionSignature || "",
        finalScore: evaluation?.score,
        verdict: evaluation?.verdict,
        usedResolvedSlot: resolvedSlotCases.length > 0,
      });
    }
  } catch (error) {
    console.warn("⚠️ evaluateAnswer failed, using rubric-aware fallback:", error?.message || error);
    try {
      evaluation = await evaluateAnswer({
        answer: trimmedAnswer,
        question: currentQuestion,
        companyContext,
        llmReasoning: "",
        suppressLlm: true,
        expectedPoints: resolvedExpectedPoints,
        evaluationStrategy: "rubric_llm",
        questionSource,
        metadata: {
          questionId: questionIdHint || questionMetadataDoc?.questionId || "",
          questionSource,
        },
      });
    } catch (fallbackError) {
      console.warn(
        "⚠️ rubric-aware fallback also failed:",
        fallbackError?.message || fallbackError
      );
      const missingRubricPoints = resolvedExpectedPoints
        .map((point) => String(point?.text || "").trim())
        .filter(Boolean);
      const mustHave = resolvedExpectedPoints
        .filter((point) => String(point?.importance || "mustHave") === "mustHave")
        .map((point) => String(point?.text || "").trim())
        .filter(Boolean);
      const summarizeLabel = (text, maxWords = 9) => {
        const words = String(text || "")
          .trim()
          .split(/\s+/)
          .filter(Boolean);
        if (!words.length) return "";
        return words.length <= maxWords ? words.join(" ") : words.slice(0, maxWords).join(" ");
      };
      const expectedLabels = (mustHave.length ? mustHave : missingRubricPoints)
        .slice(0, 3)
        .map((item) => summarizeLabel(item))
        .filter(Boolean)
        .join("; ");
      const missingLabels = missingRubricPoints
        .slice(0, 3)
        .map((item) => summarizeLabel(item))
        .filter(Boolean)
        .join("; ");

      evaluation = {
        score: 4,
        type: "general",
        feedback: [
          "Score: 4/10",
          expectedLabels
            ? `Expected answer: A strong answer should cover: ${expectedLabels}.`
            : "Expected answer: Provide a complete answer that directly addresses the question.",
          missingLabels
            ? `How close your answer was: These rubric points were not clearly covered: ${missingLabels}.`
            : "How close your answer was: Automated scoring was unavailable, so this is a conservative score.",
          missingLabels
            ? `What to improve: Address: ${summarizeLabel(missingRubricPoints[0], 8)}.`
            : "What to improve: Retry with a more structured answer tied directly to the question.",
        ].join("\n\n"),
        verdict: "partial",
        evaluationTrace: {
          scoringVersion: "fallback-rubric",
          questionType: "general",
          expectedAnswerMode: "conceptual",
          verdict: "partial",
          confidence: 0.35,
          relevance: 0.4,
          coverage: 0,
          correctness: 0.4,
          communication: 0.4,
          matchedRubricPoints: [],
          missingRubricPoints,
          criticalMisses: mustHave,
          subscores: {},
        },
      };
    }
  }

  const evaluationResult = {
    score: evaluation.score,
    feedback: evaluation.feedback,
  };
  const decision = await handleEvaluationResult(session, evaluationResult);
  if (!decision || !decision.action) {
    throw new Error("Invalid orchestrator decision");
  }
  console.log("Orchestrator Decision:", decision);

  // Rolling profile for later LLM prompts (full Q/A still stored on the question slot).
  session.candidateProfile = mergeCandidateProfile(session.candidateProfile, {
    roundType: currentRound.type,
    roundAbout: currentRound.about,
    score: evaluation.score,
    evaluationTrace: evaluation.evaluationTrace,
    feedback: evaluation.feedback,
  });
  session.markModified("candidateProfile");

  /** When set, next question was validated before persisting the current answer (fail-closed DSA). */
  let pendingNextQuestion = null;

  if (decision.action === "NEXT_QUESTION") {
    assertValidTransition(session.state, INTERVIEW_STATES.ROUND_ACTIVE);
    session.state = INTERVIEW_STATES.ROUND_ACTIVE;
    await session.save();
    console.log("State → ROUND_ACTIVE");

    const recentScores = (Array.isArray(currentRound.questions) ? currentRound.questions : [])
      .slice(0, currentQuestionIndex)
      .map((item) => Number(item?.score))
      .filter((value) => Number.isFinite(value))
      .concat(Number.isFinite(Number(evaluation.score)) ? [Number(evaluation.score)] : [])
      .slice(-2);

    const sessionExclusions = collectSessionQuestionExclusions(session);

    // Prompt-only caps — full answer remains on the question slot below.
    const promptPreviousAnswer = trimForPrompt(
      capTextForLlmPath(trimmedAnswer, {
        isCode: roundTypeImpliesCodeExecutionInterview(currentRound.type),
      }),
      PROMPT_BUDGET.answer
    );

    const gen = await generateQuestion({
      userId: String(session.userId || ""),
      companyContext,
      roundType: currentRound.type,
      roundAbout: currentRound.about,
      roundFocus: String(currentRound.focus || "").trim(),
      difficulty: currentRound.difficulty,
      roundQuestionCount: currentRound.questionCount,
      previousQuestion: trimForPrompt(currentQuestion, PROMPT_BUDGET.question),
      previousAnswer: promptPreviousAnswer,
      previousFeedback: trimForPrompt(evaluation.feedback, PROMPT_BUDGET.feedback),
      previousScore: evaluation.score,
      previousEvaluation: {
        confidence: evaluation?.evaluationTrace?.confidence,
        criticalMisses: evaluation?.evaluationTrace?.criticalMisses || [],
        missingRubricPoints: evaluation?.evaluationTrace?.missingRubricPoints || [],
        recentScores,
      },
      // Prefer rolling profile over replaying full Q/A history into the prompt.
      roundHistory: [],
      candidateProfile: formatCandidateProfileForPrompt(session.candidateProfile),
      placementVisitType: session.placementVisitType,
      placementCluster: session.placementCluster,
      placementYear: session.placementYear,
      mergePlacementByType: session.mergePlacementByType === true,
      excludedQuestionIds: sessionExclusions.excludedQuestionIds,
      excludedQuestionTexts: sessionExclusions.excludedQuestionTexts,
      questionSlotIndex: currentQuestionIndex + 1,
    });

    if (gen.generationError) {
      session.state = stateBeforeEval;
      await session.save();
      return {
        httpStatus: 503,
        body: {
          error: gen.generationError.message,
          code: gen.generationError.code,
        },
      };
    }

    let {
      question,
      questionUrl,
      expectedPoints,
      expectedAnswerMode,
      questionId,
      evaluationStrategy,
      supportedCodingLanguages,
      resolvedCodeTestCases,
      resolvedDsaMetadata,
      resolvedTopics,
      resolvedSubtopics,
      resolvedCompanyTags,
      resolvedComplexity,
      resolvedMcqMetadata,
    } = gen;

    if (!question || !String(question).trim()) {
      if (inferEvaluationStrategyForRound(currentRound.type, "") === "code_execution") {
        session.state = stateBeforeEval;
        await session.save();
        return {
          httpStatus: 503,
          body: {
            error: "Could not load the next coding question. Please try again.",
            code: "EMPTY_QUESTION",
          },
        };
      }
      question = `Let's go deeper — how would you refine or extend your approach for this ${currentRound.type || "technical"} question?`;
      expectedPoints = [];
      expectedAnswerMode = "conceptual";
      questionId = "";
      evaluationStrategy = "";
      questionUrl = "";
    }

    pendingNextQuestion = {
      question,
      questionUrl,
      expectedPoints,
      expectedAnswerMode,
      questionId,
      evaluationStrategy,
      supportedCodingLanguages,
      resolvedCodeTestCases,
      resolvedDsaMetadata,
      resolvedTopics,
      resolvedSubtopics,
      resolvedCompanyTags,
      resolvedComplexity,
      resolvedMcqMetadata,
    };
  }

  // 5) Save answer + score + feedback
  if (!Array.isArray(currentRound.questions)) {
    currentRound.questions = [];
  }
  if (!currentRound.questions[currentQuestionIndex]) {
    currentRound.questions[currentQuestionIndex] = {
      question: currentQuestion,
      questionId: currentQuestionEntry?.questionId,
      sourceType: currentQuestionEntry?.questionId ? "retrieved" : "generated",
      evaluationStrategy: currentQuestionEntry?.evaluationStrategy,
      supportedCodingLanguages: Array.isArray(currentQuestionEntry?.supportedCodingLanguages)
        ? currentQuestionEntry.supportedCodingLanguages
        : undefined,
      answer: "",
      score: null,
      feedback: "",
      evaluationTrace: null,
      attempts: [],
      expectedPoints: Array.isArray(currentQuestionEntry?.expectedPoints)
        ? currentQuestionEntry.expectedPoints
        : [],
    };
  }
  currentRound.questions[currentQuestionIndex].answer = trimmedAnswer;
  currentRound.questions[currentQuestionIndex].score = evaluation.score;
  currentRound.questions[currentQuestionIndex].feedback = evaluation.feedback;
  currentRound.questions[currentQuestionIndex].evaluationTrace = evaluation.evaluationTrace || null;

  if (!Array.isArray(currentRound.questions[currentQuestionIndex].attempts)) {
    currentRound.questions[currentQuestionIndex].attempts = [];
  }
  currentRound.questions[currentQuestionIndex].attempts.push({
    answer: trimmedAnswer,
    score: evaluation.score,
    feedback: evaluation.feedback,
    evaluationTrace: evaluation.evaluationTrace || null,
  });

  // 6) Increment currentQuestionIndex
  const nextQuestionIndex = currentQuestionIndex + 1;
  session.currentQuestionIndex = nextQuestionIndex;
  session.roundStatus = "IN_PROGRESS";
  currentRound.status = "IN_PROGRESS";

  // 7) Next question slot (metadata snapshot from bank at creation)
  if (decision.action === "NEXT_QUESTION") {
    if (!pendingNextQuestion) {
      throw new Error("pendingNextQuestion missing after NEXT_QUESTION decision");
    }
    const {
      question,
      questionUrl,
      expectedPoints,
      expectedAnswerMode,
      questionId,
      evaluationStrategy,
      supportedCodingLanguages,
      resolvedCodeTestCases,
      resolvedDsaMetadata,
      resolvedTopics,
      resolvedSubtopics,
      resolvedCompanyTags,
      resolvedComplexity,
      resolvedMcqMetadata,
    } = pendingNextQuestion;

    const nextExpectedPointsStored = (Array.isArray(expectedPoints) ? expectedPoints : []).map(
      (p) => ({
        text: p?.text || "",
        category: p?.category || "coverage",
        importance: p?.importance || "mustHave",
        expectedAnswerMode: p?.expectedAnswerMode || expectedAnswerMode || "conceptual",
        embedding: Array.isArray(p?.embedding) ? p.embedding : [],
      })
    );

    const resolvedSlotPayload = buildResolvedFieldsForQuestionSlot({
      resolvedCodeTestCases,
      resolvedDsaMetadata,
      resolvedMcqMetadata,
      resolvedTopics,
      resolvedSubtopics,
      resolvedCompanyTags,
      resolvedComplexity,
    });

    if (!currentRound.questions[nextQuestionIndex]) {
      currentRound.questions[nextQuestionIndex] = {
        question,
        questionUrl: typeof questionUrl === "string" ? questionUrl.trim() : "",
        questionId: questionId || undefined,
        supportedCodingLanguages: Array.isArray(supportedCodingLanguages)
          ? supportedCodingLanguages
          : undefined,
        evaluationStrategy: evaluationStrategy || undefined,
        expectedAnswerMode: expectedAnswerMode || undefined,
        sourceType: questionId ? "retrieved" : "generated",
        previewRunCount: 0,
        answer: "",
        score: null,
        feedback: "",
        evaluationTrace: null,
        expectedPoints: nextExpectedPointsStored,
        ...resolvedSlotPayload,
      };
    } else {
      currentRound.questions[nextQuestionIndex].question = question;
      currentRound.questions[nextQuestionIndex].questionUrl =
        typeof questionUrl === "string" ? questionUrl.trim() : "";
      currentRound.questions[nextQuestionIndex].questionId = questionId || undefined;
      currentRound.questions[nextQuestionIndex].supportedCodingLanguages = Array.isArray(
        supportedCodingLanguages
      )
        ? supportedCodingLanguages
        : undefined;
      currentRound.questions[nextQuestionIndex].evaluationStrategy =
        evaluationStrategy || undefined;
      currentRound.questions[nextQuestionIndex].expectedAnswerMode =
        expectedAnswerMode || undefined;
      currentRound.questions[nextQuestionIndex].sourceType = questionId
        ? "retrieved"
        : "generated";
      currentRound.questions[nextQuestionIndex].previewRunCount = 0;
      currentRound.questions[nextQuestionIndex].answer = "";
      currentRound.questions[nextQuestionIndex].score = null;
      currentRound.questions[nextQuestionIndex].feedback = "";
      currentRound.questions[nextQuestionIndex].evaluationTrace = null;
      currentRound.questions[nextQuestionIndex].expectedPoints = nextExpectedPointsStored;
      if (resolvedSlotPayload.resolvedCodeTestCases) {
        currentRound.questions[nextQuestionIndex].resolvedCodeTestCases =
          resolvedSlotPayload.resolvedCodeTestCases;
      } else {
        currentRound.questions[nextQuestionIndex].resolvedCodeTestCases = undefined;
      }
      if (resolvedSlotPayload.resolvedDsaMetadata) {
        currentRound.questions[nextQuestionIndex].resolvedDsaMetadata =
          resolvedSlotPayload.resolvedDsaMetadata;
      } else {
        currentRound.questions[nextQuestionIndex].resolvedDsaMetadata = undefined;
      }
      if (resolvedSlotPayload.resolvedTopics) {
        currentRound.questions[nextQuestionIndex].resolvedTopics = resolvedSlotPayload.resolvedTopics;
      } else {
        currentRound.questions[nextQuestionIndex].resolvedTopics = undefined;
      }
      if (resolvedSlotPayload.resolvedSubtopics) {
        currentRound.questions[nextQuestionIndex].resolvedSubtopics =
          resolvedSlotPayload.resolvedSubtopics;
      } else {
        currentRound.questions[nextQuestionIndex].resolvedSubtopics = undefined;
      }
      if (resolvedSlotPayload.resolvedCompanyTags) {
        currentRound.questions[nextQuestionIndex].resolvedCompanyTags =
          resolvedSlotPayload.resolvedCompanyTags;
      } else {
        currentRound.questions[nextQuestionIndex].resolvedCompanyTags = undefined;
      }
      if (resolvedSlotPayload.resolvedComplexity) {
        currentRound.questions[nextQuestionIndex].resolvedComplexity =
          resolvedSlotPayload.resolvedComplexity;
      } else {
        currentRound.questions[nextQuestionIndex].resolvedComplexity = undefined;
      }
      if (resolvedSlotPayload.resolvedMcqMetadata) {
        currentRound.questions[nextQuestionIndex].resolvedMcqMetadata =
          resolvedSlotPayload.resolvedMcqMetadata;
      } else {
        currentRound.questions[nextQuestionIndex].resolvedMcqMetadata = undefined;
      }
      currentRound.questions[nextQuestionIndex].expectedAnswerMode =
        expectedAnswerMode || undefined;
    }

    session.currentQuestion = question;
    syncStoredRoundIndexFromCurrentRound(session);
    session.markModified("rounds");
    session.markModified("currentQuestion");
    session.markModified("currentQuestionIndex");
    session.markModified("roundStatus");
    session.markModified("state");
    session.markModified("currentRoundIndex");
    session.markModified("candidateProfile");
    await session.save();

    console.info("[interviewWorker] saved next question", {
      sessionTail: String(sessionId).slice(-8),
      currentQuestionIndex: session.currentQuestionIndex,
      nextQuestionLen: String(question || "").length,
    });
    console.log("Final Session State:", session.state);

    return {
      httpStatus: 200,
      body: {
        question,
        questionUrl: typeof questionUrl === "string" ? questionUrl.trim() : "",
        feedback: evaluation.feedback,
        score: evaluation.score,
        status: toClientStatus(session.state),
        interviewStatus: toClientInterviewStatus(session.state),
        roundStatus: session.roundStatus,
        currentRound: session.currentRound,
        currentQuestionIndex: session.currentQuestionIndex,
        roundType: currentRound.type ?? null,
      },
    };
  }

  // 8) Round completed -> persist completion, then generate round feedback
  currentRound.status = "COMPLETED";
  session.roundStatus = "COMPLETED";
  session.currentQuestion = null;
  syncStoredRoundIndexFromCurrentRound(session);
  session.markModified("rounds");
  session.markModified("currentQuestion");
  session.markModified("currentQuestionIndex");
  session.markModified("roundStatus");
  session.markModified("state");
  session.markModified("currentRoundIndex");
  session.markModified("candidateProfile");
  await session.save();

  logInterviewDsaLlmDebug("submit_answer_round_complete_generate_feedback", {
    sessionIdTail: tailId(sessionId),
    roundNumber: currentRound.roundNumber,
    roundTypeStored: currentRound.type ?? null,
    impliesCodeExecutionInterviewRound: roundTypeImpliesCodeExecutionInterview(currentRound.type),
  });
  const roundFeedback = await generateRoundFeedbackForRound(sessionId, currentRound.roundNumber);
  logInterviewDsaLlmDebug("submit_answer_round_feedback_returned", {
    sessionIdTail: tailId(sessionId),
    roundNumber: currentRound.roundNumber,
    roundTypeStored: currentRound.type ?? null,
    hasDsaRoundStats: Boolean(roundFeedback?.dsaRoundStats),
    strengthsLen: Array.isArray(roundFeedback?.strengths) ? roundFeedback.strengths.length : 0,
    weaknessesLen: Array.isArray(roundFeedback?.weaknesses) ? roundFeedback.weaknesses.length : 0,
    summaryLen: typeof roundFeedback?.summary === "string" ? roundFeedback.summary.length : 0,
  });

  // Reload to avoid version conflicts after the service saves the same document.
  const refreshedSession = await getSession(sessionId);
  if (!refreshedSession) {
    return { httpStatus: 404, body: { error: "Session not found" } };
  }

  const refreshedCurrentRoundNumber = Number(refreshedSession.currentRound) || 1;
  const refreshedRoundIndex = Math.max(
    0,
    Math.min(refreshedSession.rounds.length - 1, refreshedCurrentRoundNumber - 1)
  );
  const refreshedRound = refreshedSession.rounds[refreshedRoundIndex];
  const answeredScores = (refreshedRound?.questions || [])
    .map((item) => resolvedQuestionScore(item))
    .filter((value) => value != null && Number.isFinite(value));
  const roundAverageScore =
    answeredScores.length > 0
      ? Math.round(
          (answeredScores.reduce((sum, value) => sum + value, 0) / answeredScores.length) * 10
        ) / 10
      : 0;

  refreshedRound.feedback = {
    ...roundFeedback,
    score: roundAverageScore,
  };

  if (decision.action === "NEXT_ROUND") {
    assertValidTransition(refreshedSession.state, INTERVIEW_STATES.ROUND_COMPLETE);
    refreshedSession.state = INTERVIEW_STATES.ROUND_COMPLETE;
    await refreshedSession.save();
    console.log("State → ROUND_COMPLETE");

    // This worker does not initialize the next round question.
    // If/when a next round has already been initialized on this session, move to ROUND_ACTIVE.
    if (refreshedSession.currentQuestion) {
      assertValidTransition(refreshedSession.state, INTERVIEW_STATES.ROUND_ACTIVE);
      refreshedSession.state = INTERVIEW_STATES.ROUND_ACTIVE;
      await refreshedSession.save();
      console.log("State → ROUND_ACTIVE (new round)");
    }
  }

  if (decision.action === "INTERVIEW_COMPLETE") {
    assertValidTransition(refreshedSession.state, INTERVIEW_STATES.ROUND_COMPLETE);
    refreshedSession.state = INTERVIEW_STATES.ROUND_COMPLETE;
    await refreshedSession.save();
    console.log("State → ROUND_COMPLETE");

    assertValidTransition(refreshedSession.state, INTERVIEW_STATES.INTERVIEW_COMPLETE);
    refreshedSession.state = INTERVIEW_STATES.INTERVIEW_COMPLETE;
    await refreshedSession.save();
    console.log("State → INTERVIEW_COMPLETE");

    try {
      refreshedSession.finalReport = await generateFinalReport(refreshedSession);
      console.log(`✅ [interviewWorker] Final report generated for session ${sessionId}`);
    } catch (reportError) {
      console.error(`❌ [interviewWorker] Final report generation failed for session ${sessionId}:`, reportError?.message || reportError);
      const sessionScores = (refreshedSession.rounds || [])
        .flatMap((r) => (Array.isArray(r?.questions) ? r.questions : []))
        .map((q) => resolvedQuestionScore(q))
        .filter((v) => v != null && Number.isFinite(v));
      const sessionAvgOverall =
        sessionScores.length > 0
          ? Math.round(
              (sessionScores.reduce((sum, v) => sum + v, 0) / sessionScores.length) * 10
            ) / 10
          : roundAverageScore;
      // Fallback with minimal info so we don't save a completely null report if possible
      const fallbackReadiness = Math.max(
        0,
        Math.min(100, Math.round(sessionAvgOverall * 10))
      );
      refreshedSession.finalReport = {
        overallScore: sessionAvgOverall,
        readinessScore: fallbackReadiness,
        readinessLabel:
          sessionAvgOverall > 8
            ? "Ready"
            : sessionAvgOverall >= 6
              ? "Needs improvement"
              : "Not ready",
        verdict:
          sessionAvgOverall > 8
            ? "ready"
            : sessionAvgOverall >= 6
              ? "needs_improvement"
              : "not_ready",
        summaryFeedback: "Your interview is complete. Feedback is being generated and will be available in your history shortly.",
        summary: "Interview complete.",
      };
    }
  }

  syncStoredRoundIndexFromCurrentRound(refreshedSession);
  refreshedSession.markModified("rounds");
  refreshedSession.markModified("currentQuestion");
  refreshedSession.markModified("state");
  refreshedSession.markModified("finalReport");
  refreshedSession.markModified("currentRoundIndex");
  refreshedSession.markModified("roundStatus");
  await refreshedSession.save();
  session.state = refreshedSession.state;
  console.log("Final Session State:", session.state);

  return {
    httpStatus: 200,
    body: {
      question: null,
      feedback: evaluation.feedback,
      score: evaluation.score,
      status: toClientStatus(refreshedSession.state),
      interviewStatus: toClientInterviewStatus(refreshedSession.state),
      roundStatus: refreshedSession.roundStatus,
      currentRound: refreshedSession.currentRound,
      currentQuestionIndex: refreshedSession.currentQuestionIndex,
      roundType: refreshedRound?.type ?? null,
      roundCompleted: true,
      roundFeedback: refreshedRound.feedback || {},
      nextRoundAvailable: decision.action === "NEXT_ROUND",
      report:
        decision.action === "INTERVIEW_COMPLETE"
          ? refreshedSession.finalReport || null
          : null,
    },
  };
}

const processor = async (job) => {
  console.log("[interviewWorker] job received", {
    id: job.id,
    name: job.name,
    data: job.data,
    attemptsMade: job.attemptsMade,
  });

  if (job.name === EVALUATE_ANSWER) {
    const { sessionId, answer, language } = job.data || {};
    await markInterviewProcessing(sessionId);
    try {
      const result = await processEvaluateAnswerJob(sessionId, answer, { language });
      return result;
    } finally {
      await clearInterviewProcessing(sessionId);
      await invalidateInterviewDetail(sessionId);
      try {
        const latest = await getSession(sessionId);
        if (latest?.userId) {
          await Promise.all([
            invalidateInterviewSummaries(latest.userId),
            invalidateInterviewAnalytics(latest.userId),
          ]);
        }
      } catch (err) {
        console.warn("[interviewWorker] cache invalidation after job failed:", err?.message || err);
      }
    }
  }

  if (job.name && job.name !== EVALUATE_ANSWER) {
    console.warn(
      "[interviewWorker] unexpected job name (handler not implemented):",
      job.name,
      "expected:",
      EVALUATE_ANSWER
    );
  }
};

const WORKER_COUNT = 2;
const WORKER_CONCURRENCY = 10;

function attachWorkerListeners(worker, index) {
  const workerLabel = `interviewWorker#${index + 1}`;

  worker.on("completed", (job) => {
    console.log(`[${workerLabel}] completed`, { id: job.id, name: job.name });
  });

  worker.on("failed", (job, err) => {
    console.error(`[${workerLabel}] failed`, {
      id: job?.id,
      name: job?.name,
      attemptsMade: job?.attemptsMade,
      error: err?.message || err,
      stack: err?.stack,
    });
  });

  worker.on("error", (err) => {
    console.error(`[${workerLabel}] worker error:`, err?.message || err, err?.stack);
  });

  worker.on("stalled", (jobId) => {
    console.warn(`[${workerLabel}] stalled job:`, jobId);
  });
}

export const interviewWorkers = Array.from({ length: WORKER_COUNT }, (_, index) => {
  const worker = new Worker(INTERVIEW_QUEUE, processor, {
    connection,
    concurrency: WORKER_CONCURRENCY,
  });
  attachWorkerListeners(worker, index);
  return worker;
});

// Backward-compatible export for modules expecting a single worker instance.
export const interviewWorker = interviewWorkers[0];
