// The Investment Risk Profile's scoring (static/js/risk.js), run on the real
// questions and profiles: risk-bank.json is kept up to date by
// TestRiskBankFile in internal/handler/risk_test.go. The rules are explained
// at the top of internal/handler/risk.go.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const risk = require("../../static/js/risk.js");
const bank = require("./risk-bank.json");
const QS = bank.questions, PS = bank.profiles, N = PS.length;
const at = Object.fromEntries(QS.map((q, i) => [q.id, i]));

// top is each question's most risky answer (the last one that counts).
const top = QS.map(q => q.o.map((o, i) => [o, i]).filter(([o]) => !o.skip).at(-1)[1]);

// answers is the top answer to every question, with the given ones changed
// (question id: option index, -1 for "still not sure").
function answers(change = {}) {
    const a = top.slice();
    for (const [id, i] of Object.entries(change)) a[at[id]] = i;
    return a;
}
function run(a, choice) {
    const s = risk.score(QS, PS, a);
    return { s, ...risk.suggest(s, N, choice) };
}

test("the top answer to everything is the last profile, with nothing to explain", () => {
    const r = run(answers());
    assert.equal(r.level, N);
    assert.equal(r.by, "comfort");
    assert.deepEqual(r.conflicts, []);
});

test("money needed within 12 months caps the result at the first profile, however keen", () => {
    const r = run(answers({ r01: 0 }));
    assert.equal(r.level, 1);
    assert.equal(r.by, "time");
    assert.ok(r.conflicts.includes("time-cap"));
});

test("each timeframe caps at the highest profile whose minimum fits", () => {
    for (let i = 0; i < QS[at.r01].o.length; i++) {
        const years = QS[at.r01].o[i].v;
        const want = Math.max(1, ...PS.map((p, j) => (p.minYears <= years ? j + 1 : 1)));
        assert.equal(run(answers({ r01: i })).s.timeCap, want, `${years} years`);
    }
    // "Not sure" counts as the cautious answer.
    assert.equal(run(answers({ r01: -1 })).s.timeCap, risk.capForYears(PS, QS[at.r01].unsure));
    assert.ok(run(answers({ r01: -1 })).s.unsure.includes("r01"));
});

test("not being able to afford a fall caps the result, more so on both counts", () => {
    const one = run(answers({ r06: 0 }));
    assert.equal(one.level, QS[at.r06].o[0].v);
    assert.equal(one.by, "means");
    assert.ok(one.conflicts.includes("means-cap"));
    const both = run(answers({ r06: 0, r09: 0 }));
    assert.equal(both.level, QS[at.r06].o[0].v - 1);
});

test("knowledge never moves the result", () => {
    for (const base of [{}, { r02: 0, r08: 0, r10: 0 }, { r04: 1, r05: 2, r07: 2 }, { r01: 2 }]) {
        const levels = QS[at.r03].o.map((_, i) => run(answers({ ...base, r03: i }), "protect").level);
        assert.equal(new Set(levels).size, 1, JSON.stringify(base));
    }
});

test("Rob's example (maximum growth, but sell after a fall) is a conflict to settle, not a profile", () => {
    const a = answers({ r02: 0, r08: 0, r10: 0 });
    const s = risk.score(QS, PS, a);
    assert.ok(s.conflicts.includes("goals-falls"));
    // Going with the falls answers stays with tolerance; going with the
    // goals meets halfway, never at the goals' own level.
    assert.equal(risk.suggest(s, N, "protect").level, 1);
    assert.equal(risk.suggest(s, N, "grow").level, risk.roundCautious((s.T + s.G) / 2, N));
    assert.ok(risk.suggest(s, N, "grow").level < N);
    // Goals one level above tolerance is no conflict.
    assert.ok(!run(answers({ r02: 2, r08: 2, r10: 2, r04: 2, r05: 3, r07: 3 })).conflicts.includes("goals-falls"));
});

test("calm after a sharp fall but not a long one is pointed out", () => {
    assert.ok(run(answers({ r02: 2, r08: 1 })).conflicts.includes("fall-wait"));
    assert.ok(run(answers({ r02: 2, r08: 0 })).conflicts.includes("fall-wait"));
    assert.ok(!run(answers({ r02: 2, r08: 2 })).conflicts.includes("fall-wait"));
    assert.ok(!run(answers({ r02: 1, r08: 0 })).conflicts.includes("fall-wait"));
});

test("protecting the $100,000 and maximising growth together is pointed out", () => {
    assert.ok(run(answers({ r04: 0 })).conflicts.includes("protect-max"));
    assert.ok(run(answers({ r04: 0, r07: 0 })).conflicts.includes("protect-max")); // r05 still at the top
    assert.ok(!run(answers({ r04: 0, r05: 3, r07: 3 })).conflicts.includes("protect-max"));
    assert.ok(!run(answers({ r04: 1 })).conflicts.includes("protect-max"));
});

test("an answer that counts for nothing leaves the rest alone", () => {
    const skip = QS[at.r10].o.findIndex(o => o.skip);
    const s = risk.score(QS, PS, answers({ r10: skip }));
    assert.equal(s.T, (QS[at.r02].o[top[at.r02]].v + QS[at.r08].o[top[at.r08]].v) / 2);
});

test("levels are six equal bands, a boundary going to the lower one", () => {
    // Every answer at one level gives that level.
    for (let level = 1; level <= N; level++) assert.equal(risk.roundCautious(level, N), level);
    // The bands are 5/6 wide: Defensive up to 1.83, Aggressive from 5.17.
    assert.equal(risk.roundCautious(1 + 5 / 6, N), 1);
    assert.equal(risk.roundCautious(1.84, N), 2);
    assert.equal(risk.roundCautious(1 + 25 / 6, N), 5);
    assert.equal(risk.roundCautious(5.17, N), 6);
    assert.equal(risk.roundCautious(0, N), 1);
    assert.equal(risk.roundCautious(9, N), N);
    assert.equal(risk.stepDown(1), 1);
    assert.equal(risk.stepDown(4), 3);
    assert.equal(risk.fy(2009), "2008–09");
    assert.equal(risk.fy(2000), "1999–00");
});

// Every answer set to the scored questions (knowledge left at its first
// answer, which changes nothing): v6.0's faults don't come back. Its
// Defensive came out in 23 of its 9,600 answer sets (0.24%), and money needed
// within a year could still come out Growth.
test("every profile is reachable, and money needed soon never goes above the first", () => {
    const ids = ["r01", "r02", "r04", "r05", "r06", "r07", "r08", "r09", "r10"];
    const all = Array(N + 1).fill(0), free = Array(N + 1).fill(0);
    let soonAbove = 0, calm = 0;
    const a = answers({ r03: 0 });
    (function walk(k) {
        if (k === ids.length) {
            const s = risk.score(QS, PS, a);
            const r = risk.suggest(s, N, s.conflicts.includes("goals-falls") ? "protect" : null);
            all[r.level]++;
            // With time and money on their side, only comfort decides.
            if (a[at.r01] === top[at.r01] && a[at.r06] === top[at.r06] && a[at.r09] === top[at.r09]) free[r.level]++;
            if (a[at.r01] === 0 && r.level > 1) soonAbove++;
            if (!r.conflicts.length) calm++;
            return;
        }
        const q = at[ids[k]];
        for (let i = 0; i < QS[q].o.length; i++) { a[q] = i; walk(k + 1); }
    })(0);
    assert.equal(soonAbove, 0);
    assert.ok(calm > 0, "some answer sets have nothing to explain");
    const sum = xs => xs.reduce((x, y) => x + y, 0);
    for (let level = 1; level <= N; level++) {
        assert.ok(all[level] > 0, `${PS[level - 1].key} never comes out`);
        assert.ok(free[level] / sum(free) > 0.01, `${PS[level - 1].key}: ${free[level]} of ${sum(free)} when only comfort decides`);
    }
});
