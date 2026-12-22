# Runs the cases from gen-cases.mjs through Rob's spreadsheets in Excel (over
# COM) and saves what Excel works out, for mortgage.test.mjs and
# super.test.mjs; -Compare runs every age through Rach's super balance
# comparison sheet for super-compare.test.mjs, -Pension every age and a
# spread of balances through Rach's minimum pension sheet for pension.test.mjs,
# and -RentBuy the rent-vs-buy cases for rent-vs-buy.test.mjs.
# The spreadsheets stay out of git (.local/calculators).
#
# PowerShell on James's PC, in C:\Projects\go\game\testdata\calculators\excel
# (needs Excel installed):
#
#   node gen-cases.mjs
#   .\excel-capture.ps1 -Mortgage "..\..\..\.local\calculators\CPW Mortgage Freedom Calculator Aug 26 (1).xlsx" `
#                       -Super "..\..\..\.local\calculators\Super Starting Early Calculator Aug 2026.xlsx"
#   .\excel-capture.ps1 -Compare "..\..\..\.local\calculators\Super_Balance_Comparison_Calculator.xlsx"
#   .\excel-capture.ps1 -Pension "..\..\..\.local\calculators\CPW_Minimum_Pension_Payment_Calculator.xlsx"
#   .\excel-capture.ps1 -RentBuy "..\..\..\.local\calculators\Buy_vs_Rent_Calculator_Simplified.xlsx"
#   cd ..\..\..; node --test "testdata/calculators/*.test.mjs"
#
# Each workbook is opened read-only and closed without saving.
param([string]$Mortgage, [string]$Super, [string]$Compare, [string]$Pension, [string]$RentBuy)

$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$out = Split-Path $here -Parent

# An Excel error (#N/A and the like) comes back as an Int32 code; save null.
function Get-Num($v) {
    if ($v -is [int]) { return $null }
    return [double]$v
}

$xl = New-Object -ComObject Excel.Application
$xl.Visible = $false; $xl.DisplayAlerts = $false
try {
    if ($Mortgage) {
        $cases = Get-Content "$here\mortgage-inputs.json" -Raw | ConvertFrom-Json
        $wb = $xl.Workbooks.Open((Resolve-Path $Mortgage).Path, 0, $true)
        $m = $wb.Worksheets.Item('Mortgage Freedom'); $s = $wb.Worksheets.Item('Calculation Schedule')
        try { $m.Unprotect() } catch {}
        $res = @()
        foreach ($c in $cases) {
            $m.Range('C7').Value2 = [double]$c.loan
            $m.Range('C8').Value2 = [double]$c.rate
            $m.Range('C9').Value2 = [double]$c.term
            $m.Range('C10').Value2 = [string]$c.freq
            $m.Range('F7').Value2 = [double]$c.extra
            $xl.CalculateFull()
            # Balances after these periods: F is the original schedule,
            # O the one with the extra repayment.
            $samples = @()
            foreach ($k in 1, 12, 26, 52, 100, 260, 520, 1000, 2600) {
                $samples += [pscustomobject]@{ period = $k; base = (Get-Num $s.Range("F$(1 + $k)").Value2); withExtra = (Get-Num $s.Range("O$(1 + $k)").Value2) }
            }
            $res += [pscustomobject]@{
                input        = $c
                regular      = Get-Num $m.Range('F8').Value2
                baseInterest = Get-Num $s.Range('Q3').Value2
                interest     = Get-Num $s.Range('Q4').Value2
                saved        = Get-Num $m.Range('B16').Value2
                periods      = Get-Num $s.Range('Q6').Value2
                monthsSaved  = Get-Num $s.Range('Q8').Value2
                samples      = $samples
            }
        }
        $wb.Close($false)
        $res | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8NoBOM "$out\mortgage-excel.json"
        "mortgage: $($res.Count) cases"
    }

    if ($Super) {
        $cases = Get-Content "$here\super-inputs.json" -Raw | ConvertFrom-Json
        $wb = $xl.Workbooks.Open((Resolve-Path $Super).Path, 0, $true)
        $sheet = $wb.Worksheets.Item('Calculations')
        # The Calculator sheet is password-protected, so the inputs go into
        # the hidden Calculations sheet's three input cells instead, worked
        # out exactly as its formulas do:
        #   G1 = Calculator!C6 * (1 - Calculator!F6)   weekly after contribution tax
        #   G2 = Calculator!C8 - Calculator!F8 * Calculator!I8   return after tax
        #   G4 = Calculator!I6                         inflation
        # Every figure after those comes from the sheet's own formulas.
        $res = @()
        foreach ($c in $cases) {
            $sheet.Range('G1').Value2 = [double]$c.weekly * (1 - [double]$c.ctax)
            $sheet.Range('G2').Value2 = [double]$c.ret - [double]$c.income * [double]$c.itax
            $sheet.Range('G4').Value2 = [double]$c.inflation
            $xl.CalculateFull()
            # Rows 4 to 44 are ages 20 to 60. H:J are future dollars for the
            # starts at 20, 30 and 40; B:D the same in today's dollars.
            $nominal = $sheet.Range('H4:J44').Value2; $today = $sheet.Range('B4:D44').Value2
            $paths = @(); $reals = @()
            foreach ($j in 1..3) {
                $paths += , @(1..41 | ForEach-Object { Get-Num $nominal[$_, $j] })
                $reals += , @(1..41 | ForEach-Object { Get-Num $today[$_, $j] })
            }
            $res += [pscustomobject]@{ input = $c; paths = $paths; reals = $reals }
        }
        $wb.Close($false)
        $res | ConvertTo-Json -Depth 6 -Compress | Set-Content -Encoding utf8NoBOM "$out\super-excel.json"
        "super: $($res.Count) cases"
    }

    if ($Compare) {
        $wb = $xl.Workbooks.Open((Resolve-Path $Compare).Path, 0, $true)
        $calc = $wb.Worksheets.Item('Super Calculator'); $data = $wb.Worksheets.Item('Data')
        try { $calc.Unprotect() } catch {}
        # The Data tab as typed: Tables 1 and 2 (A6:H18), 3 (A23:G34), 4 (A39:G50).
        $table = {
            param($range)
            $v = $data.Range($range).Value2
            $rows = @()
            for ($i = 1; $i -le $v.GetLength(0); $i++) {
                $rows += , @(1..$v.GetLength(1) | ForEach-Object { if ($_ -eq 1) { [string]$v[$i, 1] } else { [double]$v[$i, $_] } })
            }
            , $rows
        }
        $res = [ordered]@{ byAge = (& $table 'A6:H18'); male = (& $table 'A23:G34'); female = (& $table 'A39:G50'); cases = @() }
        # Every age the sheet allows, for each gender. The percentiles come
        # from a first pass; then B26's sentence for balances of 0 and either
        # side of each percentile.
        foreach ($g in 'Female', 'Male') {
            foreach ($age in 15..110) {
                $calc.Range('C10').Value2 = [double]$age
                $calc.Range('C11').Value2 = $g
                $calc.Range('C12').Value2 = [double]0
                $xl.Calculate()
                $bands = @('C24', 'D24', 'E24', 'F24', 'G24' | ForEach-Object { Get-Num $calc.Range($_).Value2 })
                $case = [ordered]@{
                    age = $age; gender = $g.ToLower()
                    group = [string]$calc.Range('C15').Value2
                    average = Get-Num $calc.Range('C18').Value2; median = Get-Num $calc.Range('D18').Value2
                    allAverage = Get-Num $calc.Range('C19').Value2; allMedian = Get-Num $calc.Range('D19').Value2
                    pctGroup = [string]$calc.Range('B22').Value2
                    bands = $bands; sentences = @()
                }
                $balances = @(0) + @($bands | ForEach-Object { $_ - 1; $_ })
                foreach ($b in $balances) {
                    $calc.Range('C12').Value2 = [double]$b
                    $xl.Calculate()
                    $case.sentences += [pscustomobject]@{ balance = $b; sentence = [string]$calc.Range('B26').Value2 }
                }
                $res.cases += [pscustomobject]$case
            }
        }
        $wb.Close($false)
        [pscustomobject]$res | ConvertTo-Json -Depth 6 -Compress | Set-Content -Encoding utf8NoBOM "$out\super-compare-excel.json"
        "super-compare: $($res.cases.Count) cases"
    }
    if ($Pension) {
        $wb = $xl.Workbooks.Open((Resolve-Path $Pension).Path, 0, $true)
        $calc = $wb.Worksheets.Item('Pension Calculator')
        try { $calc.Unprotect() } catch {}
        # Every age the sheet allows (18 to 120) at its example balance, then
        # both ends of each age band at balances that land on a $5 (ties for
        # the rounding to $10), have cents, or are very large.
        $runs = @(18..120 | ForEach-Object { , @($_, 500000) })
        $balances = 0, 0.01, 99.99, 125, 250, 375, 500, 625, 1500, 2500, 7142.86, 12345.67, 71428.57, 99995, 250000, 333333.33, 1234567.89, 5000000.5, 1e9
        foreach ($age in 18, 64, 65, 74, 75, 79, 80, 84, 85, 89, 90, 94, 95, 120) {
            foreach ($b in $balances) { $runs += , @($age, $b) }
        }
        $res = @()
        foreach ($r in $runs) {
            $calc.Range('F5').Value2 = [double]$r[0]
            $calc.Range('F8').Value2 = [double]$r[1]
            $xl.Calculate()
            $res += [pscustomobject]@{
                age = $r[0]; balance = $r[1]
                band = [string]$calc.Range('F12').Value2
                rate = Get-Num $calc.Range('F15').Value2
                payment = Get-Num $calc.Range('F18').Value2
            }
        }
        $wb.Close($false)
        $res | ConvertTo-Json -Depth 4 -Compress | Set-Content -Encoding utf8NoBOM "$out\pension-excel.json"
        "pension: $($res.Count) cases"
    }
    if ($RentBuy) {
        $cases = Get-Content "$here\rent-vs-buy-inputs.json" -Raw | ConvertFrom-Json
        $wb = $xl.Workbooks.Open((Resolve-Path $RentBuy).Path, 0, $true)
        # Just after opening, Excel can answer null for Worksheets once.
        for ($try = 0; $try -lt 20 -and $null -eq $wb.Worksheets; $try++) { Start-Sleep -Milliseconds 100 }
        $d = $wb.Worksheets.Item('Dashboard'); $a = $wb.Worksheets.Item('Annual Summary')
        try { $d.Unprotect() } catch {}
        $xl.Calculation = -4135 # manual: one recalculation a case
        $res = @()
        foreach ($c in $cases) {
            $d.Range('B5').Value2 = [double]$c.price
            $d.Range('B6').Value2 = [double]$c.deposit
            $d.Range('B7').Value2 = [double]($c.price - $c.deposit)
            $d.Range('B8').Value2 = [double]$c.rate
            $d.Range('B9').Value2 = [double]$c.term
            $d.Range('B10').Value2 = [double]$c.years
            $d.Range('B11').Value2 = [double]$c.costs
            $d.Range('B12').Value2 = [double]$c.costRise
            $d.Range('B13').Value2 = [double]$c.rent
            $d.Range('B14').Value2 = [double]$c.rentRise
            $d.Range('B15').Value2 = [double]$c.ret
            $d.Range('B16').Value2 = [double]$c.growth
            $xl.CalculateFull()
            # Columns C to L of a few years: rent, repayments, interest,
            # principal, running costs, owner's total, the difference, the
            # renter's portfolio, the loan and the home.
            $rows = @()
            foreach ($y in (@(1, 2, 5, 10, 20, 26, $c.years) | Where-Object { $_ -le $c.years } | Sort-Object -Unique)) {
                $v = $a.Range("C$(4 + $y):L$(4 + $y)").Value2
                $rows += [pscustomobject]@{ year = $y; figures = @(1..10 | ForEach-Object { Get-Num $v[1, $_] }) }
            }
            $f = $d.Range('F5:F18').Value2
            $res += [pscustomobject]@{
                input = $c; rows = $rows
                repayment = Get-Num $f[1, 1]; repayments = Get-Num $f[2, 1]; interest = Get-Num $f[3, 1]
                costs = Get-Num $f[4, 1]; rent = Get-Num $f[5, 1]; difference = Get-Num $f[6, 1]
                portfolio = Get-Num $f[8, 1]; home = Get-Num $f[9, 1]; growthNeeded = Get-Num $f[11, 1]; loan = Get-Num $f[14, 1]
            }
        }
        $wb.Close($false)
        $res | ConvertTo-Json -Depth 6 -Compress | Set-Content -Encoding utf8NoBOM "$out\rent-vs-buy-excel.json"
        "rent-vs-buy: $($res.Count) cases"
    }
} finally {
    $xl.Quit()
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($xl)
}
