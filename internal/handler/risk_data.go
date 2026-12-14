package handler

// riskHistory is each Australian financial year's total return (year to
// 30 June, %, income reinvested) for the six asset classes in riskAssets,
// and CPI for the year to the June quarter. Every figure was read from a
// published table, none estimated; the yearly series is never shown, only
// the statistics worked out from it (risk_history.go).
//
// Asset classes: "Financial year total returns (%) for the major asset
// classes", Vanguard Index Chart brochure (table compiled by Andex Charts),
// 2026 edition p. 3 for FY1997-2026
// (https://fund-docs.vanguard.com/AU-Vanguard_Index_Chart_Brochure.pdf),
// the 2025 edition for FY1996, 2024 for FY1995, 2021 for FY1992-94, 2020
// for FY1991 and 2019 for FY1990. Where editions differ (four cells, by
// 0.1), the newer figure is used. The 2026 edition misprints FY2000 as
// "1900".
//
//   - Australian shares: S&P/ASX All Ordinaries Accumulation Index
//   - International shares: MSCI World ex-Australia Net, in AUD, unhedged
//   - Australian property: S&P/ASX 200 A-REIT Accumulation Index
//   - Australian bonds: Bloomberg AusBond Composite 0+ Yr Index
//   - International bonds: Citigroup World Government Bond Index hedged to
//     AUD until June 2008, then Bloomberg Global Treasury hedged to AUD
//   - Cash: Bloomberg AusBond Bank Bill Index
//
// CPI: RBA Statistical Table G1, series GCPIAGYP (all groups, year-ended
// to the June quarter).
//
// The table starts at FY1990, the first year every edition has all six.
// Each new edition (published each July) adds a year: append it here.
var riskHistory = []riskYear{
	{1990, [6]float64{4.1, 1.9, 15.2, 17.8, 13.1, 18.5}, 7.7},
	{1991, [6]float64{5.9, -2.0, 7.7, 22.4, 15.3, 13.5}, 3.4},
	{1992, [6]float64{13.0, 7.1, 14.7, 22.0, 15.8, 9.0}, 1.2},
	{1993, [6]float64{8.7, 31.8, 17.1, 13.9, 14.7, 5.9}, 1.9},
	{1994, [6]float64{15.5, 0.0, 9.8, -1.1, 2.1, 4.9}, 1.8},
	{1995, [6]float64{6.4, 14.2, 7.9, 11.9, 13.1, 7.1}, 4.5},
	{1996, [6]float64{14.3, 6.7, 3.6, 9.5, 11.2, 7.8}, 3.1},
	{1997, [6]float64{26.8, 28.6, 28.5, 16.8, 12.1, 6.8}, 0.3},
	{1998, [6]float64{1.0, 42.2, 10.0, 10.9, 11.0, 5.1}, 0.7},
	{1999, [6]float64{14.1, 8.2, 4.3, 3.3, 5.5, 5.0}, 1.1},
	{2000, [6]float64{16.8, 23.8, 12.1, 6.2, 5.0, 5.6}, 3.1},
	{2001, [6]float64{8.8, -6.0, 14.1, 7.4, 9.0, 6.1}, 6.1},
	{2002, [6]float64{-4.5, -23.5, 15.5, 6.2, 8.0, 4.7}, 2.8},
	{2003, [6]float64{-1.1, -18.5, 12.1, 9.8, 12.2, 5.0}, 2.7},
	{2004, [6]float64{22.4, 19.4, 17.2, 2.3, 3.5, 5.3}, 2.5},
	{2005, [6]float64{24.7, 0.1, 18.1, 7.8, 12.3, 5.6}, 2.5},
	{2006, [6]float64{24.2, 19.9, 18.0, 3.4, 1.2, 5.8}, 4.0},
	{2007, [6]float64{30.3, 7.8, 25.9, 4.0, 5.2, 6.4}, 2.1},
	{2008, [6]float64{-12.1, -21.3, -36.3, 4.4, 8.7, 7.3}, 4.5},
	{2009, [6]float64{-22.1, -16.2, -42.3, 10.8, 11.5, 5.5}, 1.4},
	{2010, [6]float64{13.8, 5.2, 20.4, 7.9, 9.3, 3.9}, 3.1},
	{2011, [6]float64{12.2, 2.7, 5.8, 5.5, 5.7, 5.0}, 3.6},
	{2012, [6]float64{-7.0, -0.5, 11.0, 12.4, 11.9, 4.7}, 1.2},
	{2013, [6]float64{20.7, 33.1, 24.2, 2.8, 4.4, 3.3}, 2.4},
	{2014, [6]float64{17.6, 20.4, 11.1, 6.1, 7.2, 2.7}, 3.1},
	{2015, [6]float64{5.7, 25.2, 20.3, 5.6, 6.3, 2.6}, 1.5},
	{2016, [6]float64{2.0, 0.4, 24.6, 7.0, 10.8, 2.2}, 1.0},
	{2017, [6]float64{13.1, 14.7, -6.3, 0.2, -1.0, 1.8}, 1.9},
	{2018, [6]float64{13.7, 15.4, 13.0, 3.1, 2.5, 1.8}, 2.1},
	{2019, [6]float64{11.0, 11.9, 19.3, 9.6, 7.0, 2.0}, 1.5},
	{2020, [6]float64{-7.2, 5.2, -21.3, 4.2, 5.3, 0.8}, -0.3},
	{2021, [6]float64{30.2, 27.5, 33.2, -0.8, -1.4, 0.1}, 3.8},
	{2022, [6]float64{-7.4, -6.5, -12.3, -10.5, -8.2, 0.1}, 6.2},
	{2023, [6]float64{14.8, 22.6, 8.1, 1.2, -1.5, 2.9}, 6.0},
	{2024, [6]float64{12.5, 19.9, 24.6, 3.7, 1.9, 4.4}, 3.8},
	{2025, [6]float64{13.2, 18.6, 14.0, 6.8, 4.8, 4.4}, 2.1},
	{2026, [6]float64{5.7, 14.9, -2.2, 1.5, 1.8, 3.9}, 3.9},
}

// riskHistorySource is the sources line on the page and in the email.
const riskHistorySource = "Australian financial years 1990 to 2026 from the Vanguard Index Chart (Andex Charts): All Ordinaries, MSCI World ex-Australia in Australian dollars, ASX 200 A-REITs, Bloomberg AusBond Composite, world government bonds hedged to Australian dollars and bank bills; inflation from the RBA (CPI). Each profile's mix is rebalanced every year, with no fees or tax taken off"
