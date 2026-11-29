/**
 * Shared LLM model IDs (OpenRouter + Groq both use these OpenAI-style slugs).
 *
 * Tiers:
 * - free: platform enhance / answer / code generation (and all local/dev traffic)
 * - paid: mock interviews + prep path on production only
 *
 * Local (`NODE_ENV !== "production"`) or `LLM_FORCE_FREE=1` always resolves to free models.
 */

/** Paid quality model (prod interviews + prep path). */
export const LLM_QUALITY_MODEL = "openai/gpt-oss-120b";
/** Paid fast fallback. */
export const LLM_FAST_MODEL = "openai/gpt-oss-20b";

/** OpenRouter free-tier defaults for enhance / answer / code (+ all local). */
export const LLM_FREE_MODEL_DEFAULT = "nvidia/nemotron-3.5-super-vl:free";
export const LLM_FREE_FALLBACK_MODEL_DEFAULT = "cohere/north-mini-code:free";

/** @deprecated Prefer LLM_QUALITY_MODEL — kept for existing imports. */
export const GROQ_QUALITY_MODEL = LLM_QUALITY_MODEL;
/** @deprecated Prefer LLM_FAST_MODEL — kept for existing imports. */
export const GROQ_FAST_MODEL = LLM_FAST_MODEL;

export const LLM_TIERS = Object.freeze({
  FREE: "free",
  PAID: "paid",
});

function trimEnv(name) {
  const value = process.env[name];
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

/**
 * True when every LLM call should use free OpenRouter models
 * (local/dev, test, or explicit force).
 */
export function isLlmFreeEnv() {
  if (trimEnv("LLM_FORCE_FREE") === "1" || trimEnv("LLM_FORCE_FREE").toLowerCase() === "true") {
    return true;
  }
  return trimEnv("NODE_ENV") !== "production";
}

export function normalizeLlmTier(tier) {
  const raw = String(tier || "")
    .trim()
    .toLowerCase();
  return raw === LLM_TIERS.PAID ? LLM_TIERS.PAID : LLM_TIERS.FREE;
}

/** Paid primary (prod interviews / prep path). */
export function resolvePaidModel() {
  return (
    trimEnv("LLM_MODEL") ||
    trimEnv("LLM_QUALITY_MODEL") ||
    trimEnv("LLM_PAID_MODEL") ||
    trimEnv("GROQ_ORCHESTRATOR_MODEL") ||
    trimEnv("GROQ_MODEL") ||
    LLM_QUALITY_MODEL
  );
}

/** Paid fallback. */
export function resolvePaidFallbackModel() {
  return (
    trimEnv("LLM_FALLBACK_MODEL") ||
    trimEnv("LLM_PAID_FALLBACK_MODEL") ||
    trimEnv("GROQ_FALLBACK_MODEL") ||
    LLM_FAST_MODEL
  );
}

/** Free primary (enhance / answer / code; always on local). */
export function resolveFreeModel() {
  return trimEnv("LLM_FREE_MODEL") || LLM_FREE_MODEL_DEFAULT;
}

/** Free fallback. */
export function resolveFreeFallbackModel() {
  return trimEnv("LLM_FREE_FALLBACK_MODEL") || LLM_FREE_FALLBACK_MODEL_DEFAULT;
}

/**
 * Resolve the model ID for a feature tier.
 * Paid tier only bills when running in production (and not LLM_FORCE_FREE).
 */
export function resolveModelForTier(tier = LLM_TIERS.FREE) {
  const normalized = normalizeLlmTier(tier);
  if (normalized === LLM_TIERS.PAID && !isLlmFreeEnv()) {
    return resolvePaidModel();
  }
  return resolveFreeModel();
}

export function resolveFallbackForTier(tier = LLM_TIERS.FREE) {
  const normalized = normalizeLlmTier(tier);
  if (normalized === LLM_TIERS.PAID && !isLlmFreeEnv()) {
    return resolvePaidFallbackModel();
  }
  return resolveFreeFallbackModel();
}

/**
 * @deprecated Prefer resolveModelForTier("paid") or resolvePaidModel().
 * Kept so existing imports keep working; on local this still returns the paid
 * slug — callLLM remaps via tier + isLlmFreeEnv().
 */
export function resolveQualityModel() {
  return resolvePaidModel();
}

/**
 * @deprecated Prefer resolveFallbackForTier / resolvePaidFallbackModel.
 */
export function resolveFallbackModel() {
  return resolvePaidFallbackModel();
}
