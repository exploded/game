// The Budget Planner's Excel file (static/js/budget-xlsx.js): what it writes
// reads back as the same budget, stored or compressed, with shared or inline
// strings and namespaced tags (as other apps write them); a copy edited and
// re-saved in Excel (budget-fixtures/excel-resaved.xlsx: a row inserted, a
// bill added, a sheet renamed) opens with the edits; and anything that isn't
// one of ours is refused with a reason.
//
// The fixture was made by opening the demo budget in Excel over COM,
// editing it and saving it (see the PowerShell in the commit that added it).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";

const require = createRequire(import.meta.url);
const B = require("../../static/js/budget-calc.js");
const X = require("../../static/js/budget-xlsx.js");

const TODAY = "2026-12-12";
const deflate = (b) => new Uint8Array(deflateRawSync(b));

// content leaves out what the file doesn't hold: row ids and the step.
function content(b) {
  const strip = (rows) => rows.map(({ id, ...r }) => r);
  return { ...b, step: 0, incomes: strip(b.incomes), bills: strip(b.bills), everyday: strip(b.everyday), buckets: strip(b.buckets) };
}

function write(b, opts = {}) {
  const n = B.normalise(b);
  return { n, bytes: X.write(n, B.plan(n, { today: TODAY }), { today: TODAY, ...opts }) };
}

async function roundTrip(b, opts) {
  const { n, bytes } = write(b, opts);
  const r = await X.read(bytes);
  assert.deepEqual(content(r.budget), content(n));
  assert.deepEqual(r.warnings, []);
  return r;
}

test("CRC-32 matches the standard check value", () => {
  assert.equal(X.crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  assert.equal(X.crc32(new Uint8Array(0)), 0);
});

test("Rob's example reads back as it was written", async () => {
  const r = await roundTrip(B.DEMO);
  assert.deepEqual(r.counts, { incomes: 0, bills: 11, everyday: 4, buckets: 1 });
  assert.equal(r.budget.step, 4, "an opened budget shows its plan");
});

test("compressed, as other apps save it", async () => {
  await roundTrip(B.DEMO, { deflate });
});

const awkward = {
  pay: { cycle: "month", cents: 612345, next: "2027-02-28" },
  incomes: [{ label: "Partner's pay", cents: 310000, freq: "month" }, { label: "", cents: 1, freq: "half" }],
  bills: [
    { label: "Rates & <levies> \"quarterly\"", cents: 51235, freq: "quarter", due: 9 },
    { label: "  Leading and trailing  ", cents: 1999, freq: "week" },
    { label: "Ünïcödé 🏠 rent", cents: 0, freq: "year", due: 0 },
    { label: "Every 6 months", cents: 33333, freq: "half", due: 12 }
  ],
  everyday: [{ label: "Groceries", cents: 25000, freq: "week" }],
  savings: { cents: 520000, per: "year" },
  buckets: [{ label: "Christmas", cents: 120000, per: "year" }, { label: "Car", cents: 5000, per: "pay" }],
  roundUp: false
};

test("awkward names, cents, frequencies and settings survive", async () => {
  const r = await roundTrip(awkward);
  assert.equal(r.budget.pay.next, "2027-02-28");
  assert.equal(r.budget.bills[0].label, 'Rates & <levies> "quarterly"');
  assert.equal(r.budget.bills[1].label, "Leading and trailing", "names are trimmed, as normalise does");
});

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("100 made-up budgets read back as written", async () => {
  const rnd = mulberry32(1212);
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const cents = () => Math.floor(rnd() * 1e7);
  const rows = (n, extra) => Array.from({ length: n }, (_, i) => ({ label: "Row " + i + pick(["", " & co", " <x>"]), cents: cents(), freq: pick(B.FREQS), ...extra() }));
  for (let i = 0; i < 100; i++) {
    await roundTrip({
      pay: { cycle: pick(B.CYCLES), cents: cents(), next: rnd() < 0.5 ? "" : "2027-0" + (1 + Math.floor(rnd() * 9)) + "-15" },
      incomes: rows(Math.floor(rnd() * 4), () => ({})),
      bills: rows(Math.floor(rnd() * 70), () => ({ due: Math.floor(rnd() * 13) })),
      everyday: rows(Math.floor(rnd() * 8), () => ({})),
      savings: { cents: cents(), per: pick(["pay", "year"]) },
      buckets: Array.from({ length: Math.floor(rnd() * 15) }, (_, j) => ({ label: "Bucket " + j, cents: cents(), per: pick(["pay", "year"]) })),
      roundUp: rnd() < 0.5
    }, i % 2 ? { deflate } : {});
  }
});

// rewrite applies fn to each worksheet's XML (with the shared strings) and
// zips the result compressed, without the shared strings if asked.
async function rewrite(bytes, fn, dropShared) {
  const files = await X.unzip(bytes, () => true);
  const dec = new TextDecoder(), enc = new TextEncoder();
  const shared = X.sharedStrings(dec.decode(files["xl/sharedStrings.xml"]));
  const entries = [];
  for (const [name, data] of Object.entries(files)) {
    if (dropShared && name === "xl/sharedStrings.xml") continue;
    entries.push({ name, data: /^xl\/worksheets\//.test(name) ? enc.encode(fn(dec.decode(data), shared)) : data });
  }
  return X.zip(entries, deflate);
}

const escXML = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

test("inline strings and namespaced tags, as some apps write them", async () => {
  const { n, bytes } = write(awkward);
  const inline = await rewrite(bytes, (xml, shared) =>
    xml.replace(/<c r="([A-Z]+\d+)"( s="\d+")? t="s"><v>(\d+)<\/v><\/c>/g,
      (m, ref, s, i) => `<c r="${ref}"${s || ""} t="inlineStr"><is><r><t>${escXML(shared[+i])}</t></r><rPh sb="0" eb="1"><t>ignored</t></rPh></is></c>`), true);
  assert.deepEqual(content((await X.read(inline)).budget), content(n));
  const prefixed = await rewrite(bytes, (xml) =>
    xml.replace(/<(\/?)(worksheet|sheetData|row|c|v|f|is|t)(?=[\s>/])/g, "<$1x:$2")
      .replace("<x:worksheet ", '<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '));
  assert.deepEqual(content((await X.read(prefixed)).budget), content(n));
});

test("cells reads rows and cells without positions, entities and types", () => {
  const xml = `<worksheet><sheetData>
    <row><c t="inlineStr"><is><t>A&amp;B &#x1F3E0; &#38;</t></is></c><c><v>1.5</v></c></row>
    <row r="4"><c r="C4" t="b"><v>1</v></c><c t="e"><v>#DIV/0!</v></c><c t="str"><f>A1</f><v>x</v></c><c/></row>
    <row><c t="s"><v>1</v></c></row>
  </sheetData></worksheet>`;
  const c = X.cells(xml, ["zero", "one"]);
  assert.deepEqual(c.A1, { v: "A&B 🏠 &", t: "s" });
  assert.deepEqual(c.B1, { v: 1.5, t: "n" });
  assert.deepEqual(c.C4, { v: true, t: "b" });
  assert.equal(c.D4, undefined, "errors are left out");
  assert.deepEqual(c.E4, { v: "x", t: "s" });
  assert.deepEqual(c.A5, { v: "one", t: "s" });
});

test("a copy edited and re-saved in Excel opens with the edits", async () => {
  const bytes = new Uint8Array(readFileSync(new URL("./budget-fixtures/excel-resaved.xlsx", import.meta.url)));
  const r = await X.read(bytes);
  const b = r.budget;
  assert.deepEqual(r.warnings, []);
  assert.equal(b.pay.cycle, "week");
  assert.equal(b.pay.cents, 200000);
  assert.equal(b.pay.next, "2026-12-22", "typed in Excel as the date serial 46378");
  assert.deepEqual(b.incomes.map(({ id, ...x }) => x), [{ label: "Partner's pay", cents: 310000, freq: "month" }]);
  assert.equal(b.bills.length, 13);
  assert.deepEqual({ ...b.bills[0], id: 0 }, { id: 0, label: "Rent", cents: 42000, freq: "week", due: 0 });
  assert.deepEqual({ ...b.bills[1], id: 0 }, { id: 0, label: "Council rates & levies", cents: 51235, freq: "quarter", due: 9 });
  assert.deepEqual({ ...b.bills[12], id: 0 }, { id: 0, label: "Ambulance cover", cents: 9850, freq: "year", due: 0 });
  assert.equal(b.everyday.length, 4, "found on a renamed sheet");
  assert.equal(b.roundUp, false);
  assert.deepEqual(b.savings, { cents: 520000, per: "year" });
  assert.deepEqual(b.buckets.map(({ id, ...x }) => x),
    [{ label: "Holidays", cents: 24600, per: "pay" }, { label: "Christmas", cents: 120000, per: "year" }]);
  // Excel worked the bills out at $596.95 a week, leaving out two rows the
  // planner counts: the inserted council rates ($39.42 a week: inserting a
  // row doesn't copy the grey formulas into it) and the ambulance cover
  // typed as "Annually" ($1.90: Excel's formulas know only the dropdown's
  // words). The sheets ask for new rows in the empty yellow rows instead.
  assert.equal(B.plan(b, { today: TODAY }).billsPerPay, 59695 + 3942 + 190);
});

test("files that aren't a budget are refused with a reason", async () => {
  const code = async (bytes) => {
    try { await X.read(bytes); } catch (e) { return e.code; }
    return "opened";
  };
  assert.equal(await code(new TextEncoder().encode("not a zip at all, just words")), "notzip");
  assert.equal(await code(new Uint8Array(X.MAX_FILE + 1)), "toobig");

  const other = X.zip([
    { name: "xl/workbook.xml", data: new TextEncoder().encode('<workbook><sheets><sheet name="S" r:id="rId1"/></sheets></workbook>') },
    { name: "xl/_rels/workbook.xml.rels", data: new TextEncoder().encode('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>') },
    { name: "xl/worksheets/sheet1.xml", data: new TextEncoder().encode('<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Quarterly sales</t></is></c></row></sheetData></worksheet>') }
  ]);
  assert.equal(await code(other), "notbudget");
  assert.equal(await code(X.zip([{ name: "word/document.xml", data: new Uint8Array(3) }])), "notbudget");

  // The encrypted flag on a file we need.
  const { bytes } = write(B.DEMO);
  const enc = bytes.slice();
  const v = new DataView(enc.buffer);
  for (let p = enc.length - 22; p >= 0; p--) {
    if (v.getUint32(p, true) === 0x06054b50) {
      let q = v.getUint32(p + 16, true);
      for (let n = v.getUint16(p + 10, true); n > 0; n--) {
        v.setUint16(q + 8, v.getUint16(q + 8, true) | 1, true);
        q += 46 + v.getUint16(q + 28, true) + v.getUint16(q + 30, true) + v.getUint16(q + 32, true);
      }
      break;
    }
  }
  assert.equal(await code(enc), "encrypted");

  // Corrupt compressed data.
  const files = await X.unzip(bytes, () => true);
  const bad = X.zip(Object.entries(files).map(([name, data]) => ({ name, data })), () => new Uint8Array([0xff, 0xff, 0xff]));
  assert.equal(await code(bad), "notzip");
});

test("the written file's formulas carry the planner's values", async () => {
  const { bytes } = write(B.DEMO);
  const files = await X.unzip(bytes, () => true);
  const dec = new TextDecoder();
  const bills = dec.decode(files["xl/worksheets/sheet3.xml"]);
  assert.match(bills, /<c r="G7" s="\d+"><f>IF\(F7=&quot;&quot;,&quot;&quot;,ROUNDUP\(ROUND\(F7\/Income!\$B\$4,6\),2\)\)<\/f><v>38\.47<\/v><\/c>/);
  assert.match(dec.decode(files["xl/workbook.xml"]), /fullCalcOnLoad="1"/);
  const plan = dec.decode(files["xl/worksheets/sheet1.xml"]);
  assert.match(plan, /<v>1154<\/v>/);
  assert.match(plan, /<v>822<\/v>/, "the head start");
});
