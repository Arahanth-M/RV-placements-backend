import { jest } from "@jest/globals";

describe("llmModels tiers", () => {
  const original = { ...process.env };

  afterEach(() => {
    process.env = { ...original };
    jest.resetModules();
  });

  it("uses free models outside production even for paid tier", async () => {
    process.env.NODE_ENV = "development";
    delete process.env.LLM_FORCE_FREE;
    process.env.LLM_FREE_MODEL = "nvidia/nemotron-3.5-super-vl:free";
    process.env.LLM_FREE_FALLBACK_MODEL = "cohere/north-mini-code:free";
    process.env.LLM_MODEL = "openai/gpt-oss-120b";
    process.env.LLM_FALLBACK_MODEL = "openai/gpt-oss-20b";

    const {
      isLlmFreeEnv,
      resolveModelForTier,
      resolveFallbackForTier,
      LLM_TIERS,
    } = await import("../../config/llmModels.js");

    expect(isLlmFreeEnv()).toBe(true);
    expect(resolveModelForTier(LLM_TIERS.PAID)).toBe("nvidia/nemotron-3.5-super-vl:free");
    expect(resolveFallbackForTier(LLM_TIERS.PAID)).toBe("cohere/north-mini-code:free");
    expect(resolveModelForTier(LLM_TIERS.FREE)).toBe("nvidia/nemotron-3.5-super-vl:free");
  });

  it("uses paid models for paid tier in production", async () => {
    process.env.NODE_ENV = "production";
    delete process.env.LLM_FORCE_FREE;
    process.env.LLM_FREE_MODEL = "nvidia/nemotron-3.5-super-vl:free";
    process.env.LLM_FREE_FALLBACK_MODEL = "cohere/north-mini-code:free";
    process.env.LLM_MODEL = "openai/gpt-oss-120b";
    process.env.LLM_FALLBACK_MODEL = "openai/gpt-oss-20b";

    const {
      isLlmFreeEnv,
      resolveModelForTier,
      resolveFallbackForTier,
      LLM_TIERS,
    } = await import("../../config/llmModels.js");

    expect(isLlmFreeEnv()).toBe(false);
    expect(resolveModelForTier(LLM_TIERS.PAID)).toBe("openai/gpt-oss-120b");
    expect(resolveFallbackForTier(LLM_TIERS.PAID)).toBe("openai/gpt-oss-20b");
    expect(resolveModelForTier(LLM_TIERS.FREE)).toBe("nvidia/nemotron-3.5-super-vl:free");
    expect(resolveFallbackForTier(LLM_TIERS.FREE)).toBe("cohere/north-mini-code:free");
  });

  it("LLM_FORCE_FREE forces free models in production", async () => {
    process.env.NODE_ENV = "production";
    process.env.LLM_FORCE_FREE = "1";
    process.env.LLM_FREE_MODEL = "nvidia/nemotron-3.5-super-vl:free";
    process.env.LLM_MODEL = "openai/gpt-oss-120b";

    const { isLlmFreeEnv, resolveModelForTier, LLM_TIERS } = await import(
      "../../config/llmModels.js"
    );

    expect(isLlmFreeEnv()).toBe(true);
    expect(resolveModelForTier(LLM_TIERS.PAID)).toBe("nvidia/nemotron-3.5-super-vl:free");
  });
});
