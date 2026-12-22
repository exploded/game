// /tools/rent-vs-buy (static/js/rent-vs-buy.js) against Rob's spreadsheet,
// "Buy_vs_Rent_Calculator_Simplified", then the parts his brief adds.
//
// rent-vs-buy-excel.json holds 40 cases (excel/gen-cases.mjs) and what Excel
// worked out for each (excel/excel-capture.ps1 -RentBuy, 22 December 2026).
// The spreadsheet itself isn't in git. It has no tax, fees, or buying and
// selling costs, so those are 0 here. Its renter's portfolio goes down once
// owning is cheaper, where ours gives the owner a portfolio, so the sheet's
// figure is our renter's less our owner's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { calc, vary } = require("../../static/js/rent-vs-buy.js");
const cases = JSON.parse(readFileSync(new URL("rent-vs-buy-excel.json", import.meta.url), "utf8"));

const BARE = { buying: 0, selling: 0, fee: 0, income: 0, incomeTax: 0, gainsTax: 0, otherRent: 0, invested: 1, inflation: 0.025 };
// What the page opens with.
const PAGE = {
  price: 600000, deposit: 120000, rate: 0.065, term: 30, years: 30, costs: 5000, costRise: 0.025,
  rent: 450, rentRise: 0.03, ret: 0.09, growth: 0.04, buying: 20000, selling: 0.02, fee: 0.005,
  income: 0.04, incomeTax: 0.32, gainsTax: 0.32, otherRent: 0, invested: 1, inflation: 0.025,
};
const near = (got, want, what, tolerance = 0.005) =>
  assert.ok(Math.abs(got - want) < tolerance, `${what}: got ${got}, want ${want}`);

test("every figure matches Excel to the cent", () => {
  assert.equal(cases.length, 40);
  let figures = 0;
  const bad = [];
  cases.forEach((c, i) => {
    const r = calc({ ...BARE, ...c.input }), t = r.totals, end = r.rows.at(-1);
    const check = (what, js, xl) => {
      figures++;
      if (xl === null || !(Math.abs(js - xl) < 0.005)) bad.push(`#${i} ${what}: js ${js}, excel ${xl}`);
    };
    check("repayment", r.repayment, c.repayment);
    check("repayments", t.repayments, c.repayments);
    check("interest", t.interest, c.interest);
    check("running costs", t.costs, c.costs);
    check("rent", t.rent, c.rent);
    check("difference invested", t.renterIn - t.ownerIn, c.difference);
    check("portfolio", end.renterPortfolio - end.ownerPortfolio, c.portfolio);
    check("home", end.home, c.home);
    check("loan", end.loan, c.loan);
    for (const { year, figures: f } of c.rows) {
      const y = r.rows[year - 1];
      [y.rent, y.repayments, y.interest, y.principal, y.costs, y.owning, y.renterIn - y.ownerIn,
        y.renterPortfolio - y.ownerPortfolio, y.loan, y.home].forEach((v, k) => check(`year ${year} column ${k}`, v, f[k]));
    }
    // The sheet's growth needed ignores a loan still owing, and gives 0 when
    // the portfolio is negative.
    if (c.loan < 0.005 && c.portfolio > 0) {
      figures++;
      if (!(Math.abs(r.growthToMatch - c.growthNeeded) < 1e-9)) bad.push(`#${i} growth: js ${r.growthToMatch}, excel ${c.growthNeeded}`);
    }
  });
  assert.deepEqual(bad.slice(0, 10), [], `${bad.length} of ${figures} differ`);
  assert.ok(figures > 2000, `only ${figures} figures`);
});

test("one year with every extra, worked by hand", () => {
  // No loan and no monthly difference: $5,200 a year of rent against $5,200
  // of running costs. The renter starts with $100,000 + $10,000.
  const o = {
    ...PAGE, price: 100000, deposit: 100000, buying: 10000, years: 1, costs: 5200, rent: 100,
    ret: 0.10, fee: 0.01, income: 0.04, incomeTax: 0.25, gainsTax: 0.30, inflation: 0, growth: 0.05, selling: 0.02,
  };
  const r = calc(o);
  // The return is 10% - 1% fees - 1% tax on the income = 8%: $118,800. Of the
  // $8,800, 3/8 is income already taxed, so $5,500 is gain, taxed at 30%.
  near(r.rows[0].renterPortfolio, 118800, "portfolio");
  // Income is reinvested monthly in step with the growth, so exactly 3/8.
  near(r.renter, 118800 - 5500 * 0.3, "renter after tax");
  near(r.owner, 105000 * 0.98, "owner");
  near(r.owningLost, 5200 + 10000 + 2100, "owner's money not got back");
  near(r.totals.rent, 5200, "rent");
  near(r.totals.renterIn + r.totals.ownerIn, 0, "nothing to invest");
  assert.equal(r.crossover, null);
});

test("only the gain above inflation is taxed", () => {
  const o = {
    ...PAGE, price: 100000, deposit: 100000, buying: 0, years: 10, costs: 5200, costRise: 0, rent: 100, rentRise: 0,
    ret: 0.07, fee: 0, income: 0, incomeTax: 0.5, gainsTax: 0.4, inflation: 0.03,
  };
  const value = 100000 * 1.07 ** 10, base = 100000 * 1.03 ** 10;
  near(calc(o).renter, value - (value - base) * 0.4, "renter");
  near(calc(o).renterToday, (value - (value - base) * 0.4) / 1.03 ** 10, "today's dollars");
  // A return at or below inflation is no gain, and a loss gets no refund.
  near(calc({ ...o, ret: 0.03 }).renter, base, "return equal to inflation");
  near(calc({ ...o, ret: 0.01 }).renter, 100000 * 1.01 ** 10, "return below inflation");
});

test("a return of exactly nothing after fees and tax still counts the income as taxed", () => {
  // 4% income, 1% tax on it, 3% fee: the value stays put, while the cost
  // base rises by the 3% reinvested. No gain, no tax.
  const r = calc({ ...PAGE, ret: 0.04, income: 0.04, incomeTax: 0.25, fee: 0.03, invested: 0 });
  near(r.renter, 140000, "renter");
  assert.ok(r.rows.every((y) => Object.values(y).every(Number.isFinite)));
});

test("the page's example", () => {
  const r = calc(PAGE);
  assert.equal(r.crossover, 24);
  assert.equal(r.back, null);
  assert.equal(r.since, 0);
  near(r.rows[29].loan, 0, "loan after year 30");
  // From a separate implementation of the same rules, in Python.
  near(r.renter, 2065932, "renter", 1);
  near(r.owner, 1945105, "owner", 1);
  near(r.growthToMatch, 0.0421, "growth to match", 0.0001);
});

test("a loan repaid before the end", () => {
  // What the page opened with until Rob's changes of 23 December 2026.
  const r = calc({ ...PAGE, deposit: 50000, term: 25, buying: 25000 });
  assert.equal(r.crossover, 26);
  assert.equal(r.back, null);
  assert.equal(r.since, 0);
  // Year 26 is the first with no repayments.
  near(r.rows[25].repayments, 0, "repayments in year 26");
  near(r.rows[24].loan, 0, "loan after year 25");
  // From a separate prototype of the same rules.
  near(r.renter, 2305025, "renter", 1);
  near(r.owner, 2154662, "owner", 1);
  near(r.growthToMatch, 0.0426, "growth to match", 0.0001);
});

test("at the growth to match, both finish level", () => {
  for (const c of cases) {
    for (const extras of [BARE, { ...PAGE, ...c.input }]) {
      const o = { ...extras, ...c.input }, g = calc(o).growthToMatch;
      if (g === null) continue;
      const r = vary(o, { growth: g });
      assert.ok(Math.abs(r.lead) < 1e-6 * Math.max(1, Math.abs(r.renter), Math.abs(r.owner), o.price), `${JSON.stringify(o)}: ${r.lead}`);
    }
  }
});

test("with a loan left at the end, it comes off the owner's side", () => {
  const r = calc({ ...PAGE, years: 10 }), end = r.rows[9];
  assert.ok(end.loan > 300000);
  near(r.owner, end.home * 0.98 - end.loan, "owner");
});

test("the share invested applies to both households, and the rest is gone", () => {
  const all = calc(PAGE), half = vary(PAGE, { invested: 0.5 }), none = vary(PAGE, { invested: 0 });
  near(half.totals.renterIn, all.totals.renterIn / 2, "renter invests half");
  near(half.totals.ownerIn, all.totals.ownerIn / 2, "owner invests half");
  assert.equal(none.totals.renterIn + none.totals.ownerIn, 0);
  near(none.owner, none.rows[29].home * 0.98, "owner with no portfolio");
  near(half.renter, (all.renter + none.renter) / 2, "renter is in between", 0.05);
});

test("crossover: from the start, never, and there and back", () => {
  assert.equal(calc({ ...PAGE, rent: 2000 }).crossover, 1);
  assert.equal(calc({ ...PAGE, years: 23 }).crossover, null);
  // No loan: $5,200 of rent rising slowly, $5,000 of costs rising fast.
  const r = calc({ ...PAGE, deposit: 600000, rent: 100, rentRise: 0.01, costRise: 0.03 });
  assert.equal(r.crossover, 1);
  const first = r.rows.find((y) => y.owning > y.rent).year;
  assert.equal(r.back, first);
  assert.ok(first > 1);
});

test("the year one household gets ahead for good", () => {
  const r = calc({ ...PAGE, growth: 0.05 });
  assert.ok(r.lead < 0 && r.since > 1);
  assert.ok(r.rows[r.since - 2].renter >= r.rows[r.since - 2].owner);
  assert.ok(r.rows.slice(r.since - 1).every((y) => y.owner > y.renter));
});

test("today's dollars", () => {
  const flat = calc({ ...PAGE, inflation: 0 });
  near(flat.owningLostToday, flat.owningLost, "owning, no inflation");
  near(flat.rentToday, flat.totals.rent, "rent, no inflation");
  near(flat.renterInToday, flat.totals.renterIn, "invested, no inflation");
  const r = calc(PAGE);
  near(r.leadToday, r.lead / 1.025 ** 30, "the lead");
  // Month by month, the long way.
  let rent = 0;
  for (let k = 1; k <= 360; k++) rent += 450 * 52 / 12 * 1.03 ** Math.floor((k - 1) / 12) / 1.025 ** (k / 12);
  near(r.rentToday, rent, "rent");
});

test("every figure is finite at the edges the page allows", () => {
  const edges = [
    { price: 10000, deposit: 0, rate: 0, term: 1, years: 1 },
    { price: 1e8, deposit: 0, rate: 0.3, term: 40, years: 40, growth: 0.2, ret: 0.2, rent: 1e5, rentRise: 0.2, costRise: 0.2 },
    { ret: 0, income: 0.2, fee: 0.05, incomeTax: 0.6, gainsTax: 0.6, inflation: 0.2 },
    { rent: 0, costs: 0, deposit: 600000, buying: 0 },
    { growth: 0, selling: 0.2, inflation: 0 },
  ];
  for (const e of edges) {
    const { rows, begin, totals, crossover, back, growthToMatch, ...r } = calc({ ...PAGE, ...e });
    for (const set of [r, begin, totals, ...rows]) assert.ok(Object.values(set).every(Number.isFinite), JSON.stringify(e));
    assert.ok(growthToMatch === null || Number.isFinite(growthToMatch));
  }
});
