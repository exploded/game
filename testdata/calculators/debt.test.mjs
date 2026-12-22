// /tools/debt (static/js/debt.js): the Debt Payoff Calculator's sums.
//
// The figures here are our own: cases worked by hand, and a second
// implementation of the same rules (in BigInt, laid out differently) run
// over a few hundred random sets of debts. On 22 December 2026 the script
// was also checked, outside git, against a spreadsheet of the same method:
// docs/project-notes.md says how. Nothing from that spreadsheet is here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { MAX_MONTHS, monthInterest, payOrder, plan, payoffMonth, timeText } = require("../../static/js/debt.js");

// debt takes dollars, a percentage and dollars a month.
const debt = (bal, rate, pay) => ({ bal: Math.round(bal * 100), rate: Math.round(rate * 1000), pay: Math.round(pay * 100) });
const STRATEGIES = ["balance", "rate", "entered", "none"];

test("a month's interest is a twelfth of the yearly rate, rounded half up to the cent", () => {
  assert.equal(monthInterest(100000, 12000), 1000);   // $1,000 at 12%: $10.00
  assert.equal(monthInterest(63456, 12000), 635);     // $634.56 at 12%: $6.3456
  assert.equal(monthInterest(440000, 13000), 4767);   // $4,400 at 13%: $47.6667
  assert.equal(monthInterest(60000, 10), 1);          // exactly half a cent rounds up
  assert.equal(monthInterest(59999, 10), 0);
  assert.equal(monthInterest(90000, 0), 0);
});

test("one debt, worked by hand", () => {
  // $1,000 at 12% a year, $100 a month. Interest each month is 1% of the
  // balance: 10.00, 9.10, 8.19, 7.27, 6.35, 5.41, 4.46, 3.51, 2.54, 1.57 and
  // 0.58, so the eleventh payment is the $58.40 left plus 58 cents.
  const r = plan([debt(1000, 12, 100)], 0, "balance", 0);
  assert.equal(r.months, 11);
  assert.equal(r.interest, 5898);
  assert.deepEqual(r.totals, [100000, 91000, 81910, 72729, 63456, 54091, 44632, 35078, 25429, 15683, 5840, 0]);
  assert.equal(r.rows[10].pays[0], 5898);
  assert.deepEqual(r.debts, [{ index: 0, months: 11, interest: 5898, first: 10000 }]);

  // With nothing else to clear, the order makes no difference, and paying
  // only the repayment is the same plan.
  for (const s of STRATEGIES) assert.deepEqual(plan([debt(1000, 12, 100)], 0, s, 0), r, s);

  // In today's dollars each month's interest is worth a little less.
  const months = [1000, 910, 819, 727, 635, 541, 446, 351, 254, 157, 58];
  const today = months.reduce((sum, cents, i) => sum + cents / Math.pow(1.025, (i + 1) / 12), 0);
  const real = plan([debt(1000, 12, 100)], 0, "balance", 0.025);
  assert.ok(Math.abs(real.interestToday - today) < 1e-9);
  assert.ok(real.interestToday < real.interest);
  assert.equal(r.interestToday, r.interest);
});

test("two debts, worked by hand: the extra moves on in the month a debt is cleared", () => {
  // A: $300 with no interest, $100 a month. B: $1,000 at 12%, $50 a month.
  // $100 extra, lowest balance first, so $250 goes out every month.
  //   1: A gets 100 + the extra 100 (100 left); B 50          B: 1000 + 10.00 - 50  = 960.00
  //   2: A needs only its 100; the extra goes to B (150)      B:  960 +  9.60 - 150 = 819.60
  //   3: A's 100 has moved to B too (250)                     B: 819.60 + 8.20 - 250 = 577.80
  //   4:                                                      B: 577.80 + 5.78 - 250 = 333.58
  //   5:                                                      B: 333.58 + 3.34 - 250 =  86.92
  //   6: B owes 86.92 + 0.87 = 87.79 and is cleared
  const debts = [debt(300, 0, 100), debt(1000, 12, 50)];
  const r = plan(debts, 10000, "balance", 0);
  assert.equal(r.months, 6);
  assert.equal(r.interest, 3779);
  assert.deepEqual(r.rows.map((row) => row.pays), [[20000, 5000], [10000, 15000], [0, 25000], [0, 25000], [0, 25000], [0, 8779]]);
  assert.deepEqual(r.totals, [130000, 106000, 81960, 57780, 33358, 8692, 0]);
  assert.deepEqual(r.debts, [
    { index: 0, months: 2, interest: 0, first: 20000 },
    { index: 1, months: 6, interest: 3779, first: 5000 },
  ]);

  // Highest rate first sends the extra to B from the start.
  const byRate = plan(debts, 10000, "rate", 0);
  assert.deepEqual(byRate.debts.map((d) => d.index), [1, 0]);
  assert.deepEqual(byRate.rows[0].pays, [10000, 15000]);
  assert.ok(byRate.interest < r.interest);

  // Repayments only: A takes 3 months, and B's $50 is never added to.
  const none = plan(debts, 10000, "none", 0);
  assert.deepEqual(none.rows[0].pays, [10000, 5000]);
  assert.deepEqual(none.rows[3].pays, [0, 5000]);
  assert.equal(none.debts[0].months, 3);
  assert.equal(none.months, 23);
  assert.ok(none.interest > r.interest);
});

test("ties: equal balances go higher rate first, equal rates lower balance first", () => {
  const debts = [debt(500, 5, 20), debt(500, 19, 20), debt(200, 5, 20), debt(500, 19, 20)];
  assert.deepEqual(payOrder(debts, "balance"), [2, 1, 3, 0]);
  assert.deepEqual(payOrder(debts, "rate"), [1, 3, 2, 0]);
  assert.deepEqual(payOrder(debts, "entered"), [0, 1, 2, 3]);
  assert.deepEqual(payOrder(debts, "none"), [0, 1, 2, 3]);
});

test("a repayment that doesn't cover the interest lets the debt grow", () => {
  // $10,000 at 24% is $200 of interest in the first month.
  const stuck = [debt(10000, 24, 100)];
  const none = plan(stuck, 0, "none", 0);
  assert.equal(none.months, null);
  assert.equal(none.totals[1], 1010000);
  assert.equal(none.rows.length, MAX_MONTHS);
  assert.equal(none.totals.length, MAX_MONTHS + 1);
  assert.equal(none.debts[0].months, null);

  // Beside a debt that is being cleared, it grows until that debt's
  // repayment reaches it.
  const debts = [debt(10000, 24, 100), debt(2000, 10, 400)];
  const r = plan(debts, 0, "balance", 0);
  assert.equal(r.debts[0].index, 1);
  assert.ok(r.totals[1] < r.totals[0]);
  assert.ok(r.months > r.debts[0].months);
  assert.equal(plan(debts, 0, "none", 0).months, null);
});

test("a debt with no interest and one with no repayment", () => {
  const free = plan([debt(900, 0, 100)], 0, "none", 0);
  assert.equal(free.months, 9);
  assert.equal(free.interest, 0);

  // No repayment of its own: only the extra ever reaches it.
  const none = plan([debt(900, 0, 0)], 5000, "none", 0);
  assert.equal(none.months, null);
  assert.equal(plan([debt(900, 0, 0)], 5000, "entered", 0).months, 18);

  // Nothing owing is no plan at all.
  const nothing = plan([], 5000, "balance", 0);
  assert.equal(nothing.months, 0);
  assert.equal(nothing.interest, 0);
});

test("the debts the page opens with", () => {
  // debt.js's EXAMPLE and the Assumptions list in debt.html.
  const debts = [debt(9500, 20.99, 240), debt(14000, 8.5, 350), debt(6000, 13.5, 180), debt(900, 0, 100)];
  const byBalance = plan(debts, 20000, "balance", 0.025);
  const byRate = plan(debts, 20000, "rate", 0.025);
  const none = plan(debts, 20000, "none", 0.025);
  assert.deepEqual(byBalance.debts.map((d) => d.index), [3, 2, 0, 1]);
  assert.deepEqual(byRate.debts.map((d) => d.index), [0, 2, 1, 3]);
  assert.equal(byBalance.months, 35);
  assert.equal(byRate.months, 34);
  assert.equal(none.months, 68);
  assert.ok(byRate.interest < byBalance.interest && byBalance.interest < none.interest);
  assert.equal(byBalance.rows[0].pays.reduce((a, b) => a + b), 107000);
});

// reference is the same rules written another way: BigInt cents, interest
// added to every balance first, then each debt's own repayment, then what's
// left of the month's total handed down the order.
function reference(debts, extra, order, roll) {
  const d = debts.map((x) => ({ bal: BigInt(x.bal), rate: BigInt(x.rate), pay: BigInt(x.pay), interest: 0n, months: x.bal > 0 ? null : 0 }));
  const budget = d.reduce((sum, x) => sum + x.pay, 0n) + (roll ? BigInt(extra) : 0n);
  const owing = [];
  let months = null;
  for (let m = 1; m <= 600 && months === null; m++) {
    const live = d.filter((x) => x.bal > 0n);
    let left = budget;
    for (const x of live) {
      const i = (x.bal * x.rate * 2n + 1200000n) / 2400000n;
      x.interest += i;
      x.bal += i;
    }
    for (const x of live) {
      const p = x.bal < x.pay ? x.bal : x.pay;
      x.bal -= p;
      left -= p;
    }
    if (roll) {
      for (const i of order) {
        const x = d[i];
        if (!live.includes(x)) continue;
        const p = x.bal < left ? x.bal : left;
        x.bal -= p;
        left -= p;
      }
    }
    for (const x of live) if (x.bal === 0n) x.months = m;
    const total = d.reduce((sum, x) => sum + x.bal, 0n);
    owing.push(Number(total));
    if (total === 0n) months = m;
  }
  return { months, owing, debts: order.map((i) => ({ index: i, months: d[i].months, interest: Number(d[i].interest) })) };
}

test("random debts match a second implementation, cent for cent", () => {
  let seed = 7;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const pick = (a) => a[Math.floor(rnd() * a.length)];

  let runs = 0, finished = 0, months = 0;
  for (let c = 0; c < 300; c++) {
    const debts = [];
    const n = 1 + Math.floor(rnd() * 10);
    for (let i = 0; i < n; i++) {
      const bal = Math.round((100 + rnd() * pick([2000, 15000, 60000])) * 100) / 100;
      const rate = rnd() < 0.1 ? 0 : Math.round(rnd() * pick([8, 22, 30]) * 1000) / 1000;
      const interest = bal * rate / 1200;
      // Mostly a repayment that gets ahead of the interest; sometimes one
      // that doesn't, or none.
      const kind = rnd();
      const pay = kind < 0.07 ? interest * rnd() : kind < 0.1 ? 0 : interest + bal * (0.003 + rnd() * 0.05);
      debts.push(debt(bal, rate, pay));
    }
    if (n > 2 && c % 7 === 0) debts[1].bal = debts[0].bal;
    if (n > 2 && c % 7 === 3) debts[2].rate = debts[0].rate;
    const extra = Math.round(pick([0, 0, 50, 200, 1000, rnd() * 500]) * 100);
    const start = debts.reduce((sum, d) => sum + d.bal, 0);
    const budget = debts.reduce((sum, d) => sum + d.pay, 0) + extra;

    for (const s of STRATEGIES) {
      const tag = `set ${c}, ${s}`;
      const r = plan(debts, extra, s, 0);
      const ref = reference(debts, extra, payOrder(debts, s), s !== "none");
      runs++;
      months += r.rows.length;
      assert.equal(r.months, ref.months, tag);
      assert.deepEqual(r.debts.map(({ index, months, interest }) => ({ index, months, interest })), ref.debts, tag);
      assert.deepEqual(r.totals.slice(1), ref.owing, tag);
      assert.equal(r.totals[0], start, tag);

      // What's paid never comes to more than the month's total, and with a
      // roll-over it comes to exactly that until the last month.
      r.rows.forEach((row, m) => {
        const paid = row.pays.reduce((a, b) => a + b, 0);
        if (s === "none") assert.ok(paid <= budget - extra, tag);
        else if (m < r.rows.length - 1 || r.months === null) assert.equal(paid, budget, `${tag}, month ${m + 1}`);
        else assert.ok(paid <= budget, tag);
      });
      if (r.months !== null) {
        finished++;
        // Everything paid is the balances plus the interest.
        const paid = r.rows.reduce((sum, row) => sum + row.pays.reduce((a, b) => a + b, 0), 0);
        assert.equal(paid, start + r.interest, tag);
        assert.equal(r.interest, r.debts.reduce((sum, d) => sum + d.interest, 0), tag);
        assert.equal(Math.max(...r.debts.map((d) => d.months)), r.months, tag);
      }
    }
  }
  assert.equal(runs, 1200);
  assert.ok(finished > 700, `only ${finished} plans finished`);
  assert.ok(months > 50000, `only ${months} months compared`);
});

test("the pay-off month counts from next month", () => {
  const ym = (d) => [d.getFullYear(), d.getMonth() + 1, d.getDate()];
  assert.deepEqual(ym(payoffMonth(1, new Date(2026, 11, 22))), [2027, 1, 1]);
  assert.deepEqual(ym(payoffMonth(35, new Date(2026, 11, 22))), [2029, 11, 1]);
  // The 31st doesn't spill into the month after.
  assert.deepEqual(ym(payoffMonth(1, new Date(2027, 0, 31))), [2027, 2, 1]);
  assert.deepEqual(ym(payoffMonth(13, new Date(2026, 11, 31))), [2028, 1, 1]);
  assert.deepEqual(ym(payoffMonth(600, new Date(2026, 11, 22))), [2076, 12, 1]);
});

test("time reads in whole years and months", () => {
  assert.equal(timeText(0), "–");
  assert.equal(timeText(35), "2 years 11 months");
  assert.equal(timeText(12), "1 year");
  assert.equal(timeText(1), "1 month");
});
