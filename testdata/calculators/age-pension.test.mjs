// /tools/age-pension (static/js/age-pension.js) against the rules from 20
// September 2026. The published cut-offs follow from LAW's figures:
// income $2,701.40 a fortnight single and $4,128.00 couple, assets (rounded
// up to the next $250) $745,750 single homeowner, $1,012,750 single
// non-homeowner and $1,121,000 couple homeowner. Other figures are worked
// by hand from the rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { LAW, deemed, pension, cutoffs } = require("../../static/js/age-pension.js");

const single = (o) => pension({ couple: false, homeowner: true, financial: 0, other: 0, work: [0, 0], income: 0, ...o });
const couple = (o) => pension({ couple: true, homeowner: true, financial: 0, other: 0, work: [0, 0], income: 0, ...o });
const up250 = (v) => Math.ceil(v / 250) * 250;

test("the law is from 20 September 2026", () => {
  assert.equal(LAW.from, "20 September 2026");
  assert.equal(LAW.max.single, 123770);
  assert.equal(LAW.max.couple, 2 * 93300);
});

test("the published cut-offs follow from the law", () => {
  assert.equal(Math.round(cutoffs(false, true).income * 100) / 100, 2701.4);
  assert.equal(Math.round(cutoffs(true, true).income * 100) / 100, 4128);
  assert.equal(up250(cutoffs(false, true).assets), 745750);
  assert.equal(up250(cutoffs(false, false).assets), 1012750);
  assert.equal(up250(cutoffs(true, true).assets), 1121000);
});

test("the full pension with nothing else", () => {
  const r = single({});
  assert.equal(r.rate, 1237.7);
  assert.equal(r.test, "");
  assert.equal(couple({}).rate, 1866);
  assert.equal(couple({}).each, 933);
});

test("deeming", () => {
  assert.equal(deemed(66800, false), 1169);
  assert.equal(deemed(100000, false), 1169 + 1245);
  assert.equal(deemed(110600, true), 1935.5);
  assert.equal(single({ financial: 100000 }).deemed, 92.85);
});

test("the income test", () => {
  assert.equal(single({ income: 226 }).rate, 1237.7);
  assert.equal(single({ income: 526 }).rate, 1087.7);
  assert.equal(single({ income: 526 }).test, "income");
  assert.equal(single({ income: 2701.4 }).rate, 0);
  assert.equal(couple({ income: 596 }).rate, 1766, "50 cents a dollar combined");
});

test("the Work Bonus, for each person's own pay", () => {
  assert.equal(single({ work: [500, 0] }).rate, 1237.7, "$200 counted, under the free area");
  assert.equal(single({ work: [1000, 0] }).rate, 1000.7);
  assert.equal(single({ work: [0, 5000] }).rate, 1237.7, "a single person has no partner");
  assert.equal(couple({ work: [300, 300] }).rate, 1866);
  assert.equal(couple({ work: [796, 0] }).rate, 1816);
});

test("the assets test", () => {
  assert.equal(single({ other: 433000 }).rate, 937.7);
  assert.equal(single({ other: 433000 }).test, "assets");
  assert.equal(single({ other: 433000, financial: 0 }).assets, 433000);
  assert.equal(single({ homeowner: false, other: 700000 }).rate, 937.7);
  assert.equal(couple({ other: 600000 }).rate, 1563);
  assert.equal(couple({ homeowner: false, other: 866000 }).rate, 1566);
  assert.equal(single({ other: 750000 }).rate, 0);
});

test("financial assets count under both tests, and the lower applies", () => {
  // $500,000 deems 66,800 at 1.75% + 433,200 at 3.75% = $17,414 a year,
  // $669.77 a fortnight: income test 1237.70 - 221.88 = 1015.82. Assets
  // test 1237.70 - 3 x 167 = 736.70, the lower.
  const r = single({ financial: 500000 });
  assert.equal(r.deemed, 669.77);
  assert.equal(r.incomeRate, 1015.82);
  assert.equal(r.assetsRate, 736.7);
  assert.equal(r.rate, 736.7);
  assert.equal(r.test, "assets");
});
