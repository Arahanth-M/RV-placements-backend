import Joi from "joi";
import {
  INTERVIEW_DIFFICULTIES,
  PLATFORM_FRESHER_ROLES,
  PLATFORM_INTERVIEW_ROUND_TYPES,
} from "../config/interviewCatalog.js";

const requiredPresent = Joi.custom((value, helpers) => {
  if (value === null || value === undefined || value === "") {
    return helpers.error("any.required");
  }
  return value;
}, "required-present");

export const interviewStartSchema = Joi.object({
  companyId: requiredPresent.required(),
  placementVisitType: Joi.string().allow("").optional(),
  placementCluster: Joi.string().allow("").optional(),
  placementYear: Joi.number().integer().min(2000).max(2100).optional(),
  mergePlacementByType: Joi.boolean().optional(),
  contentScope: Joi.string().valid("platform", "visit").optional(),
  role: Joi.string()
    .trim()
    .valid(...PLATFORM_FRESHER_ROLES)
    .when("contentScope", {
      is: "platform",
      then: Joi.required(),
      otherwise: Joi.forbidden(),
    }),
  interviewDifficulty: Joi.string()
    .valid(...INTERVIEW_DIFFICULTIES)
    .when("contentScope", {
      is: "platform",
      then: Joi.required(),
      otherwise: Joi.forbidden(),
    }),
  interviewPlanMode: Joi.string().valid("custom").optional(),
  customRounds: Joi.array()
    .min(1)
    .max(4)
    .items(
      Joi.object({
        type: Joi.string()
          .valid(...PLATFORM_INTERVIEW_ROUND_TYPES)
          .required(),
        difficulty: Joi.string().valid("easy", "medium", "hard").required(),
        // bank:<encodeURIComponent(label)> can exceed 120 when labels have spaces
        focus: Joi.string().trim().max(400).optional(),
        about: Joi.string().trim().max(400).optional(),
      })
    )
    .required(),
}).unknown(true);

export const interviewSubmitAnswerSchema = Joi.object({
  sessionId: Joi.string().trim().min(1).max(128).required(),
  answer: Joi.string().required().max(500000),
  language: Joi.string()
    .trim()
    .valid("python", "py", "cpp", "c++", "cxx", "cplusplus", "java")
    .optional(),
}).unknown(true);

export const interviewMoveRoundSchema = Joi.object({
  sessionId: Joi.string().trim().min(1).max(128).required(),
}).unknown(true);

export const interviewRunPreviewSchema = Joi.object({
  sessionId: Joi.string().trim().min(1).max(128).required(),
  code: Joi.string().required().max(500000),
  language: Joi.string()
    .trim()
    .valid("python", "py", "sql", "cpp", "c++", "cxx", "cplusplus", "java")
    .required(),
}).unknown(true);

const slotKeySchema = Joi.string()
  .trim()
  .pattern(/^\d{4}-\d{2}-\d{2}T\d{2}$/)
  .required();

export const interviewSlotBookSchema = Joi.object({
  slotKey: slotKeySchema,
}).unknown(true);

export const interviewSlotRescheduleSchema = Joi.object({
  bookingId: Joi.string().trim().min(1).max(128).required(),
  newSlotKey: slotKeySchema,
}).unknown(true);

export const interviewSlotStatusSchema = Joi.object({
  customRounds: Joi.array()
    .min(1)
    .max(4)
    .items(
      Joi.object({
        type: Joi.string()
          .valid(...PLATFORM_INTERVIEW_ROUND_TYPES)
          .required(),
        difficulty: Joi.string().valid("easy", "medium", "hard").optional(),
      }).unknown(true)
    )
    .required(),
}).unknown(true);

export const behavioralCoachStartSchema = Joi.object({
  focus: Joi.string()
    .trim()
    .lowercase()
    .valid("general", "teamwork", "conflict", "leadership", "failure", "why_company")
    .default("general"),
}).unknown(false);

export const behavioralCoachEvaluateSchema = Joi.object({
  practiceId: Joi.string().trim().uuid().required(),
  answer: Joi.string().trim().min(20).max(12000).required(),
}).unknown(false);

export const behavioralCoachResumeSchema = Joi.object({
  attemptId: Joi.string().trim().hex().length(24).required(),
}).unknown(false);

export const peerSessionCreateSchema = Joi.object({
  sessionType: Joi.string()
    .trim()
    .valid("mock_interview", "study_group", "doubt_clarification")
    .required(),
  topic: Joi.string().trim().min(3).max(160).required(),
  notes: Joi.string().trim().allow("").max(1000).optional(),
  slotStart: Joi.alternatives().try(Joi.date().iso(), Joi.string().trim().min(8)).required(),
  slotEnd: Joi.alternatives().try(Joi.date().iso(), Joi.string().trim().min(8)).optional(),
  maxParticipants: Joi.number().integer().min(2).max(8).optional(),
  /** Optional override; when omitted, Meet is created via Google Calendar API. */
  meetLink: Joi.string().trim().uri({ scheme: ["http", "https"] }).min(20).max(500).optional().allow(""),
}).unknown(false);

export const peerSessionJoinSchema = Joi.object({
  sessionId: Joi.string().trim().pattern(/^[a-fA-F0-9]{24}$/).required().messages({
    "string.pattern.base": "Invalid session id",
    "any.required": "sessionId is required",
  }),
  note: Joi.string().trim().min(8).max(400).required().messages({
    "string.min": "Add a short note for the host (at least 8 characters)",
    "string.max": "Note must be at most 400 characters",
    "any.required": "Add a short note for the host",
    "string.empty": "Add a short note for the host",
  }),
}).unknown(false);

export const peerSessionRequestActionSchema = Joi.object({
  requesterUserId: Joi.string().trim().min(1).max(128).required(),
}).unknown(false);

export default {
  interviewStartSchema,
  interviewSubmitAnswerSchema,
  interviewMoveRoundSchema,
  interviewRunPreviewSchema,
  interviewSlotBookSchema,
  interviewSlotRescheduleSchema,
  interviewSlotStatusSchema,
  behavioralCoachStartSchema,
  behavioralCoachEvaluateSchema,
  behavioralCoachResumeSchema,
  peerSessionCreateSchema,
  peerSessionJoinSchema,
  peerSessionRequestActionSchema,
};
