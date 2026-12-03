export const ABOUT_SECTIONS = [
  "Company Culture & Values",
  "Products, Services, and Industry Position",
  "Future Prospects & Long-Term Growth Plans",
  "Reputation and Employee Experiences",
  "Recent News and Key Developments",
  "Skills and Experience Valued by the Company",
];

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Soft-normalize model output into the expected numbered section format.
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeGeneratedAbout(raw) {
  let text = String(raw || "")
    .replace(/```[\s\S]*?```/g, (block) =>
      block.replace(/^```(?:\w+)?\s*/i, "").replace(/\s*```$/, "")
    )
    .replace(/\r\n/g, "\n")
    .trim();
  if (!text) return "";

  const hasNumbered = ABOUT_SECTIONS.every((title, index) => {
    const re = new RegExp(`${index + 1}\\.\\s*${escapeRegExp(title)}\\s*:`, "i");
    return re.test(text);
  });
  if (hasNumbered) {
    return text.replace(/\n{3,}/g, "\n\n").trim();
  }

  const parts = [];
  for (let i = 0; i < ABOUT_SECTIONS.length; i += 1) {
    const title = ABOUT_SECTIONS[i];
    const next = ABOUT_SECTIONS[i + 1];
    const startRe = new RegExp(
      `(?:\\d+\\.\\s*)?${escapeRegExp(title)}\\s*:`,
      "i"
    );
    const startMatch = text.match(startRe);
    if (!startMatch || startMatch.index == null) continue;
    const bodyStart = startMatch.index + startMatch[0].length;
    let bodyEnd = text.length;
    if (next) {
      const nextRe = new RegExp(`(?:\\d+\\.\\s*)?${escapeRegExp(next)}\\s*:`, "i");
      const nextMatch = text.slice(bodyStart).match(nextRe);
      if (nextMatch && nextMatch.index != null) {
        bodyEnd = bodyStart + nextMatch.index;
      }
    }
    const body = text
      .slice(bodyStart, bodyEnd)
      .replace(/^\s+|\s+$/g, "")
      .replace(/\s+/g, " ");
    if (body) {
      parts.push(`${i + 1}. ${title}:\n${body}`);
    }
  }
  return parts.join("\n\n").trim();
}
