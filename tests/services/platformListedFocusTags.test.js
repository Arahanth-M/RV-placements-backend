import { jest } from "@jest/globals";

const mockStaticFind = jest.fn();
const mockContentFind = jest.fn();

function leanOf(value) {
  return {
    select() {
      return this;
    },
    lean: async () => value,
  };
}

jest.unstable_mockModule("../../models/CompanyStatic.js", () => ({
  default: { find: (...args) => mockStaticFind(...args) },
}));

jest.unstable_mockModule("../../models/CompanyPlatformContent.js", () => ({
  default: { find: (...args) => mockContentFind(...args) },
}));

jest.unstable_mockModule("../../services/billing/teaserCompanies.js", () => ({
  invalidateTeaserCompanyCache: () => {},
}));

const { listPlatformListedCompaniesForGeneral } = await import(
  "../../services/createPlatformCompanyService.js"
);

describe("listPlatformListedCompaniesForGeneral focusTags", () => {
  beforeEach(() => {
    mockStaticFind.mockReset();
    mockContentFind.mockReset();
  });

  it("builds focus tags from approved platform and static must-do topics", async () => {
    mockStaticFind.mockReturnValue(
      leanOf([
        { _id: "a1", name: "Acme", must_do_topics: ["Aptitude"] },
        { _id: "b2", name: "Beta", must_do_topics: [] },
      ])
    );
    mockContentFind.mockReturnValue(
      leanOf([
        {
          companyId: "a1",
          mustDoTopics: [
            { topic: "DSA", status: "approved" },
            { topic: "System Design" },
            { topic: "Kubernetes", status: "pending" },
          ],
        },
      ])
    );

    const list = await listPlatformListedCompaniesForGeneral();
    const byName = Object.fromEntries(list.map((c) => [c.name, c.focusTags]));

    expect(byName.Acme).toEqual(["DSA", "System Design", "Aptitude"]);
    expect(byName.Beta).toEqual(["General"]);
  });

  it("falls back to static topics when platform content cannot be read", async () => {
    mockStaticFind.mockReturnValue(
      leanOf([{ _id: "a1", name: "Acme", must_do_topics: ["DSA"] }])
    );
    mockContentFind.mockImplementation(() => {
      throw new Error("db down");
    });
    jest.spyOn(console, "error").mockImplementation(() => {});

    const [company] = await listPlatformListedCompaniesForGeneral();
    expect(company.focusTags).toEqual(["DSA"]);
  });
});
