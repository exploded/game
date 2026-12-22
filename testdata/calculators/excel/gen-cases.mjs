// Writes the inputs for the mortgage, super and rent-vs-buy spreadsheet
// checks: mortgage-inputs.json, super-inputs.json and
// rent-vs-buy-inputs.json, next to this file. Edge cases first, then seeded
// random plans, so a rerun gives the same cases.
//
// Then excel-capture.ps1 runs each through Rob's spreadsheet in Excel and
// writes ../mortgage-excel.json, ../super-excel.json and
// ../rent-vs-buy-excel.json, which mortgage.test.mjs, super.test.mjs and
// rent-vs-buy.test.mjs compare against. See excel-capture.ps1.
import { writeFileSync } from "node:fs";

let seed = 20261119;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pick = (a) => a[Math.floor(rnd() * a.length)];

// Mortgage Freedom Calculator: loan, rate (fraction), term (years),
// freq (the sheet's words), extra (dollars each repayment).
const mortgage = [
  { loan: 650000, rate: 0.06, term: 30, freq: "Fortnightly", extra: 175 }, // the sheet's example
  { loan: 650000, rate: 0.06, term: 30, freq: "Fortnightly", extra: 0 },
  { loan: 650000, rate: 0.06, term: 30, freq: "Monthly", extra: 0 },
  { loan: 650000, rate: 0.06, term: 30, freq: "Weekly", extra: 0 },
  { loan: 400000, rate: 0, term: 25, freq: "Monthly", extra: 0 },
  { loan: 400000, rate: 0, term: 25, freq: "Monthly", extra: 500 },
  { loan: 400000, rate: 0, term: 25, freq: "Weekly", extra: 100 },
  { loan: 1000, rate: 0.05, term: 1, freq: "Monthly", extra: 0 },
  { loan: 1000, rate: 0.05, term: 1, freq: "Weekly", extra: 2000 },
  { loan: 100000000, rate: 0.3, term: 50, freq: "Weekly", extra: 0 },
  { loan: 100000000, rate: 0.3, term: 50, freq: "Weekly", extra: 999999 },
  { loan: 500000, rate: 0.065, term: 50, freq: "Weekly", extra: 50 },
  { loan: 500000, rate: 0.065, term: 50, freq: "Monthly", extra: 0 },
  { loan: 300000, rate: 0.055, term: 30, freq: "Monthly", extra: 300000 },
  { loan: 750000, rate: 0.0625, term: 30, freq: "Monthly", extra: 1000 },
  { loan: 250000, rate: 0.12, term: 10, freq: "Fortnightly", extra: 25 },
];
const loans = [1000, 50000, 200000, 350000, 500000, 650000, 800000, 1200000, 2500000];
const rates = [0, 0.02, 0.035, 0.0499, 0.055, 0.06, 0.0675, 0.08, 0.1, 0.15];
const extras = [0, 0, 25, 50, 100, 175, 250, 500, 1000, 5000];
while (mortgage.length < 60) {
  mortgage.push({
    loan: rnd() < 0.6 ? pick(loans) : 1000 + Math.round(rnd() * 3000000),
    rate: rnd() < 0.7 ? pick(rates) : Math.round(rnd() * 3000) / 10000,
    term: 1 + Math.floor(rnd() * 50),
    freq: pick(["Weekly", "Fortnightly", "Monthly"]),
    extra: rnd() < 0.8 ? pick(extras) : Math.round(rnd() * 3000),
  });
}

// Start Early: Extra Super Calculator: weekly (dollars), ret, ctax,
// income (part of the return), itax, inflation (all fractions). The page
// calls inflation "wage", and defaults it to 3.7% where the sheet used 2.6%.
const sup = [
  { weekly: 20, ret: 0.09, ctax: 0.15, income: 0.03, itax: 0.15, inflation: 0.026 }, // the sheet's example
  { weekly: 20, ret: 0.09, ctax: 0.15, income: 0.03, itax: 0.15, inflation: 0.037 },
  { weekly: 0, ret: 0.09, ctax: 0.15, income: 0.03, itax: 0.15, inflation: 0.026 },
  { weekly: 50, ret: 0, ctax: 0.15, income: 0, itax: 0.15, inflation: 0.026 },
  { weekly: 50, ret: 0.0045, ctax: 0.15, income: 0.03, itax: 0.15, inflation: 0.026 }, // return after tax is exactly 0
  { weekly: 2000, ret: 0.2, ctax: 0, income: 0, itax: 0, inflation: 0 },
  { weekly: 2000, ret: 0.2, ctax: 0.5, income: 0.2, itax: 0.5, inflation: 0.1 },
  { weekly: 1, ret: 0.07, ctax: 0.15, income: 0.07, itax: 0.15, inflation: 0.025 },
];
while (sup.length < 40) {
  const ret = pick([0, 0.03, 0.05, 0.06, 0.07, 0.08, 0.09, 0.1, 0.12, 0.2]);
  sup.push({
    weekly: rnd() < 0.7 ? pick([5, 10, 20, 25, 50, 100, 250, 500]) : Math.round(rnd() * 200000) / 100,
    ret,
    ctax: pick([0, 0.15, 0.15, 0.3, 0.47]),
    income: Math.round(rnd() * ret * 1000) / 1000,
    itax: pick([0, 0.15, 0.15, 0.3, 0.5]),
    inflation: pick([0, 0.025, 0.026, 0.037, 0.05]),
  });
}

// Rent vs Buy – The Wealth Test: the sheet's inputs (dollars, fractions, whole
// years; costs a year, rent a week). Its loan is always price less deposit.
const rentBuy = [
  { price: 600000, deposit: 50000, rate: 0.065, term: 30, years: 30, costs: 5000, costRise: 0.025, rent: 450, rentRise: 0.03, ret: 0.09, growth: 0.03 }, // the sheet's example
  { price: 600000, deposit: 50000, rate: 0.065, term: 25, years: 30, costs: 5000, costRise: 0.025, rent: 450, rentRise: 0.03, ret: 0.09, growth: 0.04 }, // the page's
  { price: 600000, deposit: 50000, rate: 0.065, term: 25, years: 25, costs: 5000, costRise: 0.03, rent: 450, rentRise: 0.03, ret: 0.09, growth: 0.04 }, // the brief's
  { price: 600000, deposit: 50000, rate: 0, term: 25, years: 30, costs: 5000, costRise: 0.025, rent: 450, rentRise: 0.03, ret: 0.09, growth: 0.04 },
  { price: 600000, deposit: 50000, rate: 0.065, term: 25, years: 30, costs: 5000, costRise: 0, rent: 450, rentRise: 0, ret: 0, growth: 0 },
  { price: 600000, deposit: 600000, rate: 0.065, term: 25, years: 30, costs: 5000, costRise: 0.025, rent: 450, rentRise: 0.03, ret: 0.07, growth: 0.04 }, // no loan
  { price: 600000, deposit: 0, rate: 0.065, term: 40, years: 1, costs: 5000, costRise: 0.025, rent: 450, rentRise: 0.03, ret: 0.09, growth: 0.04 },
  { price: 600000, deposit: 120000, rate: 0.065, term: 1, years: 40, costs: 5000, costRise: 0.025, rent: 450, rentRise: 0.03, ret: 0.09, growth: 0.04 },
  { price: 600000, deposit: 120000, rate: 0.06, term: 30, years: 10, costs: 0, costRise: 0, rent: 0, rentRise: 0, ret: 0.08, growth: 0.05 },
  { price: 500000, deposit: 100000, rate: 0.05, term: 30, years: 40, costs: 4000, costRise: 0.025, rent: 900, rentRise: 0.04, ret: 0.07, growth: 0.03 }, // owning cheaper from the start
];
while (rentBuy.length < 40) {
  const price = pick([350000, 500000, 600000, 850000, 1200000, 2500000]);
  rentBuy.push({
    price,
    deposit: Math.round(price * pick([0.05, 0.1, 0.2, 0.2, 0.35, 0.6])),
    rate: Math.round(rnd() * 1000) / 10000,
    term: pick([10, 15, 20, 25, 30, 30, 40]),
    years: 1 + Math.floor(rnd() * 40),
    costs: Math.round(rnd() * 15000),
    costRise: Math.round(rnd() * 60) / 1000,
    rent: 200 + Math.round(rnd() * 1000),
    rentRise: Math.round(rnd() * 60) / 1000,
    ret: Math.round(rnd() * 130) / 1000,
    growth: Math.round(rnd() * 80) / 1000,
  });
}

const here = (name) => new URL(name, import.meta.url);
writeFileSync(here("mortgage-inputs.json"), JSON.stringify(mortgage, null, 1) + "\n");
writeFileSync(here("super-inputs.json"), JSON.stringify(sup, null, 1) + "\n");
writeFileSync(here("rent-vs-buy-inputs.json"), JSON.stringify(rentBuy, null, 1) + "\n");
console.log(`${mortgage.length} mortgage cases, ${sup.length} super cases, ${rentBuy.length} rent-vs-buy cases`);
