/**
 * Estimates before/after *input* token usage for AI mock interview LLM paths.
 *
 * Usage:
 *   node scripts/estimateInterviewInputTokens.js
 *
 * Uses ~4 chars/token. Numbers are scenario estimates for comparison, not billed usage.
 */

import {
  buildTranscriptForPrompt,
  compactCompanyContextForFinalPrompt,
  compactCompanyContextForPrompt,
  estimateTokensFromChars,
  formatCandidateProfileForPrompt,
  mergeCandidateProfile,
  PROMPT_BUDGET,
  trimForPrompt,
  capTextForLlmPath,
} from "../utils/interviewLlmPromptBudget.js";

const CHARS_PER_TOKEN = 4;

const fatCompany = {
  name: "Example Corp",
  companyName: "Example Corp",
  role: "SDE Intern",
  domain: "Fintech",
  techStack: ["Java", "React", "SQL", "AWS", "Kafka", "Redis"],
  interviewFocus: ["DSA", "System Design", "Behavioral"],
  skills: Array.from({ length: 40 }, (_, i) => `skill-${i}`),
  mustDoTopics: Array.from({ length: 30 }, (_, i) => `topic-${i}`),
  rounds: Array.from({ length: 8 }, (_, i) => ({ name: `Round ${i + 1}`, type: "DSA" })),
  interviewQuestions: Array.from({ length: 50 }, (_, i) => `IQ ${i}: ${"x".repeat(200)}`),
  onlineQuestions: Array.from({ length: 40 }, (_, i) => `OQ ${i}: ${"y".repeat(200)}`),
  prevCodingQuestions: Array.from({ length: 40 }, (_, i) => `PCQ ${i}: ${"z".repeat(200)}`),
};

const makeAnswer = (chars) => "A".repeat(chars);
const makeQuestion = (chars) => "Q".repeat(chars);

const tokensOf = (text) => estimateTokensFromChars(String(text || "").length);

const scenario = {
  /** Pathological paste (Joi absolute max). */
  absoluteAnswerChars: 500_000,
  /** Typical long spoken/text answer. */
  typicalAnswerChars: 3_000,
  questionsPerInterview: 8,
  preEvalCalls: 5,
  gradeCalls: 5,
  questionPoolRefills: 2,
  roundFeedbackCalls: 2,
  finalFeedbackCalls: 1,
  historyRowsBefore: 3,
  companyJsonCharsBefore: JSON.stringify(fatCompany).length,
};

const buildBeforePreEval = (answerChars) => {
  const q = makeQuestion(800);
  const a = makeAnswer(answerChars);
  const body = `Question: ${q}
Candidate answer: ${a}
Round type: DSA
Difficulty: medium
Company context: ${JSON.stringify(fatCompany)}

Give brief reasoning on answer quality, technical correctness, clarity, and gaps.`;
  return tokensOf(body) + tokensOf("Return reasoning text only. Do not provide score or control-flow decisions.");
};

const buildAfterPreEval = (answerChars) => {
  const q = trimForPrompt(makeQuestion(800), PROMPT_BUDGET.question);
  const a = trimForPrompt(capTextForLlmPath(makeAnswer(answerChars)), PROMPT_BUDGET.answer);
  const company = compactCompanyContextForPrompt(fatCompany);
  const body = `Question: ${q}
Candidate answer: ${a}
Round type: DSA
Difficulty: medium
Company context: ${JSON.stringify(company)}

Give brief reasoning on answer quality, technical correctness, clarity, and gaps.`;
  return tokensOf(body) + tokensOf("Return reasoning text only. Do not provide score or control-flow decisions.");
};

const buildBeforeFinal = (answerChars) => {
  const rows = Array.from({ length: scenario.questionsPerInterview }, (_, i) => ({
    roundNumber: Math.floor(i / 3) + 1,
    roundType: "Technical",
    difficulty: "medium",
    question: makeQuestion(600),
    answer: makeAnswer(answerChars),
    score: 7,
    feedback: "F".repeat(500),
  }));
  const body = `Interview transcript JSON:
${JSON.stringify(rows)}
Company:
${JSON.stringify(fatCompany)}`;
  return tokensOf(body);
};

const buildAfterFinal = (answerChars) => {
  const rows = Array.from({ length: scenario.questionsPerInterview }, (_, i) => ({
    roundNumber: Math.floor(i / 3) + 1,
    roundType: "Technical",
    difficulty: "medium",
    question: makeQuestion(600),
    answer: makeAnswer(answerChars),
    score: 7,
    feedback: "F".repeat(500),
  }));
  const body = `Interview transcript JSON:
${JSON.stringify(buildTranscriptForPrompt(rows))}
Company:
${JSON.stringify(compactCompanyContextForFinalPrompt(fatCompany))}`;
  return tokensOf(body);
};

const buildBeforeQuestionPool = (answerChars) => {
  const history = Array.from({ length: scenario.historyRowsBefore }, (_, i) => ({
    index: i + 1,
    question: makeQuestion(400),
    answer: makeAnswer(Math.min(answerChars, 5000)),
    feedback: "F".repeat(300),
    score: 6,
  }));
  const body = `Company context: ${JSON.stringify(fatCompany)}
Previous answer: ${makeAnswer(Math.min(answerChars, 5000))}
Recent round history: ${JSON.stringify(history)}
${"rules ".repeat(800)}`;
  return tokensOf(body);
};

const buildAfterQuestionPool = (answerChars) => {
  let profile = null;
  for (let i = 0; i < 4; i += 1) {
    profile = mergeCandidateProfile(profile, {
      roundType: "Technical",
      roundAbout: "OS",
      score: 6 + i * 0.5,
      evaluationTrace: {
        matchedRubricPoints: [`matched-${i}`],
        missingRubricPoints: [`gap-${i}`],
        criticalMisses: i % 2 === 0 ? [`critical-${i}`] : [],
      },
      feedback: "Needs clearer structure",
    });
  }
  const history = [
    {
      index: 1,
      question: trimForPrompt(makeQuestion(400), PROMPT_BUDGET.historyQuestion),
      answer: trimForPrompt(
        capTextForLlmPath(makeAnswer(answerChars)),
        PROMPT_BUDGET.historyAnswer
      ),
      feedback: trimForPrompt("Needs clearer structure", PROMPT_BUDGET.historyFeedback),
      score: 7,
    },
  ];
  const body = `Company context: ${JSON.stringify(compactCompanyContextForPrompt(fatCompany))}
Previous answer: ${trimForPrompt(capTextForLlmPath(makeAnswer(answerChars)), 320)}
Candidate profile: ${JSON.stringify(formatCandidateProfileForPrompt(profile))}
Recent round history: ${JSON.stringify(history)}
${"rules ".repeat(800)}`;
  return tokensOf(body);
};

const sumScenario = (answerChars, mode) => {
  const pre =
    mode === "before"
      ? buildBeforePreEval(answerChars)
      : buildAfterPreEval(answerChars);
  const final =
    mode === "before"
      ? buildBeforeFinal(answerChars)
      : buildAfterFinal(answerChars);
  const pool =
    mode === "before"
      ? buildBeforeQuestionPool(answerChars)
      : buildAfterQuestionPool(answerChars);

  // Grading already trimmed before this change; count similarly for both.
  const gradePerCall = tokensOf(
    `Q:${trimForPrompt(makeQuestion(800), PROMPT_BUDGET.question)} A:${trimForPrompt(
      makeAnswer(Math.min(answerChars, PROMPT_BUDGET.answer)),
      PROMPT_BUDGET.answer
    )} C:${JSON.stringify(compactCompanyContextForPrompt(fatCompany))}`
  );

  return {
    preEval: pre * scenario.preEvalCalls,
    grading: gradePerCall * scenario.gradeCalls,
    questionPool: pool * scenario.questionPoolRefills,
    finalFeedback: final * scenario.finalFeedbackCalls,
    total:
      pre * scenario.preEvalCalls +
      gradePerCall * scenario.gradeCalls +
      pool * scenario.questionPoolRefills +
      final * scenario.finalFeedbackCalls,
  };
};

const pct = (before, after) =>
  before <= 0 ? 0 : Math.round(((before - after) / before) * 1000) / 10;

const printBlock = (label, before, after) => {
  console.log(`\n=== ${label} ===`);
  console.log(
    "Call path".padEnd(18),
    "Before".padStart(12),
    "After".padStart(12),
    "Saved".padStart(12),
    "%".padStart(8)
  );
  for (const key of ["preEval", "grading", "questionPool", "finalFeedback", "total"]) {
    const b = before[key];
    const a = after[key];
    console.log(
      key.padEnd(18),
      String(b).padStart(12),
      String(a).padStart(12),
      String(b - a).padStart(12),
      `${pct(b, a)}%`.padStart(8)
    );
  }
};

const absoluteBefore = sumScenario(scenario.absoluteAnswerChars, "before");
const absoluteAfter = sumScenario(scenario.absoluteAnswerChars, "after");
const typicalBefore = sumScenario(scenario.typicalAnswerChars, "before");
const typicalAfter = sumScenario(scenario.typicalAnswerChars, "after");

console.log("Interview LLM input-token estimate (approx, chars/4)");
console.log(`Prompt budgets: answer=${PROMPT_BUDGET.answer}, question=${PROMPT_BUDGET.question}, company=${PROMPT_BUDGET.company}, hardCap=${PROMPT_BUDGET.answerHardCap}`);
console.log(`Scenario: ${scenario.preEvalCalls} pre-eval, ${scenario.gradeCalls} grade, ${scenario.questionPoolRefills} pool refills, ${scenario.finalFeedbackCalls} final, ${scenario.questionsPerInterview} transcript rows`);
console.log(`Fat company JSON before compact: ~${Math.round(scenario.companyJsonCharsBefore / CHARS_PER_TOKEN)} tokens`);

printBlock("Pathological Absolute (500k-char answers in prompts)", absoluteBefore, absoluteAfter);
printBlock("Typical long answers (3k chars)", typicalBefore, typicalAfter);

console.log(`
Notes:
- Joi max(500000) is unchanged for storage/UI; only LLM prompts are capped.
- "grading" was already trimmed; delta is mostly pre-eval + final + question-pool/history.
- Your earlier Variant A (~6.37M max input) maps to Absolute-before; After collapses those dumps.
`);
