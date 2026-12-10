import { jest } from "@jest/globals";

describe("generalLoginDomains helpers", () => {
  beforeEach(() => {
    jest.resetModules();
  });

  it("normalizes and parses domains from UI input", async () => {
    const { normalizeLoginDomain, parseLoginDomain } = await import(
      "../../utils/generalLoginDomains.js"
    );
    expect(normalizeLoginDomain(" @Gmail.COM ")).toBe("gmail.com");
    expect(normalizeLoginDomain("user@College.EDU")).toBe("college.edu");
    expect(parseLoginDomain("gmail.com")).toBe("gmail.com");
    expect(parseLoginDomain("@rvce.edu.in")).toBe("rvce.edu.in");
    expect(parseLoginDomain("not a domain")).toBeNull();
    expect(parseLoginDomain("")).toBeNull();
    expect(parseLoginDomain(".com")).toBeNull();
  });

  it("matches exact domains and subdomains", async () => {
    const { emailDomainMatchesAllowed, emailMatchesAnyAllowedDomain } = await import(
      "../../utils/generalLoginDomains.js"
    );
    expect(emailDomainMatchesAllowed("gmail.com", "gmail.com")).toBe(true);
    expect(emailDomainMatchesAllowed("mail.gmail.com", "gmail.com")).toBe(true);
    expect(emailDomainMatchesAllowed("notgmail.com", "gmail.com")).toBe(false);
    expect(emailDomainMatchesAllowed("cs.college.edu", "college.edu")).toBe(true);
    expect(emailDomainMatchesAllowed("college.edu", "college.edu")).toBe(true);
    expect(emailDomainMatchesAllowed("evilcollege.edu", "college.edu")).toBe(false);

    expect(emailMatchesAnyAllowedDomain("a@Yahoo.com", ["gmail.com", "yahoo.com"])).toBe(
      true
    );
    expect(emailMatchesAnyAllowedDomain("a@outlook.com", ["gmail.com"])).toBe(false);
    expect(emailMatchesAnyAllowedDomain("a@gmail.com", [])).toBe(true);
  });

  it("treats only empty/signup OAuth flows as general dashboard", async () => {
    const { isGeneralDashboardOAuthFlow } = await import(
      "../../utils/generalLoginDomains.js"
    );
    expect(isGeneralDashboardOAuthFlow("")).toBe(true);
    expect(isGeneralDashboardOAuthFlow("signup")).toBe(true);
    expect(isGeneralDashboardOAuthFlow("campus")).toBe(false);
    expect(isGeneralDashboardOAuthFlow("spc")).toBe(false);
    expect(isGeneralDashboardOAuthFlow("admin")).toBe(false);
    expect(isGeneralDashboardOAuthFlow("platform_admin")).toBe(false);
  });
});
