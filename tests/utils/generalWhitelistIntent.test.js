import { jest } from "@jest/globals";

describe("generalWhitelistIntent", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv, JWT_SECRET: "test-whitelist-secret" };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it("signs and verifies a consent-deferred whitelist intent without DB ids", async () => {
    const { signGeneralWhitelistIntent, verifyGeneralWhitelistIntent } = await import(
      "../../utils/generalWhitelistIntent.js"
    );
    const token = signGeneralWhitelistIntent({
      email: "Abc@Gmail.com",
      googleId: "gid-1",
      displayName: "Test User",
    });
    const payload = verifyGeneralWhitelistIntent(token);
    expect(payload.email).toBe("abc@gmail.com");
    expect(payload.googleId).toBe("gid-1");
    expect(payload.displayName).toBe("Test User");
    expect(payload.emailDomain).toBe("gmail.com");
  });

  it("rejects invalid tokens", async () => {
    const { verifyGeneralWhitelistIntent } = await import(
      "../../utils/generalWhitelistIntent.js"
    );
    expect(() => verifyGeneralWhitelistIntent("not-a-token")).toThrow(/expired|Invalid/i);
  });
});
