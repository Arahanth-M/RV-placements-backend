import Joi from "joi";

const optionId = Joi.string().trim().max(16);

export const onlineTestStartSchema = Joi.object({
  name: Joi.string().trim().min(2).max(120).required(),
  institutionCode: Joi.string().trim().pattern(/^\d{6}$/).required().messages({
    "string.pattern.base": "Institution code must be exactly 6 digits.",
  }),
  consentAccepted: Joi.boolean().valid(true).required().messages({
    "any.only": "You must accept the declaration to start the test.",
  }),
  consentVersion: Joi.string().trim().max(40).required(),
  consentItemIds: Joi.array().items(Joi.string().trim().max(40)).max(20).required().messages({
    "any.required": "Tick every item in the declaration to start the test.",
  }),
});

export const onlineTestAnswerSchema = Joi.object({
  selectedOptionIds: Joi.array().items(optionId).max(6).optional(),
  markedForReview: Joi.boolean().optional(),
  visited: Joi.boolean().optional(),
}).or("selectedOptionIds", "markedForReview", "visited");

export const onlineTestViolationSchema = Joi.object({
  type: Joi.string().valid("fullscreen_exit", "tab_hidden", "window_blur").required(),
  detail: Joi.string().trim().allow("").max(200).optional(),
});

export const onlineTestSubmitSchema = Joi.object({
  reason: Joi.string().valid("left").optional(),
});

const lockedAfterCreate = Joi.any().forbidden().messages({
  "any.unknown": "The institution and its code cannot be changed after the test is created.",
});

export const onlineTestCreateSchema = Joi.object({
  title: Joi.string().trim().min(3).max(160).required(),
  description: Joi.string().trim().allow("").max(2000).optional(),
  institutionName: Joi.string().trim().min(2).max(160).required().messages({
    "any.required": "Institution name is required.",
    "string.empty": "Institution name is required.",
  }),
  accessCode: Joi.string().trim().allow("").pattern(/^\d{6}$/).optional().messages({
    "string.pattern.base": "Institution code must be exactly 6 digits.",
  }),
  opensAt: Joi.date().iso().required(),
  closesAt: Joi.date().iso().greater(Joi.ref("opensAt")).required(),
  bankTag: Joi.string().trim().min(1).max(80).required(),
  questionCount: Joi.number().integer().min(45).max(60).optional(),
  maxViolations: Joi.number().integer().min(1).max(20).optional(),
  status: Joi.string().valid("draft", "published").optional(),
});

export const onlineTestUpdateSchema = Joi.object({
  title: Joi.string().trim().min(3).max(160).optional(),
  description: Joi.string().trim().allow("").max(2000).optional(),
  opensAt: Joi.date().iso().optional(),
  closesAt: Joi.date().iso().optional(),
  maxViolations: Joi.number().integer().min(1).max(20).optional(),
  status: Joi.string().valid("draft", "published", "archived").optional(),
  institutionName: lockedAfterCreate,
  accessCode: lockedAfterCreate,
}).min(1);

export const onlineTestShortlistSchema = Joi.object({
  isShortlisted: Joi.boolean().required(),
});
