# Renders the phone apps' icon and splash (docs/brand/app/*.svg, made by
# logo.mjs) into app/assets/ with headless Chrome, then runs @capacitor/assets
# to make every size iOS and Android need. Run after `node docs/brand/logo.mjs`
# and `npm install` in app/.
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$appDir = Join-Path $here '..\..\app' | Resolve-Path
$assets = Join-Path $appDir 'assets'
New-Item -ItemType Directory -Force $assets | Out-Null
$chrome = @('C:\Program Files\Google\Chrome\Application\chrome.exe',
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $chrome) { throw 'Chrome not found' }

# source svg, output png, size, keep transparency? (the iOS icon mustn't
# have an alpha channel, so the opaque ones are saved as 24-bit)
$jobs = @(
  @{ svg = 'icon.svg';            png = 'icon-only.png';       size = 1024; alpha = $false },
  @{ svg = 'icon-foreground.svg'; png = 'icon-foreground.png'; size = 1024; alpha = $true },
  @{ svg = 'icon-background.svg'; png = 'icon-background.png'; size = 1024; alpha = $false },
  @{ svg = 'splash.svg';          png = 'splash.png';          size = 2732; alpha = $false },
  @{ svg = 'splash.svg';          png = 'splash-dark.png';     size = 2732; alpha = $false }
)

Add-Type -AssemblyName System.Drawing
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) "app-icons-$PID"
New-Item -ItemType Directory -Force $tmp | Out-Null
foreach ($j in $jobs) {
  $src = 'file:///' + ((Join-Path $here "app\$($j.svg)") -replace '\\', '/')
  $page = Join-Path $tmp 'page.html'
  Set-Content $page "<!doctype html><html><body style=`"margin:0;background:transparent`"><img src=`"$src`" style=`"display:block;width:100vw;height:100vh`"></body></html>"
  $shot = Join-Path $tmp 'shot.png'
  Remove-Item $shot -ErrorAction SilentlyContinue
  & $chrome --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 `
    --default-background-color=00000000 --allow-file-access-from-files "--user-data-dir=$tmp\prof" `
    "--window-size=$($j.size),$($j.size)" "--screenshot=$shot" ('file:///' + ($page -replace '\\', '/')) 2>$null | Out-Null
  if (-not (Test-Path $shot)) { throw "Chrome made no screenshot of $($j.svg)" }
  $img = [System.Drawing.Bitmap]::new($shot)
  $format = if ($j.alpha) { [System.Drawing.Imaging.PixelFormat]::Format32bppArgb } else { [System.Drawing.Imaging.PixelFormat]::Format24bppRgb }
  $out = $img.Clone([System.Drawing.Rectangle]::new(0, 0, $j.size, $j.size), $format)
  $img.Dispose()
  $out.Save((Join-Path $assets $j.png), [System.Drawing.Imaging.ImageFormat]::Png)
  $out.Dispose()
  "wrote app/assets/$($j.png)"
}
Remove-Item -Recurse -Force $tmp

Push-Location $appDir
try {
  npx capacitor-assets generate --ios --android --iconBackgroundColor '#0A0E17' --iconBackgroundColorDark '#0A0E17' `
    --splashBackgroundColor '#0A0E17' --splashBackgroundColorDark '#0A0E17'
  if ($LASTEXITCODE -ne 0) { throw 'capacitor-assets failed' }
} finally { Pop-Location }
