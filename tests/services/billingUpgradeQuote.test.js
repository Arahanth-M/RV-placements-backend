import { quotePlanPurchase } from "../../services/billing/upgradeQuote.js";
import {
  applyGstOnInr,
  formatGstCheckoutDescription,
  listBillingPlans,
  PLAN_IDS,
  splitTaxInclusiveInr,
} from "../../config/billingPlans.js";

describe("quotePlanPurchase", () => {
  it("charges the all-cards list price plus 18% GST", () => {
    const quote = quotePlanPurchase(PLAN_IDS.CATEGORY, []);
    const tax = applyGstOnInr(249);
    expect(quote.listPriceInr).toBe(249);
    expect(quote.categoryId).toBe("");
    expect(quote.creditInr).toBe(0);
    expect(quote.baseInr).toBe(tax.baseInr);
    expect(quote.gstInr).toBe(tax.gstInr);
    expect(quote.payableInr).toBe(tax.totalInr);
    expect(quote.amountPaise).toBe(tax.totalPaise);
  });

  it("charges PrepPath / mocks at 399 + GST even with a prior category unlock", () => {
    const quote = quotePlanPurchase(PLAN_IDS.PREP_PATH, [{ planId: PLAN_IDS.CATEGORY }]);
    const tax = applyGstOnInr(399);
    expect(quote.listPriceInr).toBe(399);
    expect(quote.creditInr).toBe(0);
    expect(quote.baseInr).toBe(tax.baseInr);
    expect(quote.gstInr).toBe(tax.gstInr);
    expect(quote.payableInr).toBe(tax.totalInr);
    expect(quote.credited).toEqual([]);
  });

  it("charges all premium at 599 + GST with no upgrade credit", () => {
    const quote = quotePlanPurchase(PLAN_IDS.ALL_PREMIUM, [
      { planId: PLAN_IDS.ALL_CARDS },
      { planId: PLAN_IDS.MOCKS },
    ]);
    const tax = applyGstOnInr(599);
    expect(quote.listPriceInr).toBe(599);
    expect(quote.creditInr).toBe(0);
    expect(quote.baseInr).toBe(tax.baseInr);
    expect(quote.payableInr).toBe(tax.totalInr);
  });

  it("quotes the all-cards SKU without a category", () => {
    const quote = quotePlanPurchase(PLAN_IDS.CATEGORY, []);
    expect(quote.planId).toBe(PLAN_IDS.CATEGORY);
    expect(quote.payableInr).toBe(applyGstOnInr(249).totalInr);
  });
});

describe("applyGstOnInr", () => {
  it("adds 18% GST and rounds the payable total to the nearest rupee", () => {
    const tax = applyGstOnInr(299);
    expect(tax.basePaise).toBe(29900);
    // 299 * 1.18 = 352.82 → rounds to ₹353
    expect(tax.totalInr).toBe(353);
    expect(tax.totalPaise).toBe(35300);
    expect(tax.gstInr).toBe(54);
    expect(tax.gstPaise).toBe(5400);
    expect(tax.baseInr + tax.gstInr).toBe(tax.totalInr);
  });

  it("rounds catalog plan totals to whole rupees", () => {
    expect(applyGstOnInr(249).totalInr).toBe(294);
    expect(applyGstOnInr(399).totalInr).toBe(471);
    expect(applyGstOnInr(599).totalInr).toBe(707);
  });
});

describe("splitTaxInclusiveInr", () => {
  it("keeps the hiring-test review unlock at ₹49 including tax", () => {
    const tax = splitTaxInclusiveInr(49);
    expect(tax.totalInr).toBe(49);
    expect(tax.totalPaise).toBe(4900);
    expect(tax.baseInr + tax.gstInr).toBe(49);
  });
});

describe("formatGstCheckoutDescription", () => {
  it("builds a Razorpay description with base and GST split", () => {
    expect(
      formatGstCheckoutDescription({
        planName: "Unlock all company cards",
        baseInr: 249,
        gstInr: 45,
        totalInr: 294,
      })
    ).toBe("Unlock all company cards: Base ₹249 + GST 18% ₹45 = ₹294");
  });
});

describe("listBillingPlans", () => {
  it("only lists the four current catalog SKUs with GST totals", () => {
    const plans = listBillingPlans();
    expect(plans.map((plan) => plan.id).sort()).toEqual(
      ["all_premium", "category", "mocks", "prep_path"].sort()
    );
    expect(plans.some((plan) => plan.id === PLAN_IDS.ONLINE_TEST_REVIEW)).toBe(false);
    const category = plans.find((plan) => plan.id === "category");
    expect(category.priceInr).toBe(249);
    expect(category.requiresCategory).toBe(false);
    expect(category.grants.allCards).toBe(true);
    for (const plan of plans) {
      expect(plan.gstRate).toBe(0.18);
      expect(plan.totalInr).toBe(applyGstOnInr(plan.priceInr).totalInr);
    }
  });
});
