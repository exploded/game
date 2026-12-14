// The scam check's rules (static/js/scamcheck.js) and the Scam Smart quiz's
// marking (static/js/scamtrain.js), run on the real data: scam-bank.json is
// kept up to date by TestScamBankFile in internal/handler/scam_test.go. The
// rules are explained at the top of internal/handler/scam.go.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { assess } = require("../../static/js/scamcheck.js");
const { mark, band } = require("../../static/js/scamtrain.js");
const bank = require("./scam-bank.json");
const B = bank.check, QS = B.questions;
const at = Object.fromEntries(QS.map((q, i) => [q.id, i]));
const strong = new Set(B.signs.filter(s => s.strong).map(s => s.key));

// clear is an answer to every question that carries no sign and no tag.
const clear = QS.map(q => q.o.findIndex(o => !o.sign && !o.tag));
function answers(change = {}) {
    const a = clear.slice();
    for (const [id, i] of Object.entries(change)) a[at[id]] = i;
    return a;
}
// pick is the index of the option with that text.
const pick = (id, text) => QS[at[id]].o.findIndex(o => o.t === text);

test("every question has an answer with nothing to flag, and together they are green", () => {
    assert.ok(clear.every(i => i >= 0));
    const r = assess(B, answers(), []);
    assert.equal(r.level, "green");
    assert.deepEqual(r.signs, []);
    assert.equal(r.affected, false);
    assert.deepEqual(r.urgent, []);
});

test("any one strong sign alone is red", () => {
    let seen = 0;
    QS.forEach(q => q.o.forEach((o, i) => {
        if (!strong.has(o.sign)) return;
        seen++;
        const r = assess(B, answers({ [q.id]: i }), []);
        assert.equal(r.level, "red", `${q.id}: ${o.t}`);
        assert.equal(r.signs[0], o.sign);
    }));
    assert.equal(seen, strong.size);
});

test("one or two other signs are amber, three are red", () => {
    const one = assess(B, answers({ s3: pick("s3", "Yes") }), []);
    assert.deepEqual([one.level, one.signs], ["amber", ["pressure"]]);
    const two = assess(B, answers({ s3: pick("s3", "Yes"), s6: pick("s6", "No") }), []);
    assert.deepEqual([two.level, two.signs], ["amber", ["pressure", "unverified"]]);
    const three = assess(B, answers({ s3: pick("s3", "Yes"), s6: pick("s6", "No"), s2: pick("s2", "Pay an unexpected invoice") }), []);
    assert.equal(three.level, "red");
    assert.equal(three.strong, 0);
});

test("a request for money out of the blue is a sign; from someone known it is not", () => {
    const cold = assess(B, answers({ s1: pick("s1", "Telephone call"), s2: pick("s2", "Transfer or invest money") }), []);
    assert.deepEqual([cold.level, cold.signs], ["amber", ["coldmoney"]]);
    const known = assess(B, answers({ s1: pick("s1", "Someone I already know"), s2: pick("s2", "Transfer or invest money") }), []);
    assert.equal(known.level, "green");
    const noMoney = assess(B, answers({ s1: pick("s1", "Telephone call") }), []);
    assert.equal(noMoney.level, "green");
});

test("unsure answers count once, and never as nothing", () => {
    const r = assess(B, answers({ s3: pick("s3", "Unsure"), s5: pick("s5", "Unsure"), s7: pick("s7", "Unsure") }), []);
    assert.deepEqual([r.level, r.signs], ["amber", ["unsure"]]);
});

test("walking every set of answers: the level always follows the signs", () => {
    const counts = { red: 0, amber: 0, green: 0 };
    const a = QS.map(() => 0);
    for (;;) {
        const r = assess(B, a, []);
        const strongN = r.signs.filter(k => strong.has(k)).length;
        const want = strongN > 0 || r.signs.length >= 3 ? "red" : r.signs.length ? "amber" : "green";
        assert.equal(r.level, want);
        if (r.level === "green") assert.equal(r.signs.length, 0);
        // Strong signs are listed first.
        assert.deepEqual(r.signs.slice(0, strongN).every(k => strong.has(k)), true);
        counts[r.level]++;
        let i = 0;
        while (i < a.length && ++a[i] === QS[i].o.length) a[i++] = 0;
        if (i === a.length) break;
    }
    assert.ok(counts.red > 0 && counts.amber > 0 && counts.green > 0, JSON.stringify(counts));
});

test("having already shared something adds its steps at every level, bank first, and never changes the level", () => {
    const yes = pick("s8", "Yes");
    for (const [change, level] of [[{}, "green"], [{ s3: pick("s3", "Yes") }, "amber"], [{ s5: pick("s5", "Yes") }, "red"]]) {
        const before = assess(B, answers(change), []);
        assert.equal(before.level, level);
        const r = assess(B, answers({ ...change, s8: yes }), ["access", "id"]);
        assert.equal(r.level, level);
        assert.equal(r.affected, true);
        assert.deepEqual(r.urgent, ["bank", "device", "passwords", "idcare"]);
    }
    // Nothing ticked still gives steps.
    assert.deepEqual(assess(B, answers({ s8: yes }), []).urgent, B.sharedDefault);
    // Each thing shared gives at least one step, and "No" gives none even if keys are passed.
    for (const s of B.shared) assert.ok(assess(B, answers({ s8: yes }), [s.key]).urgent.length > 0);
    assert.deepEqual(assess(B, answers(), ["money"]).urgent, []);
});

test("the quiz is marked against the bank, and a skipped question is wrong", () => {
    const quiz = bank.training.quiz;
    const right = quiz.map(q => q.answer);
    assert.deepEqual(mark(quiz, right), { score: quiz.length, of: quiz.length, wrong: [] });
    const two = right.slice();
    two[0] = (two[0] + 1) % quiz[0].o.length;
    two.length = quiz.length - 1; // the last one skipped
    assert.deepEqual(mark(quiz, two), { score: quiz.length - 2, of: quiz.length, wrong: [0, quiz.length - 1] });
});

test("no score is described as being safe from scams", () => {
    for (let s = 0; s <= 10; s++) assert.doesNotMatch(band(s, 10), /safe|immune|proof|expert/i);
    assert.equal(band(10, 10), "Every one right");
    assert.equal(band(3, 10), "Worth another look");
});
