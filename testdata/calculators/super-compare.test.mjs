// /tools/super-compare (static/js/super-compare.js) against Rach Todman's
// spreadsheet, "Super_Balance_Comparison_Calculator.xlsx".
//
// super-compare-excel.json holds the sheet's Data tab and, for every age it
// allows (15 to 110) and both genders, what Excel shows: the age groups, the
// averages and medians, the five percentiles, and the B26 sentence for
// balances of 0 and either side of each percentile. Captured over COM on
// 30 November 2026 (excel/excel-capture.ps1 -Compare, which says how to rerun
// it). The spreadsheet itself isn't in git.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { DATA, compare, MIN_AGE, MAX_AGE } = require("../../static/js/super-compare.js");

const xl = JSON.parse(readFileSync(new URL("super-compare-excel.json", import.meta.url), "utf8"));

test("the data is the sheet's", () => {
  assert.deepEqual(DATA.byAge, xl.byAge);
  assert.deepEqual(DATA.male, xl.male);
  assert.deepEqual(DATA.female, xl.female);
});

test("every age and gender matches Excel", () => {
  assert.equal(xl.cases.length, 2 * (MAX_AGE - MIN_AGE + 1));
  let sentences = 0;
  for (const c of xl.cases) {
    const at = `${c.gender} ${c.age}`;
    const r = compare(c.age, c.gender, 0);
    assert.equal(r.group, c.group, at);
    assert.equal(r.average, c.average, at);
    assert.equal(r.median, c.median, at);
    assert.equal(r.allAverage, c.allAverage, at);
    assert.equal(r.allMedian, c.allMedian, at);
    assert.equal("Percentile age group: " + r.pctGroup, c.pctGroup, at);
    assert.deepEqual(r.bands, c.bands, at);
    for (const s of c.sentences) {
      assert.equal(compare(c.age, c.gender, s.balance).sentence, s.sentence, `${at}, $${s.balance}`);
      sentences++;
    }
  }
  assert.equal(sentences, xl.cases.length * 11);
});

test("bands run from the lowest 10% to the top 10%", () => {
  const b = compare(60, "female", 0).bands;
  assert.equal(compare(60, "female", b[0] - 1).band, 0);
  assert.equal(compare(60, "female", b[0]).band, 1, "a balance on a percentile counts in the band above");
  assert.equal(compare(60, "female", b[4]).band, 5);
  assert.equal(compare(60, "female", 50e6).band, 5);
});
