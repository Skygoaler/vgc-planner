# Downloads a Showdown sprite for every species in data/champions.json and writes pkm/{id}.png (128px, centred).
# Downloads are cached in tools/.cache/spr; delete a cached file to fetch it again.
param(
  [string]$json = (Join-Path (Split-Path $PSScriptRoot -Parent) 'data\champions.json'),
  [string]$cache = (Join-Path $PSScriptRoot '.cache\spr'),
  [string]$out = (Join-Path (Split-Path $PSScriptRoot -Parent) 'pkm'),
  [int]$cell = 128
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Drawing
New-Item -ItemType Directory -Force $cache, $out | Out-Null
$j = Get-Content $json -Raw -Encoding UTF8 | ConvertFrom-Json
$ids = @($j.species.PSObject.Properties | ForEach-Object { $_.Name })
$log = @()

function Get-Sprite($sid, $dest) {
  foreach ($b in 'home-centered', 'dex', 'gen5') {
    try { Invoke-WebRequest -UseBasicParsing -Uri "https://play.pokemonshowdown.com/sprites/$b/$sid.png" -OutFile $dest -TimeoutSec 20; return $b } catch {}
  }
  return $null
}

foreach ($id in $ids) {
  $sid = $j.species.$id[7]; $dest = Join-Path $cache "$id.png"
  if (Test-Path $dest) { continue }
  $src = Get-Sprite $sid $dest
  # New Megas without their own art fall back to the base form
  if (-not $src -and $sid -match '^(.+?)-mega') { $src = Get-Sprite $matches[1] $dest; if ($src) { $log += "${id}: base sprite" } }
  if (-not $src -and $sid -match '^(.+?)-') { $src = Get-Sprite $matches[1] $dest; if ($src) { $log += "${id}: base sprite" } }
  if (-not $src) { $log += "${id}: MISSING" }
}

# Showdown serves a Poke Ball placeholder for Floette-Eternal: reuse the Mega art
$fm = Join-Path $cache 'floettemega.png'
if ((Test-Path $fm) -and ($ids -contains 'floetteeternal')) { Copy-Item $fm (Join-Path $cache 'floetteeternal.png') -Force }

$n = 0
foreach ($id in $ids) {
  $src = Join-Path $cache "$id.png"; if (-not (Test-Path $src)) { continue }
  $im = [System.Drawing.Image]::FromFile($src)
  # Scale down to fit the cell, never up. Use doubles: [math]::Min(1, 0.67) picks the Int32 overload in PS 5.1 and returns 1,
  # which drew 192px art at full size and cropped its edges.
  $sc = [math]::Min([double]1, [math]::Min([double]$cell / $im.Width, [double]$cell / $im.Height))
  $w = [int][math]::Round($im.Width * $sc); $h = [int][math]::Round($im.Height * $sc)
  $b = New-Object System.Drawing.Bitmap $cell, $cell, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($b); $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $dst = New-Object System.Drawing.Rectangle ([int][math]::Floor(($cell - $w) / 2)), ([int][math]::Floor(($cell - $h) / 2)), $w, $h
  $srcR = New-Object System.Drawing.Rectangle 0, 0, $im.Width, $im.Height
  $g.DrawImage($im, $dst, $srcR, [System.Drawing.GraphicsUnit]::Pixel); $im.Dispose()
  $b.Save((Join-Path $out "$id.png"), [System.Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $b.Dispose(); $n++
}

$extra = @(Get-ChildItem (Join-Path $out '*.png') | Where-Object { $ids -notcontains $_.BaseName } | ForEach-Object { $_.Name })
"species=$($ids.Count) written=$n"
$log
if ($extra.Count) { "no longer legal (not deleted): $($extra -join ', ')" }
