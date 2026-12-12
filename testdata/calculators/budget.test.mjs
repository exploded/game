// /tools/budget (static/js/budget-calc.js): Rob's brief "Budgeting Without
// Missing Out". Each expense's yearly cost is spread over the paydays in a
// year and rounded up to the cent ($1,000 a year paid fortnightly is $38.47);
// the Bills allocation is the sum of those; transfers round up to whole
// dollars; Living money is what's left. The head start is checked against a
// separate day-by-day walk through the year on 200 made-up budgets.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const B = require("../../static/js/budget-calc.js");

const TODAY = "2026-12-12";
const plan = (b, opts) => B.plan(B.normalise(b), { today: TODAY, ...opts });

test("$1,000 a year is $38.47 a fortnight, rounded up", () => {
  const y = B.yearly(100000, "year");
  assert.equal(B.perPayUp(y, 26), 3847);
  assert.equal(B.perPayUp(y, 52), 1924);
  assert.equal(B.perPayUp(y, 12), 8334);
  assert.equal(B.perPayUp(B.yearly(10000, "month"), 12), 10000, "an exact share isn't rounded");
  assert.equal(B.perPayDown(y, 26), 3846);
});

test("amounts are read as whole cents from the text", () => {
  const cases = { "": 0, "0": 0, "12": 1200, " 12 ": 1200, "$1,000": 100000, "1,000.5": 100050,
    "1000.50": 100050, ".5": 50, "19.99": 1999, "1.005": 101, "1.004": 100, "0.1": 10 };
  for (const [s, c] of Object.entries(cases)) assert.equal(B.toCents(s), c, JSON.stringify(s));
  for (const s of ["abc", "-5", "1.2.3", "1e5", "12345678901"]) assert.ok(Number.isNaN(B.toCents(s)), s);
});

test("money is shown with cents only when there are some", () => {
  assert.equal(B.money(115388), "$1,153.88");
  assert.equal(B.money(115400), "$1,154");
  assert.equal(B.money(80000, true), "$800.00");
  assert.equal(B.money(-12340), "-$123.40");
  assert.equal(B.money(5), "$0.05");
  assert.equal(B.inputText(100050), "1,000.50");
  assert.equal(B.inputText(0), "");
});

test("Rob's example household matches his brief", () => {
  const p = plan(B.DEMO);
  assert.equal(p.pays, 26);
  assert.equal(p.incomePerPay, 400000);
  assert.equal(p.billsYearly, 3000000, "$30,000 of bills a year");
  assert.equal(p.billsPerPay, 115388, "$1,153.88 a fortnight");
  assert.equal(p.billsTransfer, 115400, "a $1,154 transfer");
  const car = B.normalise(B.DEMO).bills.findIndex((r) => r.label === "Car insurance");
  assert.equal(p.bills[car].perPay, 3847, "car insurance is $38.47 a fortnight");
  assert.deepEqual(p.buckets.map((k) => k.transfer), [115400, 60000, 24600]);
  assert.equal(p.living, 200000, "$2,000 of living money");
  assert.equal(p.everydayPerPay, 74616);
  assert.equal(p.free, 125384);
  assert.equal(p.over, 0);
});

test("everyday spending can go back into Bills (Rob to confirm)", () => {
  const p = plan(B.DEMO, { everydayInBills: true });
  assert.equal(p.billsPerPay, 115388 + 74616);
  assert.equal(p.billsTransfer, 190100);
  assert.equal(p.everydayPerPay, 0);
  assert.equal(p.living, 400000 - 190100 - 60000 - 24600);
  assert.equal(p.free, p.living);
});

test("other income is spread over the paydays and rounded down", () => {
  const b = B.empty();
  b.pay.cents = 200000;
  b.incomes = [{ label: "Family Tax Benefit", cents: 123456, freq: "quarter" },
    { label: "Partner's pay", cents: 150000, freq: "fortnight" }];
  const p = plan(b);
  assert.equal(p.incomes[0].perPay, 18993);
  assert.equal(p.incomes[1].perPay, 150000);
  assert.equal(p.incomePerPay, 200000 + 18993 + 150000);
  assert.equal(p.incomeYearly, 200000 * 26 + 123456 * 4 + 150000 * 26);
});

test("buckets per payday or per year, rounded up or not", () => {
  const b = B.empty();
  b.pay.cents = 400000;
  b.buckets = [{ label: "Holidays", cents: 640000, per: "year" }];
  let p = plan(b);
  assert.equal(p.buckets[2].perPay, 24616, "$6,400 a year is $246.16 a fortnight");
  assert.equal(p.buckets[2].transfer, 24700);
  b.roundUp = false;
  p = plan(b);
  assert.equal(p.buckets[2].transfer, 24616);
  assert.equal(p.living, 400000 - 24616);
});

test("a budget that asks for more than the pay is over by the difference", () => {
  const b = B.empty();
  b.pay = { cycle: "week", cents: 100000, next: "" };
  b.bills = [{ label: "Rent", cents: 60000, freq: "week" }];
  b.savings = { cents: 52340, per: "pay" };
  b.roundUp = false;
  let p = plan(b);
  assert.equal(p.living, -12340);
  assert.equal(p.over, 12340);
  b.roundUp = true;
  p = plan(b);
  assert.equal(p.over, 12400, "$523.40 of savings is a $524 transfer");
});

test("normalise cleans what it's given", () => {
  const b = B.normalise({
    pay: { cycle: "daily", cents: -5, next: "2026-02-30" },
    bills: [{ label: "  Rent\u0000 ", cents: 1e15, freq: "hourly", due: 7 }, null, "x",
      { id: "same", label: "x".repeat(80), cents: 12.6, freq: "year", due: 14 },
      { id: "same", label: "Water", cents: 100, freq: "quarter", due: 3 }],
    savings: { cents: 100, per: "week" },
    buckets: [{ label: "Holidays", cents: 5, per: "year" }],
    roundUp: 0,
    step: 9
  });
  assert.equal(b.pay.cycle, "fortnight");
  assert.equal(b.pay.cents, 0);
  assert.equal(b.pay.next, "");
  assert.equal(b.bills.length, 3);
  assert.deepEqual([b.bills[0].label, b.bills[0].cents, b.bills[0].freq, b.bills[0].due], ["Rent", B.MAX_CENTS, "month", 0]);
  assert.equal(b.bills[1].label.length, 60);
  assert.equal(b.bills[1].cents, 13);
  assert.equal(b.bills[1].due, 12);
  assert.notEqual(b.bills[1].id, b.bills[2].id, "ids are made unique");
  assert.equal(b.savings.per, "pay");
  assert.equal(b.roundUp, true, "only false turns rounding off");
  assert.equal(b.step, 4);
  const many = B.normalise({ bills: Array.from({ length: 150 }, () => ({ cents: 1 })) });
  assert.equal(many.bills.length, B.MAX_ROWS);
});

test("a payday that has passed rolls forward by whole pay cycles", () => {
  const d = (iso) => B.dayNumber(iso);
  assert.equal(B.rollForward("2026-11-20", "fortnight", TODAY), d("2026-12-18"));
  assert.equal(B.rollForward("2026-12-05", "week", TODAY), d("2026-12-12"));
  assert.equal(B.rollForward("2026-10-31", "month", TODAY), d("2026-12-31"));
  assert.equal(B.rollForward("2027-01-03", "month", TODAY), d("2027-01-03"), "a future payday stays");
  assert.equal(B.rollForward("", "month", TODAY), d(TODAY), "none is today");
  assert.equal(B.rollForward("2028-01-31", "month", "2028-02-10"), d("2028-02-29"), "a leap year");
});

const bill = (cents, freq, due = 0) => ({ label: "Bill", cents, freq, due });
const one = (cycle, transfer, bills, next) => {
  const b = B.normalise({ pay: { cycle, cents: 0, next }, bills });
  return B.headStart(b, transfer, next, false);
};

test("a bill whose month isn't known is due straight away", () => {
  const h = one("fortnight", 10000, [bill(260000, "year")], "2027-01-01");
  assert.equal(h.cents, 250000);
  assert.equal(h.lowDay, "2027-01-01");
});

test("a yearly bill due in July from a January start has 13 paydays to build up", () => {
  const h = one("fortnight", 10000, [bill(260000, "year", 7)], "2027-01-01");
  assert.equal(h.cents, 130000);
  assert.equal(h.lowDay, "2027-07-01");
  assert.equal(h.causes.length, 1);
});

test("monthly bills come out on the 1st, after this month's has gone", () => {
  // Paid on the 15th, rent on the 1st: the first rent comes after one pay.
  const h = one("month", 200000, [bill(200000, "month")], "2027-01-15");
  assert.equal(h.cents, 0);
  // Paid on the 1st: pay goes in before the rent comes out.
  assert.equal(one("month", 200000, [bill(200000, "month")], "2027-01-01").cents, 0);
  // Fortnightly pay from Wednesday 20 January 2027 against $2,000 rent on
  // the 1st: $24,000 a year is $923.08 a fortnight, a $924 transfer. One pay
  // is in by 1 February (-$1,076), two more by 1 March (-$1,228, the
  // lowest); March has three paydays, and the balance climbs from there.
  const h2 = one("fortnight", 92400, [bill(200000, "month")], "2027-01-20");
  assert.equal(h2.cents, 122800);
  assert.equal(h2.lowDay, "2027-03-01");
});

test("a monthly payday on the 31st falls on each month's last day", () => {
  const b = B.normalise({ pay: { cycle: "month", cents: 0, next: "2027-01-31" }, bills: [bill(1200, "year", 12)] });
  const h = B.headStart(b, 100, "2027-01-31", false);
  // Paydays Jan 31 .. Nov 30 (11 of them) before the December bill on the 1st.
  assert.equal(h.cents, 100);
  assert.equal(h.lowDay, "2027-12-01");
});

test("with nothing to pay there's no head start", () => {
  assert.equal(one("fortnight", 0, [], TODAY).cents, 0);
  const p = plan(B.empty());
  assert.equal(p.head.cents, 0);
  assert.equal(p.head.months.length, 12);
  assert.ok(p.head.months.every((m) => m.low === 0 && m.end === 0));
});

test("Rob's example needs a head start of $822 from 12 December 2026", () => {
  const p = plan(B.DEMO);
  assert.equal(p.head.start, "2026-12-12");
  assert.equal(p.head.cents, 82200);
  assert.equal(p.head.lowDay, "2027-08-01", "when the rego comes out");
  assert.equal(p.head.causes[0].label, "Car insurance");
  assert.ok(p.head.months.every((m) => m.low >= 0));
});

// ---- The head start against a day-by-day walk ---------------------------

// walk is an independent reading of the rules in budget-calc.js's
// headStart: day by day through the 12 calendar months from the first
// payday, pay in first, then the bills due that day.
function walk(b, transfer, today, inBills) {
  const day = 86400000;
  const parse = (iso) => { const [y, m, d] = iso.split("-").map(Number); return Date.UTC(y, m - 1, d); };
  const t0 = parse(today);
  let start = b.pay.next ? parse(b.pay.next) : t0;
  const anchor = new Date(start).getUTCDate();
  const monthly = (y, m) => Date.UTC(y, m, Math.min(anchor, new Date(Date.UTC(y, m + 1, 0)).getUTCDate()));
  const step = { week: 7, fortnight: 14 }[b.pay.cycle];
  while (start < t0) {
    if (step) start += step * day;
    else { const s = new Date(start); start = monthly(s.getUTCFullYear(), s.getUTCMonth() + 1); }
  }
  const S = new Date(start);
  const sy = S.getUTCFullYear(), sm = S.getUTCMonth();
  const end = Date.UTC(sy, sm + 12, 1);
  let rows = b.bills;
  if (inBills) rows = rows.concat(b.everyday.map((r) => ({ ...r, due: 0 })));
  const months = { quarter: 3, half: 6, year: 12 };
  let bal = 0, low = 0;
  for (let t = start; t < end; t += day) {
    const D = new Date(t);
    const y = D.getUTCFullYear(), m = D.getUTCMonth(), d = D.getUTCDate();
    const since = Math.round((t - start) / day);
    const payday = step ? since % step === 0 : t === monthly(y, m);
    if (payday) bal += transfer;
    for (const r of rows) {
      if (!r.cents) continue;
      let due = false;
      if (r.freq === "week") due = since % 7 === 0;
      else if (r.freq === "fortnight") due = since % 14 === 0;
      else if (r.freq === "month") due = d === 1;
      else {
        const dm = (r.due || sm + 1) - 1;
        const inCycle = (mm) => ((mm - dm) % months[r.freq] + months[r.freq]) % months[r.freq] === 0;
        // On the 1st of a due month, or on the first day for a bill due
        // in the start's own month when that isn't the 1st.
        if (d === 1 && inCycle(m)) due = true;
        if (t === start && d !== 1 && inCycle(sm)) due = true;
      }
      if (due) bal -= r.cents;
    }
    if (bal < low) low = bal;
  }
  return low;
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomBudget(rnd) {
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const date = () => {
    const y = 2026 + Math.floor(rnd() * 3), m = 1 + Math.floor(rnd() * 12);
    const d = 1 + Math.floor(rnd() * B.daysIn(y, m));
    return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  };
  const cents = () => pick([1999, 2500, 10000, 33333, 85000, 100000, 123456, 260000, 1]) * (1 + Math.floor(rnd() * 3));
  const rows = (n, due) => Array.from({ length: n }, () => {
    const r = { label: "x", cents: cents(), freq: pick(B.FREQS) };
    if (due) r.due = Math.floor(rnd() * 13);
    return r;
  });
  return B.normalise({
    pay: { cycle: pick(B.CYCLES), cents: 100000 + Math.floor(rnd() * 900000), next: rnd() < 0.2 ? "" : date() },
    bills: rows(Math.floor(rnd() * 14), true),
    everyday: rows(Math.floor(rnd() * 5), false),
    savings: { cents: Math.floor(rnd() * 50000), per: "pay" },
    roundUp: rnd() < 0.7
  });
}

test("the head start agrees with a day-by-day walk on 200 made-up budgets", () => {
  const rnd = mulberry32(20261212);
  let some = 0;
  for (let i = 0; i < 200; i++) {
    const b = randomBudget(rnd);
    const today = "2027-0" + (1 + Math.floor(rnd() * 9)) + "-1" + Math.floor(rnd() * 9);
    const inBills = i % 5 === 0;
    const p = B.plan(b, { today, everydayInBills: inBills });
    const low = walk(b, p.billsTransfer, today, inBills);
    assert.equal(p.head.low, low, `budget ${i}: ${JSON.stringify(b)} today ${today}`);
    assert.equal(p.head.cents, low < 0 ? Math.ceil(-low / 100) * 100 : 0);
    if (p.head.cents) {
      some++;
      // With the head start in, the account never goes below zero, and its
      // lowest point is under a dollar (the head start is rounded up).
      const lowest = Math.min(...p.head.months.map((m) => m.low));
      assert.ok(lowest >= 0 && lowest < 100, `budget ${i}: lowest ${lowest}`);
      assert.ok(p.head.causes.length >= 1 && p.head.causes.length <= 3);
      // Only bills making up a tenth of the head start are named, biggest first.
      p.head.causes.forEach((c, j) => {
        assert.ok(j === 0 || c.short * 10 >= p.head.cents, `budget ${i}: ${c.label} adds only ${c.short}`);
        assert.ok(j === 0 || c.short <= p.head.causes[j - 1].short);
      });
    }
  }
  assert.ok(some > 50, `only ${some} budgets needed a head start`);
});

test("frequencies and months are read from what people type", () => {
  const f = { Weekly: "week", "Fortnightly": "fortnight", "per month": "month", Quarterly: "quarter",
    "Every 6 months": "half", "Half-yearly": "half", Annually: "year", Yearly: "year", Payday: "pay", Daily: "" };
  for (const [s, v] of Object.entries(f)) assert.equal(B.freqFromText(s), v, s);
  for (const k of B.FREQS) assert.equal(B.freqFromText(B.FREQ_LABEL[k]), k);
  const m = { "": 0, "Not sure": 0, March: 3, mar: 3, "Mar.": 3, "12": 12, "13": -1, Ma: -1, Smarch: -1 };
  for (const [s, v] of Object.entries(m)) assert.equal(B.monthFromText(s), v, s);
});

test("the starting chips use known frequencies", () => {
  for (const list of Object.values(B.CHIPS)) {
    for (const g of list) for (const [label, freq] of g.items) {
      assert.ok(B.FREQ[freq] || freq === "pay", `${label}: ${freq}`);
    }
  }
  const billLabels = B.CHIPS.bills.flatMap((g) => g.items.map((i) => i[0]));
  for (const f of B.FORGOTTEN) assert.ok(billLabels.includes(f), `${f} is a bill chip`);
});
