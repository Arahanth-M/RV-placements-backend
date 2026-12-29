import Joi from "joi";

const optionId = Joi.string().trim().max(16);

export const mockTestStartSchema = Joi.object({
  name: Joi.string().trim().min(2).max(120).required(),
  consentAccepted: Joi.boolean().valid(true).required().messages({
    "any.only": "You must accept the declaration to start the test.",
  }),
  consentVersion: Joi.string().trim().max(40).required(),
  consentItemIds: Joi.array().items(Joi.string().trim().max(40)).max(20).required().messages({
    "any.required": "Tick every item in the declaration to start the test.",
  }),
});

export const mockTestAnswerSchema = Joi.object({
  selectedOptionIds: Joi.array().items(optionId).max(6).optional(),
  markedForReview: Joi.boolean().optional(),
  visited: Joi.boolean().optional(),
}).or("selectedOptionIds", "markedForReview", "visited");

export const mockTestViolationSchema = Joi.object({
  type: Joi.string().valid("fullscreen_exit", "tab_hidden", "window_blur").required(),
  detail: Joi.string().trim().allow("").max(200).optional(),
});
