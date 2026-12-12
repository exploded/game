// The Budget Planner's Excel file (/tools/budget): writes a budget as a
// working .xlsx, and reads one back so a budget can be carried on later or on
// another device. Built in the browser, without libraries, and never sent
// anywhere: the file goes straight to the person's own downloads.
//
// Writing: a zip with nothing compressed (every spreadsheet app opens that)
// holding six sheets: Payday plan, Income, Bills, Everyday spending, Buckets
// and About. Yellow cells are the person's own figures; grey cells are live
// formulas, so changing an amount in Excel, Google Sheets or Numbers updates
// the plan. Each formula also carries the value the planner worked out,
// because previews (iPhone Files, Gmail, Drive) don't recalculate. Each
// payday share is ROUNDUP(ROUND(yearly / paydays, 6), 2): a yearly amount in
// whole cents divided by at most 52 is either exact or at least 1/52 of a
// cent from the next cent, so rounding to 6 places first only removes float
// noise and the result is exactly budget-calc.js's.
//
// Reading: any copy of that file, including one re-saved by Excel, Sheets or
// Numbers (which compress it: read with DecompressionStream). Each table is
// found by its header row on any sheet, so inserted rows and renamed sheets
// don't matter; only the yellow cells are read, and the planner works out
// the rest again. The head start in the file is only a note: a spreadsheet
// can't work it out honestly with formulas.
(function () {
    "use strict";

    var B = typeof module !== "undefined" && module.exports ? require("./budget-calc.js") : window.BudgetCalc;

    var FORMAT = "Budget Planner file, format 1";
    var MAX_FILE = 5 * 1024 * 1024;     // bytes in a file we'll open
    var MAX_ENTRIES = 200;              // files inside it
    var MAX_INFLATED = 30 * 1024 * 1024; // bytes once uncompressed, in all

    // The words the writer puts in the file and the reader looks for.
    var LABELS = {
        cycle: "How often are you paid?",
        pays: "Paydays in a year",
        next: "Next payday",
        pay: "Your take-home pay each payday",
        round: "Round transfers up to whole dollars",
        incomes: ["Other income", "How much", "How often", "Times a year", "Yearly", "Each payday"],
        bills: ["Bill", "How much", "How often", "Next due", "Times a year", "Yearly", "Each payday"],
        everyday: ["Spending", "How much", "How often", "Times a year", "Yearly", "Each payday"],
        buckets: ["Bucket", "How much", "Per", "Each payday", "Transfer"],
        total: "Total"
    };
    var CYCLE_TEXT = { week: "Weekly", fortnight: "Fortnightly", month: "Monthly" };
    var LIST_FREQ = '"Weekly,Fortnightly,Monthly,Quarterly,Every 6 months,Yearly"';
    var LIST_CYCLE = '"Weekly,Fortnightly,Monthly"';
    var LIST_MONTH = '"Not sure,' + B.MONTHS.join(",") + '"';
    var LIST_PER = '"Payday,Year"';
    var LIST_YESNO = '"Yes,No"';

    // ---- Zip ------------------------------------------------------------

    var CRC_TABLE = (function () {
        var t = new Uint32Array(256);
        for (var n = 0; n < 256; n++) {
            var c = n;
            for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
            t[n] = c >>> 0;
        }
        return t;
    })();

    function crc32(bytes) {
        var c = 0xFFFFFFFF;
        for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
        return (c ^ 0xFFFFFFFF) >>> 0;
    }

    function utf8(s) {
        return new TextEncoder().encode(s);
    }

    function concat(parts, total) {
        if (total == null) total = parts.reduce(function (s, p) { return s + p.length; }, 0);
        var out = new Uint8Array(total), at = 0;
        parts.forEach(function (p) { out.set(p, at); at += p.length; });
        return out;
    }

    // zip packs entries ({name, data}) into a zip. Stored, not compressed,
    // unless deflate (a function from bytes to raw-deflated bytes) is given;
    // the tests use that to check the reader against compressed files.
    function zip(entries, deflate, when) {
        var d = when || { y: 2026, m: 1, d: 1 };
        var dosDate = ((d.y - 1980) << 9) | (d.m << 5) | d.d;
        var parts = [], central = [], offset = 0;
        entries.forEach(function (e) {
            var name = utf8(e.name);
            var raw = e.data;
            var crc = crc32(raw);
            var data = deflate ? deflate(raw) : raw;
            var method = deflate ? 8 : 0;
            var h = new DataView(new ArrayBuffer(30));
            h.setUint32(0, 0x04034b50, true);
            h.setUint16(4, 20, true);
            h.setUint16(6, 0x0800, true); // names are UTF-8
            h.setUint16(8, method, true);
            h.setUint16(10, 0, true);
            h.setUint16(12, dosDate, true);
            h.setUint32(14, crc, true);
            h.setUint32(18, data.length, true);
            h.setUint32(22, raw.length, true);
            h.setUint16(26, name.length, true);
            h.setUint16(28, 0, true);
            parts.push(new Uint8Array(h.buffer), name, data);
            var c = new DataView(new ArrayBuffer(46));
            c.setUint32(0, 0x02014b50, true);
            c.setUint16(4, 20, true);
            c.setUint16(6, 20, true);
            c.setUint16(8, 0x0800, true);
            c.setUint16(10, method, true);
            c.setUint16(12, 0, true);
            c.setUint16(14, dosDate, true);
            c.setUint32(16, crc, true);
            c.setUint32(20, data.length, true);
            c.setUint32(24, raw.length, true);
            c.setUint16(28, name.length, true);
            c.setUint32(42, offset, true);
            central.push(new Uint8Array(c.buffer), name);
            offset += 30 + name.length + data.length;
        });
        var cd = concat(central);
        var end = new DataView(new ArrayBuffer(22));
        end.setUint32(0, 0x06054b50, true);
        end.setUint16(8, entries.length, true);
        end.setUint16(10, entries.length, true);
        end.setUint32(12, cd.length, true);
        end.setUint32(16, offset, true);
        return concat(parts.concat([cd, new Uint8Array(end.buffer)]));
    }

    function fail(code) {
        var e = new Error(code);
        e.code = code;
        return e;
    }

    // inflate undoes raw deflate with the browser's DecompressionStream (also
    // in node), stopping once the running total passes budget.left bytes.
    function inflate(bytes, budget) {
        if (typeof DecompressionStream === "undefined") return Promise.reject(fail("nodeflate"));
        var ds;
        try { ds = new DecompressionStream("deflate-raw"); } catch (e) { return Promise.reject(fail("nodeflate")); }
        var w = ds.writable.getWriter();
        w.write(bytes).catch(function () {});
        w.close().catch(function () {});
        var r = ds.readable.getReader();
        var chunks = [], total = 0;
        var pump = function () {
            return r.read().then(function (x) {
                if (x.done) return concat(chunks, total);
                total += x.value.length;
                budget.left -= x.value.length;
                if (budget.left < 0) {
                    r.cancel().catch(function () {});
                    throw fail("toobig");
                }
                chunks.push(x.value);
                return pump();
            });
        };
        return pump().catch(function (e) { throw e && e.code === "toobig" ? e : fail("notzip"); });
    }

    // unzip reads the entries whose names want() accepts.
    function unzip(bytes, want) {
        return Promise.resolve().then(function () {
            if (bytes.length > MAX_FILE) throw fail("toobig");
            var v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            var eocd = -1;
            for (var i = bytes.length - 22; i >= 0 && i >= bytes.length - 22 - 65535; i--) {
                if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
            }
            if (eocd < 0) throw fail("notzip");
            var count = v.getUint16(eocd + 10, true);
            var cdOffset = v.getUint32(eocd + 16, true);
            if (count === 0xFFFF || cdOffset === 0xFFFFFFFF) throw fail("toobig"); // ZIP64
            if (count > MAX_ENTRIES) throw fail("toobig");
            var out = {}, jobs = [], budget = { left: MAX_INFLATED };
            var p = cdOffset;
            for (var n = 0; n < count; n++) {
                if (p + 46 > bytes.length || v.getUint32(p, true) !== 0x02014b50) throw fail("notzip");
                var flags = v.getUint16(p + 8, true);
                var method = v.getUint16(p + 10, true);
                var csize = v.getUint32(p + 20, true);
                var usize = v.getUint32(p + 24, true);
                var nlen = v.getUint16(p + 28, true);
                var xlen = v.getUint16(p + 30, true);
                var clen = v.getUint16(p + 32, true);
                var local = v.getUint32(p + 42, true);
                var name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nlen));
                p += 46 + nlen + xlen + clen;
                if (!want(name)) continue;
                if (flags & 1) throw fail("encrypted");
                if (local + 30 > bytes.length || v.getUint32(local, true) !== 0x04034b50) throw fail("notzip");
                var start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
                if (start + csize > bytes.length) throw fail("notzip");
                var data = bytes.subarray(start, start + csize);
                if (method === 0) {
                    budget.left -= usize;
                    if (budget.left < 0) throw fail("toobig");
                    out[name] = data;
                } else if (method === 8) {
                    jobs.push(inflate(data, budget).then(function (nm) {
                        return function (d) { out[nm] = d; };
                    }(name)));
                } else {
                    throw fail("notzip");
                }
            }
            return Promise.all(jobs).then(function () { return out; });
        });
    }

    // ---- Writing --------------------------------------------------------

    function esc(s) {
        return String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
            .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }

    function colName(c) { // 0 -> A
        var s = "";
        c++;
        while (c > 0) {
            var m = (c - 1) % 26;
            s = String.fromCharCode(65 + m) + s;
            c = Math.floor((c - 1) / 26);
        }
        return s;
    }

    // Cell styles (indexes into cellXfs in styles()).
    var S = {
        plain: 0, title: 1, head: 2, inText: 3, inMoney: 4, inDate: 5, fMoney: 6, fNum: 7,
        bold: 8, fMoneyBold: 9, note: 10, warn: 11, fDollarsBig: 12, wrap: 13, fText: 14, sub: 15, moneyBig: 16
    };

    function styles() {
        return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
            '<numFmts count="3"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00"/>' +
            '<numFmt numFmtId="165" formatCode="d mmm yyyy"/>' +
            '<numFmt numFmtId="166" formatCode="&quot;$&quot;#,##0"/></numFmts>' +
            '<fonts count="7">' +
            '<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>' +
            '<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font>' +
            '<font><b/><sz val="18"/><color rgb="FF002664"/><name val="Calibri"/><family val="2"/></font>' +
            '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font>' +
            '<font><i/><sz val="10"/><color rgb="FF595959"/><name val="Calibri"/><family val="2"/></font>' +
            '<font><b/><sz val="11"/><color rgb="FFC00000"/><name val="Calibri"/><family val="2"/></font>' +
            '<font><b/><sz val="14"/><color rgb="FF002664"/><name val="Calibri"/><family val="2"/></font>' +
            '</fonts>' +
            '<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
            '<fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/><bgColor indexed="64"/></patternFill></fill>' +
            '<fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/><bgColor indexed="64"/></patternFill></fill>' +
            '<fill><patternFill patternType="solid"><fgColor rgb="FF002664"/><bgColor indexed="64"/></patternFill></fill>' +
            '</fills>' +
            '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>' +
            '<border><left style="thin"><color rgb="FFD9D9D9"/></left><right style="thin"><color rgb="FFD9D9D9"/></right>' +
            '<top style="thin"><color rgb="FFD9D9D9"/></top><bottom style="thin"><color rgb="FFD9D9D9"/></bottom><diagonal/></border>' +
            '</borders>' +
            '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
            '<cellXfs count="17">' +
            '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +                                       // plain
            '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +                         // title
            '<xf numFmtId="0" fontId="3" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>' + // head
            '<xf numFmtId="0" fontId="0" fillId="2" borderId="1" xfId="0" applyFill="1" applyBorder="1"/>' +         // inText
            '<xf numFmtId="164" fontId="0" fillId="2" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1"/>' + // inMoney
            '<xf numFmtId="165" fontId="0" fillId="2" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1"/>' + // inDate
            '<xf numFmtId="164" fontId="0" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1"/>' + // fMoney
            '<xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1"/>' +         // fNum
            '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +                         // bold
            '<xf numFmtId="164" fontId="1" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>' + // fMoneyBold
            '<xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>' + // note
            '<xf numFmtId="0" fontId="5" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>' + // warn
            '<xf numFmtId="166" fontId="6" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>' + // fDollarsBig
            '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>' + // wrap
            '<xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1"/>' +         // fText
            '<xf numFmtId="0" fontId="6" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +                         // sub
            '<xf numFmtId="166" fontId="6" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>' + // moneyBig
            '</cellXfs>' +
            '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
            '</styleSheet>';
    }

    // Sheet collects one worksheet's cells.
    function Sheet(name, widths) {
        this.name = name;
        this.widths = widths;
        this.rows = {};
        this.dv = [];
        this.grid = true;
    }
    Sheet.prototype.put = function (ref, cell) {
        var m = /^([A-Z]+)(\d+)$/.exec(ref);
        var r = +m[2];
        (this.rows[r] = this.rows[r] || []).push({ ref: ref, col: m[1], c: cell });
        return this;
    };
    Sheet.prototype.text = function (ref, s, style) { return this.put(ref, { s: style || 0, str: String(s) }); };
    Sheet.prototype.num = function (ref, n, style) { return this.put(ref, { s: style || 0, num: n }); };
    // f puts a formula with its cached value: a number, a string, or "" for
    // a cell that shows nothing.
    Sheet.prototype.f = function (ref, formula, value, style) {
        return this.put(ref, { s: style || 0, f: formula, v: value });
    };
    Sheet.prototype.list = function (sqref, formula1) { this.dv.push([sqref, formula1]); return this; };

    function colIndex(letters) {
        var n = 0;
        for (var i = 0; i < letters.length; i++) n = n * 26 + letters.charCodeAt(i) - 64;
        return n;
    }

    Sheet.prototype.xml = function (sst, selected) {
        var rows = Object.keys(this.rows).map(Number).sort(function (a, b) { return a - b; });
        var out = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
            '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
            '<sheetViews><sheetView workbookViewId="0"' + (selected ? ' tabSelected="1"' : '') +
            (this.grid ? '' : ' showGridLines="0"') + '/></sheetViews>' +
            '<sheetFormatPr defaultRowHeight="15"/><cols>';
        this.widths.forEach(function (w, i) {
            out += '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>';
        });
        out += '</cols><sheetData>';
        var self = this;
        rows.forEach(function (r) {
            var cells = self.rows[r].slice().sort(function (a, b) { return colIndex(a.col) - colIndex(b.col); });
            out += '<row r="' + r + '">';
            cells.forEach(function (x) {
                var c = x.c;
                var a = '<c r="' + x.ref + '"' + (c.s ? ' s="' + c.s + '"' : '');
                if (c.f != null) {
                    if (typeof c.v === "number") out += a + '><f>' + esc(c.f) + '</f><v>' + c.v + '</v></c>';
                    else out += a + ' t="str"><f>' + esc(c.f) + '</f><v>' + esc(c.v == null ? "" : c.v) + '</v></c>';
                } else if (c.num != null) {
                    out += a + '><v>' + c.num + '</v></c>';
                } else if (c.str != null && c.str !== "") {
                    out += a + ' t="s"><v>' + sst.index(c.str) + '</v></c>';
                } else {
                    out += a + '/>';
                }
            });
            out += '</row>';
        });
        out += '</sheetData>';
        if (this.dv.length) {
            out += '<dataValidations count="' + this.dv.length + '">';
            this.dv.forEach(function (d) {
                out += '<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="' + d[0] + '">' +
                    '<formula1>' + esc(d[1]) + '</formula1></dataValidation>';
            });
            out += '</dataValidations>';
        }
        out += '<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>' +
            '<pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/></worksheet>';
        return out;
    };

    function SST() {
        this.list = [];
        this.at = {};
        this.refs = 0;
    }
    SST.prototype.index = function (s) {
        if (!Object.prototype.hasOwnProperty.call(this.at, s)) { this.at[s] = this.list.length; this.list.push(s); }
        this.refs++;
        return this.at[s];
    };
    SST.prototype.xml = function () {
        return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="' + this.refs +
            '" uniqueCount="' + this.list.length + '">' +
            this.list.map(function (s) {
                return '<si><t' + (/^\s|\s$/.test(s) ? ' xml:space="preserve"' : '') + '>' + esc(s) + '</t></si>';
            }).join("") + '</sst>';
    };

    var d2 = function (c) { return c / 100; }; // cents to dollars for a cell

    function timesFormula(ref) {
        return 'IF(' + ref + '="","",IF(' + ref + '="Weekly",52,IF(' + ref + '="Fortnightly",26,IF(' + ref +
            '="Monthly",12,IF(' + ref + '="Quarterly",4,IF(' + ref + '="Every 6 months",2,IF(' + ref +
            '="Yearly",1,0)))))))';
    }

    function longDate(iso) {
        var t = B.fromDay(B.dayNumber(iso));
        return t.d + " " + B.MONTHS[t.m - 1] + " " + t.y;
    }

    // write turns a budget into an .xlsx file's bytes. p is plan(budget);
    // opts.today ("YYYY-MM-DD") dates it; opts.deflate is for tests.
    function write(budget, p, opts) {
        opts = opts || {};
        var b = budget;
        var today = opts.today || B.todayISO();
        var sst = new SST();
        var inBills = !!p.everydayInBills;

        // Room for rows added later in the spreadsheet.
        var room = function (n, least) { return Math.max(least, n + 10); };
        var nInc = room(b.incomes.length, 12), nBill = room(b.bills.length, 60);
        var nDay = room(b.everyday.length, 40), nBkt = room(b.buckets.length, 12);

        // ---- Income
        var inc = new Sheet("Income", [34, 14, 16, 13, 14, 14]);
        inc.text("A1", "Income", S.title);
        inc.text("A2", "Yellow cells are yours to change; grey cells work themselves out. Add other income in an empty yellow row.", S.note);
        inc.text("A3", LABELS.cycle, S.bold).text("B3", CYCLE_TEXT[b.pay.cycle], S.inText);
        inc.f("B4", 'IF(B3="Weekly",52,IF(B3="Monthly",12,26))', p.pays, S.fNum).text("A4", LABELS.pays);
        inc.text("A5", LABELS.next);
        if (b.pay.next) inc.num("B5", B.dayNumber(b.pay.next) + 25569, S.inDate);
        else inc.put("B5", { s: S.inDate });
        inc.text("A6", LABELS.pay, S.bold).num("B6", d2(b.pay.cents), S.inMoney);
        inc.list("B3", LIST_CYCLE);
        LABELS.incomes.forEach(function (h, i) { inc.text(colName(i) + "8", h, S.head); });
        var i0 = 9, iTot = i0 + nInc;
        for (var i = 0; i < nInc; i++) {
            var r = i0 + i, row = b.incomes[i], pr = p.incomes[i];
            if (row) inc.text("A" + r, row.label, S.inText).num("B" + r, d2(row.cents), S.inMoney).text("C" + r, B.FREQ_LABEL[row.freq], S.inText);
            else inc.put("A" + r, { s: S.inText }).put("B" + r, { s: S.inMoney }).put("C" + r, { s: S.inText });
            inc.f("D" + r, timesFormula("C" + r), row ? B.FREQ[row.freq] : "", S.fNum);
            inc.f("E" + r, 'IF(OR(B' + r + '="",D' + r + '=""),"",ROUND(B' + r + '*D' + r + ',2))', pr ? d2(pr.yearly) : "", S.fMoney);
            inc.f("F" + r, 'IF(E' + r + '="","",ROUNDDOWN(ROUND(E' + r + '/$B$4,6),2))', pr ? d2(pr.perPay) : "", S.fMoney);
        }
        inc.list("C" + i0 + ":C" + (iTot - 1), LIST_FREQ);
        var incOtherYearly = p.incomes.reduce(function (s, x) { return s + x.yearly; }, 0);
        var incOtherPay = p.incomes.reduce(function (s, x) { return s + x.perPay; }, 0);
        inc.text("A" + iTot, LABELS.total, S.bold)
            .f("E" + iTot, "SUM(E" + i0 + ":E" + (iTot - 1) + ")", d2(incOtherYearly), S.fMoneyBold)
            .f("F" + iTot, "SUM(F" + i0 + ":F" + (iTot - 1) + ")", d2(incOtherPay), S.fMoneyBold);
        var incPayRow = iTot + 2;
        inc.text("A" + incPayRow, "All take-home pay each payday", S.bold)
            .f("B" + incPayRow, "B6+F" + iTot, d2(p.incomePerPay), S.fMoneyBold);
        inc.text("A" + (incPayRow + 1), "All take-home pay a year", S.bold)
            .f("B" + (incPayRow + 1), "ROUND(B6*B4+E" + iTot + ",2)", d2(p.incomeYearly), S.fMoneyBold);

        // ---- Bills
        var bil = new Sheet("Bills", [34, 14, 16, 14, 13, 14, 14]);
        bil.text("A1", "Bills", S.title);
        bil.text("A2", "Things that come out automatically or arrive as a bill, paid from your Bills account. Add one in an empty yellow row: the grey cells fill in.", S.note);
        LABELS.bills.forEach(function (h, i) { bil.text(colName(i) + "4", h, S.head); });
        var b0 = 5, bTot = b0 + nBill;
        for (i = 0; i < nBill; i++) {
            r = b0 + i;
            row = b.bills[i];
            pr = p.bills[i];
            if (row) {
                bil.text("A" + r, row.label, S.inText).num("B" + r, d2(row.cents), S.inMoney).text("C" + r, B.FREQ_LABEL[row.freq], S.inText);
                if (row.freq === "quarter" || row.freq === "half" || row.freq === "year") {
                    bil.text("D" + r, row.due ? B.MONTHS[row.due - 1] : "Not sure", S.inText);
                } else bil.put("D" + r, { s: S.inText });
            } else {
                bil.put("A" + r, { s: S.inText }).put("B" + r, { s: S.inMoney }).put("C" + r, { s: S.inText }).put("D" + r, { s: S.inText });
            }
            bil.f("E" + r, timesFormula("C" + r), row ? B.FREQ[row.freq] : "", S.fNum);
            bil.f("F" + r, 'IF(OR(B' + r + '="",E' + r + '=""),"",ROUND(B' + r + '*E' + r + ',2))', pr ? d2(pr.yearly) : "", S.fMoney);
            bil.f("G" + r, 'IF(F' + r + '="","",ROUNDUP(ROUND(F' + r + '/Income!$B$4,6),2))', pr ? d2(pr.perPay) : "", S.fMoney);
        }
        bil.list("C" + b0 + ":C" + (bTot - 1), LIST_FREQ).list("D" + b0 + ":D" + (bTot - 1), LIST_MONTH);
        var billsOnlyYearly = p.bills.reduce(function (s, x) { return s + x.yearly; }, 0);
        var billsOnlyPay = p.bills.reduce(function (s, x) { return s + x.perPay; }, 0);
        bil.text("A" + bTot, LABELS.total, S.bold)
            .f("F" + bTot, "SUM(F" + b0 + ":F" + (bTot - 1) + ")", d2(billsOnlyYearly), S.fMoneyBold)
            .f("G" + bTot, "SUM(G" + b0 + ":G" + (bTot - 1) + ")", d2(billsOnlyPay), S.fMoneyBold);
        bil.text("A" + (bTot + 2), "Next due is the month a quarterly, 6-monthly or yearly bill is next paid. " +
            "The planner uses it to work out your head start.", S.note);

        // ---- Everyday spending
        var day = new Sheet("Everyday spending", [34, 14, 16, 13, 14, 14]);
        day.text("A1", "Everyday spending", S.title);
        day.text("A2", inBills ?
            "Paid by card as you go. In this plan it's paid from your Bills account too." :
            "Paid by card as you go. It stays in your everyday account, with your living money. Add more in an empty yellow row.", S.note);
        LABELS.everyday.forEach(function (h, i) { day.text(colName(i) + "4", h, S.head); });
        var e0 = 5, eTot = e0 + nDay;
        for (i = 0; i < nDay; i++) {
            r = e0 + i;
            row = b.everyday[i];
            pr = p.everyday[i];
            if (row) day.text("A" + r, row.label, S.inText).num("B" + r, d2(row.cents), S.inMoney).text("C" + r, B.FREQ_LABEL[row.freq], S.inText);
            else day.put("A" + r, { s: S.inText }).put("B" + r, { s: S.inMoney }).put("C" + r, { s: S.inText });
            day.f("D" + r, timesFormula("C" + r), row ? B.FREQ[row.freq] : "", S.fNum);
            day.f("E" + r, 'IF(OR(B' + r + '="",D' + r + '=""),"",ROUND(B' + r + '*D' + r + ',2))', pr ? d2(pr.yearly) : "", S.fMoney);
            day.f("F" + r, 'IF(E' + r + '="","",ROUNDUP(ROUND(E' + r + '/Income!$B$4,6),2))', pr ? d2(pr.perPay) : "", S.fMoney);
        }
        day.list("C" + e0 + ":C" + (eTot - 1), LIST_FREQ);
        var dayPay = p.everyday.reduce(function (s, x) { return s + x.perPay; }, 0);
        day.text("A" + eTot, LABELS.total, S.bold)
            .f("E" + eTot, "SUM(E" + e0 + ":E" + (eTot - 1) + ")", d2(p.everydayYearly), S.fMoneyBold)
            .f("F" + eTot, "SUM(F" + e0 + ":F" + (eTot - 1) + ")", d2(dayPay), S.fMoneyBold);

        // ---- Buckets
        var bkt = new Sheet("Buckets", [36, 14, 12, 14, 14]);
        bkt.text("A1", "Buckets", S.title);
        bkt.text("A2", "Where each pay goes. Living money is what's left after the transfers.", S.note);
        bkt.text("A3", LABELS.round, S.bold).text("B3", b.roundUp ? "Yes" : "No", S.inText);
        bkt.list("B3", LIST_YESNO);
        LABELS.buckets.forEach(function (h, i) { bkt.text(colName(i) + "5", h, S.head); });
        var tr = function (ref) { return 'IF($B$3="No",' + ref + ',ROUNDUP(ROUND(' + ref + ',2),0))'; };
        var billsRef = "Bills!G" + bTot + (inBills ? "+'Everyday spending'!F" + eTot : "");
        var bk = p.buckets;
        bkt.text("A6", "Bills", S.fText).put("B6", { s: S.fText }).put("C6", { s: S.fText })
            .f("D6", "ROUND(" + billsRef + ",2)", d2(bk[0].perPay), S.fMoney)
            .f("E6", tr("D6"), d2(bk[0].transfer), S.fMoney);
        var perText = function (per) { return per === "year" ? "Year" : "Payday"; };
        var share = function (r) {
            return 'IF(B' + r + '="","",IF(C' + r + '="Year",ROUNDUP(ROUND(B' + r + '/Income!$B$4,6),2),B' + r + '))';
        };
        var transfer = function (r) { return 'IF(D' + r + '="","",' + tr("D" + r) + ')'; };
        bkt.text("A7", "Savings", S.inText).num("B7", d2(b.savings.cents), S.inMoney).text("C7", perText(b.savings.per), S.inText)
            .f("D7", share(7), d2(bk[1].perPay), S.fMoney).f("E7", transfer(7), d2(bk[1].transfer), S.fMoney);
        var k0 = 8, kTot = k0 + nBkt;
        for (i = 0; i < nBkt; i++) {
            r = k0 + i;
            var k = b.buckets[i], pk = bk[i + 2];
            if (k) bkt.text("A" + r, k.label, S.inText).num("B" + r, d2(k.cents), S.inMoney).text("C" + r, perText(k.per), S.inText);
            else bkt.put("A" + r, { s: S.inText }).put("B" + r, { s: S.inMoney }).put("C" + r, { s: S.inText });
            bkt.f("D" + r, share(r), pk ? d2(pk.perPay) : "", S.fMoney).f("E" + r, transfer(r), pk ? d2(pk.transfer) : "", S.fMoney);
        }
        bkt.list("C7:C" + (kTot - 1), LIST_PER);
        bkt.text("A" + kTot, LABELS.total, S.bold)
            .f("E" + kTot, "SUM(E6:E" + (kTot - 1) + ")", d2(p.allocated), S.fMoneyBold);
        var sPay = kTot + 2, sLiving = kTot + 3, sSpoken = kTot + 4, sFree = kTot + 5, sWarn = kTot + 6;
        bkt.text("A" + sPay, "All take-home pay each payday").f("B" + sPay, "Income!B" + incPayRow, d2(p.incomePerPay), S.fMoney);
        bkt.text("A" + sLiving, "Living money (what's left)", S.bold)
            .f("B" + sLiving, "ROUND(B" + sPay + "-E" + kTot + ",2)", d2(p.living), S.fMoneyBold);
        bkt.text("A" + sSpoken, "Spoken for by everyday spending")
            .f("B" + sSpoken, inBills ? "0" : "'Everyday spending'!F" + eTot, d2(p.everydayPerPay), S.fMoney);
        bkt.text("A" + sFree, "Free to spend", S.bold)
            .f("B" + sFree, "ROUND(B" + sLiving + "-B" + sSpoken + ",2)", d2(p.free), S.fMoneyBold);
        var overText = "Your buckets add up to more than your pay. Lower your savings or a bucket, or look again at your bills.";
        bkt.f("A" + sWarn, 'IF(B' + sLiving + '<0,"' + overText + '","")', p.living < 0 ? overText : "", S.warn);

        // ---- Payday plan (formulas only, so it follows the other sheets)
        var plan = new Sheet("Payday plan", [44, 16]);
        plan.grid = false;
        var per = B.perWord(b.pay.cycle);
        plan.text("A1", "Your payday plan", S.title);
        plan.text("A2", "Made with The Investor Project's Budget Planner on " + longDate(today) + ".", S.note);
        plan.text("A4", "All take-home pay each payday", S.bold).f("B4", "Buckets!B" + sPay, d2(p.incomePerPay), S.fMoneyBold);
        var cycleWord = 'IF(Income!B3="Weekly","week",IF(Income!B3="Monthly","month","fortnight"))';
        plan.f("A6", '"Every "&' + cycleWord + '&", when your pay lands, move:"',
            "Every " + per + ", when your pay lands, move:", S.sub);
        plan.text("A7", "Bills account").f("B7", "Buckets!E6", d2(bk[0].transfer), S.fMoney);
        plan.f("A8", 'IF(Buckets!A7="","Savings",Buckets!A7)', "Savings", 0).f("B8", "Buckets!E7", d2(bk[1].transfer), S.fMoney);
        var shown = Math.max(b.buckets.length + 2, 4);
        for (i = 0; i < shown; i++) {
            r = 9 + i;
            var src = k0 + i;
            pk = bk[i + 2];
            plan.f("A" + r, 'IF(Buckets!A' + src + '="","",Buckets!A' + src + ')', pk ? pk.label : "", 0)
                .f("B" + r, 'IF(Buckets!A' + src + '="","",Buckets!E' + src + ')', pk ? d2(pk.transfer) : "", S.fMoney);
        }
        r = 9 + shown + 1;
        plan.text("A" + r, "Keep in your everyday account", S.bold).f("B" + r, "Buckets!B" + sLiving, d2(p.living), S.fMoneyBold);
        if (!inBills) {
            plan.text("A" + (r + 1), "   of which everyday spending").f("B" + (r + 1), "Buckets!B" + sSpoken, d2(p.everydayPerPay), S.fMoney);
            plan.text("A" + (r + 2), "   free to spend").f("B" + (r + 2), "Buckets!B" + sFree, d2(p.free), S.fMoney);
        }
        plan.f("A" + (r + 3), "Buckets!A" + sWarn, p.living < 0 ? overText : "", S.warn);

        r += 5;
        plan.text("A" + r, "Your head start", S.sub);
        if (p.head.cents) {
            plan.text("A" + (r + 1), "Put this in your Bills account before your first payday").num("B" + (r + 1), d2(p.head.cents), S.moneyBig);
            var why = p.head.causes.map(function (c) { return c.label || "a bill"; });
            plan.text("A" + (r + 2), (why.length ? "So it's there for " + joinAnd(why) + ", which come before enough has built up. " : "") +
                "Worked out by the planner on " + longDate(today) + ", for paydays from " + longDate(p.head.start) +
                ". Open this file in the planner again to update it.", S.note);
        } else {
            plan.text("A" + (r + 1), "Your Bills account doesn't need a head start: your transfers build up before each bill is due.", S.wrap);
        }

        r += 4;
        plan.text("A" + r, "How to set it up", S.sub);
        [
            "1. Open a separate Bills account (and one for each bucket you want kept apart).",
            "2. In your banking app, set up automatic transfers of the amounts above for the day after each payday.",
            "3. Move your direct debits and scheduled payments to come out of the Bills account.",
            "4. Put the head start in the Bills account, so the first bills are covered.",
            "5. What stays in your everyday account is yours to spend."
        ].forEach(function (s, j) { plan.text("A" + (r + 1 + j), s, S.wrap); });

        // ---- About
        var about = new Sheet("About", [100]);
        about.grid = false;
        about.text("A1", "About this budget", S.title);
        [
            "This file was made by the Budget Planner at investorproject.au/tools/budget. You can change any yellow cell; the grey cells and the Payday plan update themselves.",
            "To carry on in the planner, open this file there with \u201cOpen a saved budget\u201d. It reads the yellow cells and works out the rest, including your head start.",
            "How it works: each bill's yearly cost is spread over your paydays in a year and rounded up to the cent, so the Bills account gets a little more than it needs. Weekly is 52 paydays a year, fortnightly 26 and monthly 12.",
            "Some years have 27 fortnightly or 53 weekly paydays. The extra one adds to your Bills account.",
            // The statement ASIC's relief requires, word for word as in
            // calc-important (partials/_tools.html).
            "Important: This calculator is not intended to be relied on for the purposes of making a decision about a financial product. Before you make a financial decision, consider getting advice from a licensed financial adviser (the holder of an Australian financial services licence).",
            "It is general in nature only and does not constitute personal financial advice. It doesn\u2019t take your objectives, financial situation or needs into account.",
            FORMAT
        ].forEach(function (s, j, all) { about.text("A" + (3 + j * 2), s, j === all.length - 1 ? S.note : S.wrap); });

        var sheets = [plan, inc, bil, day, bkt, about];
        var files = [];
        sheets.forEach(function (sh, j) {
            files.push({ name: "xl/worksheets/sheet" + (j + 1) + ".xml", data: utf8(sh.xml(sst, j === 0)) });
        });
        var ct = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
            '<Default Extension="xml" ContentType="application/xml"/>' +
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
            sheets.map(function (sh, j) {
                return '<Override PartName="/xl/worksheets/sheet' + (j + 1) +
                    '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
            }).join("") +
            '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
            '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
            '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
            '</Types>';
        var rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
            '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
            '</Relationships>';
        var stamp = today + "T00:00:00Z";
        var core = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
            'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ' +
            'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
            '<dc:title>My budget</dc:title><dc:creator>The Investor Project Budget Planner</dc:creator>' +
            '<dcterms:created xsi:type="dcterms:W3CDTF">' + stamp + '</dcterms:created>' +
            '<dcterms:modified xsi:type="dcterms:W3CDTF">' + stamp + '</dcterms:modified>' +
            '</cp:coreProperties>';
        var wb = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
            '<bookViews><workbookView activeTab="0"/></bookViews><sheets>' +
            sheets.map(function (sh, j) {
                return '<sheet name="' + esc(sh.name) + '" sheetId="' + (j + 1) + '" r:id="rId' + (j + 1) + '"/>';
            }).join("") +
            '</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>';
        var wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            sheets.map(function (sh, j) {
                return '<Relationship Id="rId' + (j + 1) +
                    '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' +
                    (j + 1) + '.xml"/>';
            }).join("") +
            '<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
            '<Relationship Id="rId' + (sheets.length + 2) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>' +
            '</Relationships>';
        var t = B.fromDay(B.dayNumber(today));
        return zip([
            { name: "[Content_Types].xml", data: utf8(ct) },
            { name: "_rels/.rels", data: utf8(rels) },
            { name: "docProps/core.xml", data: utf8(core) },
            { name: "xl/workbook.xml", data: utf8(wb) },
            { name: "xl/_rels/workbook.xml.rels", data: utf8(wbRels) },
            { name: "xl/styles.xml", data: utf8(styles()) },
            { name: "xl/sharedStrings.xml", data: utf8(sst.xml()) }
        ].concat(files), opts.deflate, t);
    }

    function joinAnd(xs) {
        if (xs.length < 2) return xs.join("");
        return xs.slice(0, -1).join(", ") + " and " + xs[xs.length - 1];
    }

    // ---- Reading --------------------------------------------------------

    function unesc(s) {
        return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, function (m, e) {
            if (e[0] === "#") {
                var n = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
                return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "";
            }
            return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[e];
        });
    }

    // Tag names may carry a namespace prefix (<x:c>), so every pattern allows one.
    var P = "(?:[A-Za-z_][\\w.-]*:)?";

    function attr(attrs, name) {
        var m = new RegExp("(?:^|\\s)" + P + name + "\\s*=\\s*(\"([^\"]*)\"|'([^']*)')").exec(attrs);
        return m ? unesc(m[2] != null ? m[2] : m[3]) : null;
    }

    // texts joins the <t> runs inside an <si> or <is>, leaving out phonetic
    // runs (<rPh>).
    function texts(xml) {
        xml = xml.replace(new RegExp("<" + P + "rPh\\b[\\s\\S]*?</" + P + "rPh>", "g"), "");
        var out = "", m;
        var re = new RegExp("<" + P + "t\\b[^>]*?(?:/>|>([\\s\\S]*?)</" + P + "t>)", "g");
        while ((m = re.exec(xml))) out += m[1] ? unesc(m[1]) : "";
        return out;
    }

    function sharedStrings(xml) {
        var out = [], m;
        if (!xml) return out;
        var re = new RegExp("<" + P + "si\\b[^>]*?(?:/>|>([\\s\\S]*?)</" + P + "si>)", "g");
        while ((m = re.exec(xml))) out.push(m[1] ? texts(m[1]) : "");
        return out;
    }

    // cells reads a worksheet's cells into a map from "B7" to {v, t}: t is
    // "n" (v a number), "s" (v a string) or "b"; empty and error cells are
    // left out.
    function cells(xml, shared) {
        var out = {};
        var sd = new RegExp("<" + P + "sheetData\\b[^>]*?(?:/>|>([\\s\\S]*?)</" + P + "sheetData>)").exec(xml);
        if (!sd || !sd[1]) return out;
        var rowRe = new RegExp("<" + P + "row\\b([^>]*?)(?:/>|>([\\s\\S]*?)</" + P + "row>)", "g");
        var cellRe = new RegExp("<" + P + "c\\b([^>]*?)(?:/>|>([\\s\\S]*?)</" + P + "c>)", "g");
        var vRe = new RegExp("<" + P + "v\\b[^>]*?(?:/>|>([\\s\\S]*?)</" + P + "v>)");
        var isRe = new RegExp("<" + P + "is\\b[^>]*?(?:/>|>([\\s\\S]*?)</" + P + "is>)");
        var rm, cm, rowNo = 0;
        while ((rm = rowRe.exec(sd[1]))) {
            var rAttr = attr(rm[1], "r");
            rowNo = rAttr ? +rAttr : rowNo + 1;
            if (!rm[2]) continue;
            var col = 0;
            cellRe.lastIndex = 0;
            while ((cm = cellRe.exec(rm[2]))) {
                var ref = attr(cm[1], "r");
                var at = ref ? /^([A-Za-z]+)(\d+)$/.exec(ref) : null;
                col = at ? colIndex(at[1].toUpperCase()) : col + 1;
                var row = at ? +at[2] : rowNo;
                var t = attr(cm[1], "t") || "n";
                var body = cm[2] || "";
                var vm = vRe.exec(body);
                var raw = vm && vm[1] != null ? unesc(vm[1]) : null;
                var key = colName(col - 1) + row;
                if (t === "s") {
                    if (raw != null && shared[+raw] != null) out[key] = { v: shared[+raw], t: "s" };
                } else if (t === "inlineStr") {
                    var im = isRe.exec(body);
                    if (im && im[1]) out[key] = { v: texts(im[1]), t: "s" };
                } else if (t === "str" || t === "d") {
                    if (raw != null && raw !== "") out[key] = { v: raw, t: "s" };
                } else if (t === "b") {
                    if (raw != null) out[key] = { v: raw === "1", t: "b" };
                } else if (t !== "e") {
                    if (raw != null && raw.trim() !== "" && isFinite(+raw)) out[key] = { v: +raw, t: "n" };
                }
            }
        }
        return out;
    }

    function norm(s) {
        return String(s).trim().toLowerCase().replace(/\s+/g, " ").replace(/[\u2018\u2019]/g, "'");
    }

    // read opens an .xlsx (bytes) made by write(), in whatever app it was
    // re-saved, and gives {budget, warnings, counts}. It fails with an error
    // whose code is notzip, notbudget, encrypted, nodeflate or toobig.
    function read(bytes) {
        var want = function (n) {
            return /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(n);
        };
        return unzip(bytes, want).then(function (files) {
            var dec = new TextDecoder();
            var get = function (n) { return files[n] ? dec.decode(files[n]) : ""; };
            var wb = get("xl/workbook.xml");
            if (!wb) throw fail("notbudget");
            var date1904 = /date1904\s*=\s*["'](1|true)["']/.test(wb);
            var rels = {}, m;
            var relRe = /<(?:\w+:)?Relationship\b([^>]*)>/g;
            var relXml = get("xl/_rels/workbook.xml.rels");
            while ((m = relRe.exec(relXml))) {
                var id = attr(m[1], "Id"), target = attr(m[1], "Target");
                if (id && target) rels[id] = target.replace(/^\/?xl\//, "").replace(/^\//, "");
            }
            var shared = sharedStrings(get("xl/sharedStrings.xml"));
            var sheets = [];
            var shRe = new RegExp("<" + P + "sheet\\b([^>]*?)/?>", "g");
            while ((m = shRe.exec(wb))) {
                var rid = attr(m[1], "id");
                var path = rid && rels[rid] ? "xl/" + rels[rid] : "";
                if (path && files[path]) sheets.push(cells(get(path), shared));
            }
            if (!sheets.length) throw fail("notbudget");
            return fromCells(sheets, date1904);
        });
    }

    // fromCells finds the budget's tables and settings in parsed sheets.
    function fromCells(sheets, date1904) {
        var warnings = [];
        var warn = function (s) { if (warnings.indexOf(s) < 0) warnings.push(s); };
        var txt = function (c) { return c ? (c.t === "s" ? c.v : c.t === "n" ? String(c.v) : "") : ""; };
        var find = function (words) { // the first cell whose text is words, in sheet order
            var w = norm(words);
            for (var i = 0; i < sheets.length; i++) {
                var refs = Object.keys(sheets[i]);
                for (var j = 0; j < refs.length; j++) {
                    var c = sheets[i][refs[j]];
                    if (c.t === "s" && norm(c.v) === w) {
                        var at = /^([A-Z]+)(\d+)$/.exec(refs[j]);
                        return { sheet: sheets[i], col: colIndex(at[1]), row: +at[2] };
                    }
                }
            }
            return null;
        };
        var cellAt = function (sh, col, row) { return sh[colName(col - 1) + row]; };
        // A table: a cell holding its first header, with its next two to the right.
        var table = function (heads) {
            var h0 = norm(heads[0]), h1 = norm(heads[1]), h2 = norm(heads[2]);
            for (var i = 0; i < sheets.length; i++) {
                var sh = sheets[i], refs = Object.keys(sh);
                for (var j = 0; j < refs.length; j++) {
                    var c = sh[refs[j]];
                    if (c.t !== "s" || norm(c.v) !== h0) continue;
                    var at = /^([A-Z]+)(\d+)$/.exec(refs[j]);
                    var col = colIndex(at[1]), row = +at[2];
                    if (norm(txt(cellAt(sh, col + 1, row))) === h1 && norm(txt(cellAt(sh, col + 2, row))) === h2) {
                        return { sheet: sh, col: col, row: row };
                    }
                }
            }
            return null;
        };
        var cents = function (c, what) {
            if (!c) return 0;
            var v = c.t === "n" ? Math.round(c.v * 100) : B.toCents(txt(c));
            if (!isFinite(v) || v < 0) { warn("Some amounts in " + what + " weren't numbers, so they're left at $0."); return 0; }
            return v;
        };
        // rows reads a table's rows until a Total row (or 300 rows), skipping
        // blank ones.
        var rows = function (t, n, what) {
            var out = [];
            if (!t) return out;
            for (var r = t.row + 1; r <= t.row + 300; r++) {
                var vals = [];
                for (var k = 0; k < n; k++) vals.push(cellAt(t.sheet, t.col + k, r));
                var label = txt(vals[0]).trim();
                if (norm(label) === "total") break;
                if (!label && !vals[1]) continue;
                out.push(vals);
            }
            if (out.length > B.MAX_ROWS) warn("Only the first " + B.MAX_ROWS + " rows of " + what + " were opened.");
            return out;
        };
        var freq = function (c, what) {
            var f = B.freqFromText(txt(c));
            if (!f || f === "pay") {
                if (txt(c).trim()) warn("Some of " + what + " had a \u201cHow often\u201d the planner didn't know, so they're set to Monthly.");
                return "month";
            }
            return f;
        };
        var counts = { incomes: 0, bills: 0, everyday: 0, buckets: 0 };
        var raw = { pay: {}, incomes: [], bills: [], everyday: [], buckets: [], savings: { cents: 0, per: "pay" } };
        var found = 0;

        var s = find(LABELS.cycle);
        if (s) {
            found++;
            var cyc = B.freqFromText(txt(cellAt(s.sheet, s.col + 1, s.row)));
            raw.pay.cycle = B.CYCLES.indexOf(cyc) >= 0 ? cyc : "fortnight";
            if (B.CYCLES.indexOf(cyc) < 0) warn("How often you're paid wasn't weekly, fortnightly or monthly, so it's set to fortnightly.");
        }
        s = find(LABELS.pay);
        if (s) { found++; raw.pay.cents = cents(cellAt(s.sheet, s.col + 1, s.row), "your pay"); }
        s = find(LABELS.next);
        if (s) {
            var nc = cellAt(s.sheet, s.col + 1, s.row);
            if (nc && nc.t === "n") raw.pay.next = B.isoOf(Math.floor(nc.v) - 25569 + (date1904 ? 1462 : 0));
            else if (nc && /^\d{4}-\d{2}-\d{2}/.test(txt(nc))) raw.pay.next = txt(nc).slice(0, 10);
        }
        s = find(LABELS.round);
        if (s) {
            var rc = cellAt(s.sheet, s.col + 1, s.row);
            raw.roundUp = !(rc && (rc.t === "b" ? rc.v === false : /^(no|n|false)$/i.test(txt(rc).trim())));
        }

        var t = table(LABELS.incomes);
        if (t) {
            found++;
            rows(t, 3, "your other income").forEach(function (v) {
                raw.incomes.push({ label: txt(v[0]), cents: cents(v[1], "your other income"), freq: freq(v[2], "your other income") });
            });
        }
        t = table(LABELS.bills);
        if (t) {
            found++;
            rows(t, 4, "your bills").forEach(function (v) {
                var f = freq(v[2], "your bills");
                var due = B.monthFromText(txt(v[3]));
                if (due < 0) { warn("Some bills had a \u201cNext due\u201d the planner didn't know, so they're set to Not sure."); due = 0; }
                raw.bills.push({ label: txt(v[0]), cents: cents(v[1], "your bills"), freq: f, due: due });
            });
        }
        t = table(LABELS.everyday);
        if (t) {
            found++;
            rows(t, 3, "your everyday spending").forEach(function (v) {
                raw.everyday.push({ label: txt(v[0]), cents: cents(v[1], "your everyday spending"), freq: freq(v[2], "your everyday spending") });
            });
        }
        t = table(LABELS.buckets);
        if (t) {
            found++;
            var list = rows(t, 3, "your buckets");
            // The first row is Bills (worked out), the second Savings.
            if (list.length && norm(txt(list[0][0])) === "bills") list.shift();
            list.forEach(function (v, j) {
                var pf = B.freqFromText(txt(v[2]));
                var item = { label: txt(v[0]), cents: cents(v[1], "your buckets"), per: pf === "year" ? "year" : "pay" };
                if (pf && pf !== "pay" && pf !== "year") warn("A bucket's \u201cPer\u201d wasn't Payday or Year, so it's set to Payday.");
                if (j === 0) raw.savings = { cents: item.cents, per: item.per };
                else raw.buckets.push(item);
            });
        }
        if (!found) throw fail("notbudget");
        var budget = B.normalise(raw);
        budget.step = 4;
        counts.incomes = budget.incomes.length;
        counts.bills = budget.bills.length;
        counts.everyday = budget.everyday.length;
        counts.buckets = budget.buckets.length;
        return { budget: budget, warnings: warnings, counts: counts };
    }

    var api = {
        FORMAT: FORMAT,
        LABELS: LABELS,
        MAX_FILE: MAX_FILE,
        crc32: crc32,
        zip: zip,
        unzip: unzip,
        write: write,
        read: read,
        cells: cells,
        sharedStrings: sharedStrings,
        colName: colName
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
        return;
    }
    window.BudgetXlsx = api;
})();
