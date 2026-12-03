import {
  businessModelForGeneralCategory,
  classifyGeneralCompanyCategory,
  GENERAL_COMPANY_CATEGORIES,
} from "../../utils/generalCompanyCategory.js";

describe("businessModelForGeneralCategory", () => {
  it("round-trips every category id through classifyGeneralCompanyCategory", () => {
    for (const category of GENERAL_COMPANY_CATEGORIES) {
      const businessModel = businessModelForGeneralCategory(category.id);
      expect(businessModel).toBeTruthy();
      expect(classifyGeneralCompanyCategory(businessModel)).toBe(category.id);
    }
  });

  it("returns null for unknown category ids", () => {
    expect(businessModelForGeneralCategory("not-a-category")).toBeNull();
    expect(businessModelForGeneralCategory("")).toBeNull();
  });
});
