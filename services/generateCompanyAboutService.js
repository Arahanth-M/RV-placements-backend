import { callLLM } from "./llmClient.js";
import { LLM_TIERS } from "../config/llmModels.js";
import { GROQ_KEY_SLOTS } from "../config/groqApiKey.js";
import {
  ABOUT_SECTIONS,
  normalizeGeneratedAbout,
} from "../utils/companyAboutFormat.js";

const SYSTEM_PROMPT = `You write "About the Company" blurbs for a placements prep platform.
Return plain text only (no markdown, no HTML, no code fences).
Use exactly these 6 numbered sections, in this order, each as:
N. Section Title:
One or two paragraphs of factual, professional prose.

Section titles must match exactly:
1. Company Culture & Values:
2. Products, Services, and Industry Position:
3. Future Prospects & Long-Term Growth Plans:
4. Reputation and Employee Experiences:
5. Recent News and Key Developments:
6. Skills and Experience Valued by the Company:

Keep each body to 2–5 sentences. Be specific to the company and its industry when possible. Do not invent stock tickers or precise financial figures.`;

/**
 * @param {unknown} name
 * @param {unknown} [categoryLabel]
 * @returns {Promise<string>}
 */
export async function generateCompanyAboutText(name, categoryLabel = "") {
  const companyName = String(name || "").trim();
  if (!companyName) {
    throw new Error("Company name is required to generate About the Company.");
  }
  const category = String(categoryLabel || "").trim();
  const user = [
    `Company name: ${companyName}`,
    category ? `Category / industry focus: ${category}` : null,
    "Write the full About the Company text now.",
  ]
    .filter(Boolean)
    .join("\n");

  const raw = await callLLM(
    [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: user },
    ],
    {
      tier: LLM_TIERS.FREE,
      temperature: 0.4,
      apiKeySlot: GROQ_KEY_SLOTS.ADMIN,
      max_completion_tokens: 1800,
    }
  );

  const text = normalizeGeneratedAbout(raw);
  if (!text) {
    throw new Error("Model returned an empty About the Company.");
  }
  return text;
}

export { ABOUT_SECTIONS, normalizeGeneratedAbout };
