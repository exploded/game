// The money quiz (static/js/quiz.js) and the Health Check-up
// (static/js/checkup.js): result bands, the confidence comparison, the
// learning path, area statuses and the knowledge-and-habits quadrants, at
// the edges Rob approved on 1 December 2026.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const quiz = require("../../static/js/quiz.js");
const check = require("../../static/js/checkup.js");

test("bands change at 40, 55, 70 and 85%", () => {
    const cases = [[100, "Strong financial foundations"], [85, "Strong financial foundations"],
        [84, "Well developed, with some opportunities"], [70, "Well developed, with some opportunities"],
        [69, "Building useful financial capability"], [55, "Building useful financial capability"],
        [54, "Important foundations to strengthen"], [40, "Important foundations to strengthen"],
        [39, "A useful place to begin"], [0, "A useful place to begin"]];
    for (const [pct, name] of cases) assert.equal(quiz.band(pct)[1], name, `${pct}%`);
});

test("confidence counts as ahead or behind only two or more steps out", () => {
    assert.equal(quiz.gap(5, 30), "above");  // very good, scored in the lowest range
    assert.equal(quiz.gap(4, 30), "above");
    assert.equal(quiz.gap(2, 30), "aligned");
    assert.equal(quiz.gap(1, 90), "below");
    assert.equal(quiz.gap(3, 90), "below");
    assert.equal(quiz.gap(4, 90), "aligned");
});

test("score counts right and not-sure answers, overall and by area", () => {
    const qs = [{ id: "a", area: "x", a: 0 }, { id: "b", area: "x", a: 1 }, { id: "c", area: "y", a: 2 }];
    const s = quiz.score(qs, { a: 0, b: -1, c: 0 });
    assert.equal(s.right, 1);
    assert.equal(s.unsure, 1);
    assert.deepEqual(s.per, { x: { r: 1, n: 2 }, y: { r: 0, n: 1 } });
});

test("the learning path is the weakest three areas, ties in order, none at full marks", () => {
    const per = { a: { r: 1, n: 2 }, b: { r: 0, n: 3 }, c: { r: 1, n: 2 }, d: { r: 2, n: 2 }, e: { r: 0, n: 1 } };
    assert.deepEqual(quiz.lowest(["a", "b", "c", "d", "e"], per), ["b", "e", "a"]);
    assert.deepEqual(quiz.lowest(["d"], per), []);
});

test("check-up areas: on track from 2.5, worth a look from 1.5", () => {
    assert.equal(check.status({ sum: 5, n: 2 })[0], "On track");      // 2.5
    assert.equal(check.status({ sum: 7, n: 3 })[0], "Worth a look");  // 2.33
    assert.equal(check.status({ sum: 3, n: 2 })[0], "Worth a look");  // 1.5
    assert.equal(check.status({ sum: 4, n: 3 })[0], "Start here");    // 1.33
    assert.equal(check.status({ sum: 0, n: 0 })[0], "Not yet investing");
});

test("the not-investing answer isn't scored", () => {
    const areas = [{ key: "habits" }];
    const qs = [{ id: "h1", area: "habits", s: [0, 1, 3, 3] }, { id: "h2", area: "habits", s: [0, 0, 3, 1] }];
    const sc = check.areaScores(areas, qs, { h1: -1, h2: 2 });
    assert.deepEqual(sc.habits, { sum: 3, max: 3, n: 1 });
    assert.equal(check.habits(sc), 1);
});

test("quadrants split at 60% on both axes", () => {
    assert.equal(check.quadrant(0.6, 0.6), "strong");
    assert.equal(check.quadrant(0.6, 0.59), "know");
    assert.equal(check.quadrant(0.59, 0.6), "instinct");
    assert.equal(check.quadrant(0.2, 0.2), "begin");
});
