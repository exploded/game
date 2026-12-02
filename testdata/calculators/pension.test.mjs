// /tools/pension (static/js/pension.js) against Rach Todman's spreadsheet,
// "CPW_Minimum_Pension_Payment_Calculator.xlsx".
//
// pension-excel.json holds what Excel shows (age band F12, rate F15, payment
// F18) for every age the sheet allows (18 to 120) at its example $500,000,
// and for both ends of each age band at balances that land on a $5, have
// cents or are very large. Captured over COM on 2 December 2026
// (excel/excel-capture.ps1 -Pension, which says how to rerun it). The
// spreadsheet itself isn't in git.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { RATES, minimum, MIN_AGE, MAX_AGE } = require("../../static/js/pension.js");

const xl = JSON.parse(readFileSync(new URL("pension-excel.json", import.meta.url), "utf8"));

test("every case matches Excel", () => {
  const ages = new Set(xl.map((c) => c.age));
  assert.equal(ages.size, MAX_AGE - MIN_AGE + 1, "every age the sheet allows");
  for (const c of xl) {
    const at = `age ${c.age}, $${c.balance}`;
    const r = minimum(c.age, c.balance);
    assert.equal(r.name, c.band, at);
    assert.equal(r.rate, c.rate, at);
    assert.equal(r.payment, c.payment, at);
  }
});

test("the rates are the law's (SIS Regulations, Schedule 7)", () => {
  assert.deepEqual(RATES.map((r) => [r[0], r[2]]), [
    [0, 400], [65, 500], [75, 600], [80, 700], [85, 900], [90, 1100], [95, 1400],
  ]);
});

test("a payment on a $5 rounds up", () => {
  assert.equal(minimum(60, 125).payment, 10); // $5
  assert.equal(minimum(60, 124.99).payment, 0); // $4.9996
  assert.equal(minimum(70, 1500).payment, 80); // $75
});
