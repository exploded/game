// /tools/income-tax (static/js/income-tax.js) against the 2026-27 rules:
// resident rates nil to $18,200, 15% to $45,000, 30% to $135,000, 37% to
// $190,000, 45% above; LITO $700 less 5c a dollar over $37,500 and 1.5c
// over $45,000; Medicare levy 2% with the single low-income threshold of
// $28,011 and a 10% shade-in; HELP 15c a dollar over $69,528, $9,028 plus
// 17c over $129,717, 10% of the whole from $186,051. Expected figures are
// worked by hand from those rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { LAW, tax, marginal, salary } = require("../../static/js/income-tax.js");

const res = (income, help = false) => tax({ income, resident: true, help });

test("the law is 2026-27's", () => {
  assert.equal(LAW.year, "2026–27");
  assert.deepEqual(LAW.resident.map((b) => b[0]), [0, 18200, 45000, 135000, 190000]);
  assert.equal(LAW.resident[1][1], 1500, "15% since 1 July 2026");
  assert.equal(LAW.sg, 1200);
});

test("resident tax at each bracket's top", () => {
  assert.equal(res(18200).tax, 0);
  assert.equal(res(45000).gross, 4020);
  assert.equal(res(135000).gross, 31020);
  assert.equal(res(190000).gross, 51370);
  assert.equal(res(200000).gross, 55870);
  assert.equal(res(100000).tax, 20520, "no LITO at $100,000");
});

test("the low income tax offset", () => {
  assert.equal(res(37500).lito, 700);
  assert.equal(res(45000).lito, 325);
  assert.equal(res(45000).tax, 3695);
  assert.equal(res(50000).lito, 250);
  assert.equal(res(55555).lito, 166.67, "rounded down to a cent");
  assert.equal(res(66666).lito, 0.01);
  assert.equal(res(66667).lito, 0);
  // No tax up to $22,866: 15% of $4,666 is $699.90, under the offset.
  assert.equal(res(22866).tax, 0);
  assert.equal(res(22867).tax, 0.05);
  assert.equal(res(20000).lito, 270, "never more than the tax");
});

test("the Medicare levy and its low-income reduction", () => {
  assert.equal(res(28011).medicare, 0);
  assert.equal(res(30000).medicare, 198.9);
  assert.equal(res(35013).medicare, 700.2);
  assert.equal(res(35014).medicare, 700.28);
  assert.equal(res(100000).medicare, 2000);
});

test("HELP repayments", () => {
  assert.equal(res(69527, true).help, 0);
  assert.equal(res(69528, true).help, 0);
  assert.equal(res(100000, true).help, 4570.8);
  assert.equal(res(129717, true).help, 9028.35);
  assert.equal(res(150000, true).help, 9028 + 0.17 * 20283);
  assert.equal(res(186051, true).help, 18605.1);
  assert.equal(res(200000, true).help, 20000);
  assert.equal(res(100000, false).help, 0);
});

test("foreign residents: 30% from the first dollar, no LITO or Medicare", () => {
  const r = tax({ income: 50000, resident: false, help: false });
  assert.equal(r.tax, 15000);
  assert.equal(r.lito, 0);
  assert.equal(r.medicare, 0);
  assert.equal(tax({ income: 200000, resident: false }).tax, 40500 + 20350 + 4500);
});

test("take-home pay adds up", () => {
  const r = res(85000, true);
  assert.equal(r.tax, 4020 + 12000);
  assert.equal(r.medicare, 1700);
  assert.equal(r.help, 2320.8);
  assert.equal(r.takeHome, 85000 - 16020 - 1700 - 2320.8);
});

test("cents of salary are dropped, as the ATO does", () => {
  assert.equal(res(45000.99).gross, 4020);
});

test("salary per period and super", () => {
  assert.deepEqual(salary(85000, "year", false), { income: 85000, super: 10200 });
  assert.deepEqual(salary(1000, "week", false), { income: 52000, super: 6240 });
  assert.deepEqual(salary(5000, "month", false), { income: 60000, super: 7200 });
  assert.deepEqual(salary(112000, "year", true), { income: 100000, super: 12000 });
});

test("marginal rates", () => {
  assert.equal(marginal({ income: 100000, resident: true }), 0.32);
  assert.equal(marginal({ income: 100000, resident: true, help: true }), 0.47);
  assert.equal(marginal({ income: 50000, resident: true }), 0.335, "30% + 2% + 1.5% LITO taper");
  assert.equal(marginal({ income: 10000, resident: true }), 0);
});
