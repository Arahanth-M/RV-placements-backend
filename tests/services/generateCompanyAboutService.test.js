import { normalizeGeneratedAbout } from "../../utils/companyAboutFormat.js";

describe("normalizeGeneratedAbout", () => {
  it("keeps already numbered six-section about text", () => {
    const input = [
      "1. Company Culture & Values:",
      "Culture body.",
      "",
      "2. Products, Services, and Industry Position:",
      "Products body.",
      "",
      "3. Future Prospects & Long-Term Growth Plans:",
      "Future body.",
      "",
      "4. Reputation and Employee Experiences:",
      "Reputation body.",
      "",
      "5. Recent News and Key Developments:",
      "News body.",
      "",
      "6. Skills and Experience Valued by the Company:",
      "Skills body.",
    ].join("\n");

    const out = normalizeGeneratedAbout(input);
    expect(out).toContain("1. Company Culture & Values:");
    expect(out).toContain("6. Skills and Experience Valued by the Company:");
    expect(out).toContain("Skills body.");
  });

  it("rebuilds numbering when titles are present without numbers", () => {
    const input = [
      "Company Culture & Values: Culture body.",
      "Products, Services, and Industry Position: Products body.",
      "Future Prospects & Long-Term Growth Plans: Future body.",
      "Reputation and Employee Experiences: Reputation body.",
      "Recent News and Key Developments: News body.",
      "Skills and Experience Valued by the Company: Skills body.",
    ].join("\n\n");

    const out = normalizeGeneratedAbout(input);
    expect(out.startsWith("1. Company Culture & Values:")).toBe(true);
    expect(out).toContain("2. Products, Services, and Industry Position:");
    expect(out).toContain("Skills body.");
  });
});
