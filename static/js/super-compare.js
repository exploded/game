// Super Balance Comparison Calculator (/tools/super-compare), rebuilt from
// Rach Todman's spreadsheet "Super_Balance_Comparison_Calculator.xlsx"
// (November 2026, sent on by Rob). Everything happens here in the browser:
// nothing typed is sent anywhere or saved, not even to localStorage.
//
// It's lookups, not sums, as in the sheet:
// - The average and median for the visitor's age group and gender, and for
//   everyone that age (ASFA Tables 1 and 2, the sheet's Data!A6:H18).
// - The 10th, 25th, 50th, 75th and 90th percentiles for their age group and
//   gender (Tables 3 and 4, Data!A23:G34 and A39:G50), whose age groups
//   differ from Tables 1 and 2 ("Under 20" against "Under 18" and "18–24").
// - A sentence for the band the balance falls in (the sheet's B26): a balance
//   equal to a percentile counts as in the band above it.
// An age picks the last group starting at or below it, like the sheet's
// MATCH(age, from, 1).
//
// DATA is copied from the sheet's Data tab, which quotes ASFA, "An update on
// Superannuation Account Balances: 2026 Edition" (August 2026), balances at
// June 2024. When ASFA publishes a new edition, replace DATA and the dates in
// the template, and rerun super-compare.test.mjs (it checks DATA against the
// sheet's figures in super-compare-excel.json).
(function () {
    "use strict";

    var DATA = {
        // Age group, from age, male average, male median, female average,
        // female median, everyone's average, everyone's median.
        byAge: [
            ["Under 18", 0, 8465, 408, 5291, 238, 6890, 307],
            ["18–24", 18, 10353, 6380, 9204, 5784, 9783, 6071],
            ["25–29", 25, 29044, 21742, 26569, 21048, 27822, 21395],
            ["30–34", 30, 58461, 42962, 49446, 38070, 54009, 40426],
            ["35–39", 35, 101642, 78289, 80647, 61022, 91265, 69200],
            ["40–44", 40, 150305, 116076, 117067, 85804, 134054, 100330],
            ["45–49", 45, 206484, 154751, 158331, 110864, 182866, 131705],
            ["50–54", 50, 271498, 192196, 205029, 134309, 238616, 161375],
            ["55–59", 55, 341115, 220560, 260199, 154732, 301151, 185120],
            ["60–64", 60, 413700, 236126, 327440, 174655, 371379, 203326],
            ["65–69", 65, 466600, 230766, 407328, 207187, 437422, 218631],
            ["70–74", 70, 516393, 227027, 468678, 228978, 492903, 227982],
            ["75 or more", 75, 562305, 200477, 484818, 195201, 525439, 197878]
        ],
        // Age group, from age, then the 10th, 25th, 50th, 75th and 90th
        // percentiles.
        male: [
            ["Under 20", 0, 172, 601, 1796, 4180, 7462],
            ["20–24", 20, 1705, 4637, 10104, 17750, 26864],
            ["25–29", 25, 3229, 10442, 24088, 41607, 63283],
            ["30–34", 30, 6273, 18646, 47500, 86495, 131354],
            ["35–39", 35, 11121, 33888, 86821, 151867, 228701],
            ["40–44", 40, 16838, 53276, 127462, 223376, 335190],
            ["45–49", 45, 24752, 77906, 172103, 302441, 464974],
            ["50–54", 50, 30306, 96471, 214225, 394349, 631380],
            ["55–59", 55, 36668, 116122, 254111, 488745, 840973],
            ["60–64", 60, 26165, 109810, 277172, 581839, 1058983],
            ["65–69", 65, 12609, 83168, 274579, 652128, 1298578],
            ["70 and over", 70, 17257, 103053, 341598, 846324, 1717008]
        ],
        female: [
            ["Under 20", 0, 132, 499, 1484, 3307, 5774],
            ["20–24", 20, 1647, 4336, 9044, 15663, 23649],
            ["25–29", 25, 2785, 9587, 23055, 39288, 56964],
            ["30–34", 30, 5045, 16029, 41147, 75001, 108397],
            ["35–39", 35, 7826, 23826, 66063, 119382, 179058],
            ["40–44", 40, 10633, 33772, 92408, 171184, 265750],
            ["45–49", 45, 14378, 46012, 120599, 229105, 364777],
            ["50–54", 50, 19287, 62000, 147880, 291415, 488450],
            ["55–59", 55, 24043, 74224, 172520, 351726, 633057],
            ["60–64", 60, 20689, 81302, 199530, 432534, 827775],
            ["65–69", 65, 13853, 76226, 240959, 585874, 1133024],
            ["70 and over", 70, 29275, 112940, 324349, 812695, 1719086]
        ]
    };
    var MIN_AGE = 15, MAX_AGE = 110; // the sheet's data validation

    // row is the last row whose group starts at or below age.
    function row(rows, age) {
        var r = rows[0];
        for (var i = 0; i < rows.length && rows[i][1] <= age; i++) r = rows[i];
        return r;
    }

    // The sheet's B26, from the lowest band (0) to the top 10% (5). people is
    // "females" or "males".
    var SENTENCES = [
        "Your balance is in the lowest 10% for {p} your age – it’s worth a chat about ways to build it up.",
        "Your balance is in the lower 25% for {p} your age – there may be simple ways to help it catch up.",
        "Your balance is a little below the middle for {p} your age – small changes now can make a big difference.",
        "Your balance is above the middle – higher than around half of {p} your age.",
        "Your balance sits in the top 25% of {p} your age.",
        "Your balance is higher than around 90% of {p} your age. Great work – now it’s about making it count."
    ];

    // compare looks up one person:
    //   age      whole years, MIN_AGE to MAX_AGE
    //   gender   "female" or "male"
    //   balance  their total super, dollars
    // It returns:
    //   group, average, median      their age group (Tables 1 and 2) and its
    //                               figures for their gender
    //   allAverage, allMedian       the same for everyone that age
    //   pctGroup, bands             their percentile age group (Tables 3 and
    //                               4) and its five percentiles
    //   band                        0 (lowest 10%) to 5 (top 10%)
    //   sentence                    the sheet's line for that band
    function compare(age, gender, balance) {
        var male = gender === "male";
        var a = row(DATA.byAge, age);
        var p = row(male ? DATA.male : DATA.female, age);
        var bands = p.slice(2);
        var band = 0;
        while (band < bands.length && balance >= bands[band]) band++;
        return {
            group: a[0],
            average: male ? a[2] : a[4],
            median: male ? a[3] : a[5],
            allAverage: a[6],
            allMedian: a[7],
            pctGroup: p[0],
            bands: bands,
            band: band,
            sentence: SENTENCES[band].replace("{p}", male ? "males" : "females")
        };
    }

    var api = { DATA: DATA, compare: compare, MIN_AGE: MIN_AGE, MAX_AGE: MAX_AGE };

    if (typeof module !== "undefined") {
        module.exports = api;
        return;
    }

    // ---- The page ----

    var root = document.querySelector("[data-bcalc]");
    if (!root) return;

    var whole = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });
    var money = function (v) { return whole.format(Math.round(v)); };
    var out = function (name) { return root.querySelector('[data-out="' + name + '"]'); };
    var field = function (name) { return root.querySelector('[data-k="' + name + '"]'); };
    var num = function (el) {
        var s = el.value.replace(/[^0-9.]/g, "");
        return s === "" ? NaN : parseFloat(s);
    };

    // The headline for each band, shorter than its sentence.
    var BAND_NAMES = ["Lowest 10%", "Lowest 25%", "Below the middle", "Above the middle", "Top 25%", "Top 10%"];

    // diff says how far the balance is above or below a figure.
    function diff(balance, figure) {
        var d = balance - figure;
        if (Math.round(d) === 0) return "The same";
        return money(Math.abs(d)) + (d > 0 ? " above" : " below");
    }

    function check(age, balance) {
        if (isNaN(age)) return "Enter your age.";
        if (age !== Math.floor(age) || age < MIN_AGE || age > MAX_AGE) return "Enter your age in whole years, from " + MIN_AGE + " to " + MAX_AGE + ".";
        if (isNaN(balance)) return "Enter your super balance.";
        if (balance > 100e6) return "Enter a balance of $100 million or less.";
        return "";
    }

    function update() {
        var age = num(field("age")), balance = num(field("balance"));
        var gender = root.querySelector('[data-k="gender"]:checked').value;
        var err = check(age, balance);
        var errEl = out("error");
        root.classList.toggle("mcalc-invalid", !!err);
        errEl.hidden = !err;
        errEl.textContent = err;
        if (err) return;

        var r = compare(age, gender, balance);
        var people = gender === "male" ? "Males" : "Females";

        out("who").textContent = people + " aged " + r.pctGroup;
        out("band").textContent = BAND_NAMES[r.band];
        out("sentence").textContent = r.sentence;

        out("row-you").textContent = people + " aged " + r.group;
        out("row-all").textContent = "Everyone aged " + r.group;
        out("average").textContent = money(r.average);
        out("median").textContent = money(r.median);
        out("all-average").textContent = money(r.allAverage);
        out("all-median").textContent = money(r.allMedian);
        out("vs-average").textContent = diff(balance, r.average);
        out("vs-median").textContent = diff(balance, r.median);
        out("vs-all-average").textContent = diff(balance, r.allAverage);
        out("vs-all-median").textContent = diff(balance, r.allMedian);

        out("chart-title").textContent = "You and " + people.toLowerCase() + " aged " + r.pctGroup;
        drawBars([
            { label: "Lowest 10% have less than", v: r.bands[0] },
            { label: "Lowest 25% have less than", v: r.bands[1] },
            { label: "Median (middle)", v: r.bands[2] },
            { label: "Average", v: r.average, note: r.group !== r.pctGroup ? "aged " + r.group : "" },
            { label: "Top 25% have more than", v: r.bands[3] },
            { label: "Top 10% have more than", v: r.bands[4] },
            { label: "You", v: balance, you: true }
        ]);
    }

    // drawBars draws the sheet's chart as horizontal bars, which keep their
    // labels readable on a phone.
    function drawBars(bars) {
        var list = out("bars");
        var max = 0;
        bars.forEach(function (b) { if (b.v > max) max = b.v; });
        list.textContent = "";
        bars.forEach(function (b) {
            var li = document.createElement("li");
            li.className = "bc-bar" + (b.you ? " bc-bar-you" : "");
            var label = document.createElement("span");
            label.className = "bc-bar-label";
            label.textContent = b.label;
            if (b.note) {
                var note = document.createElement("small");
                note.textContent = " (" + b.note + ")";
                label.appendChild(note);
            }
            var track = document.createElement("span");
            track.className = "bc-bar-track";
            var fill = document.createElement("span");
            fill.className = "bc-bar-fill";
            fill.style.width = (max > 0 ? Math.max(0.5, b.v / max * 100) : 0.5).toFixed(2) + "%";
            track.appendChild(fill);
            var value = document.createElement("span");
            value.className = "bc-bar-value";
            value.textContent = money(b.v);
            li.appendChild(label);
            li.appendChild(track);
            li.appendChild(value);
            list.appendChild(li);
        });
    }

    // Thousands separators go back into the balance on leaving the box.
    root.addEventListener("focusout", function (ev) {
        if (!ev.target.hasAttribute || !ev.target.hasAttribute("data-money")) return;
        var v = num(ev.target);
        if (!isNaN(v)) ev.target.value = Math.round(v).toLocaleString("en-AU");
    });
    root.addEventListener("input", update);
    root.addEventListener("change", update);
    update();
})();
