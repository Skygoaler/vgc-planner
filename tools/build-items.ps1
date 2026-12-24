# Downloads item icons (PokeAPI) for every legal item, packs them into items.png
# and rewrites the ICONS list in index.html so the page finds each icon.
# The sheet layout (16 columns of 32px cells, shown at 28px) is hard-coded in itemIcon() in index.html.
param(
  [string]$json = (Join-Path (Split-Path $PSScriptRoot -Parent) 'data\champions.json'),
  [string]$iconDir = (Join-Path (Split-Path $PSScriptRoot -Parent) 'items'),
  [string]$out = (Join-Path (Split-Path $PSScriptRoot -Parent) 'items.png'),
  [string]$html = (Join-Path (Split-Path $PSScriptRoot -Parent) 'index.html')
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Drawing
$cell = 32; $cols = 16
New-Item -ItemType Directory -Force $iconDir | Out-Null
$j = Get-Content $json -Raw -Encoding UTF8 | ConvertFrom-Json

# same slug rule as itemIcon() in index.html
$apos = "[" + [char]0x2019 + "']"
function Get-Slug($name) { return ($name.ToLower() -replace $apos, '' -replace '[^a-z0-9]+', '-').Trim('-') }

$want = @{}; $missing = @()
foreach ($it in $j.items) {
  $k = Get-Slug $it; $want[$k] = 1
  $dst = Join-Path $iconDir "$k.png"; if (Test-Path $dst) { continue }
  try { Invoke-WebRequest -UseBasicParsing -Uri "https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/items/$k.png" -OutFile $dst -TimeoutSec 20 } catch { $missing += $it }
}

$files = @(Get-ChildItem (Join-Path $iconDir '*.png') | Where-Object { $want.ContainsKey($_.BaseName) } | Sort-Object Name)
$rows = [math]::Ceiling($files.Count / $cols)
$bmp = New-Object System.Drawing.Bitmap ($cols * $cell), ($rows * $cell), ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($bmp); $g.Clear([System.Drawing.Color]::Transparent)
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$names = @()
for ($i = 0; $i -lt $files.Count; $i++) {
  $im = [System.Drawing.Image]::FromFile($files[$i].FullName)
  $sc = [math]::Min(1.0, [math]::Min($cell / $im.Width, $cell / $im.Height)) # 1.0: with an integer 1 PowerShell rounds the scale to 0
  $w = [int]($im.Width * $sc); $h = [int]($im.Height * $sc)
  $x = ($i % $cols) * $cell + [int](($cell - $w) / 2); $y = [math]::Floor($i / $cols) * $cell + [int](($cell - $h) / 2)
  # small pixel-art icons stay sharp; large ones are scaled down smoothly
  if ($sc -eq 1) { $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::NearestNeighbor } else { $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic }
  $g.DrawImage($im, $x, $y, $w, $h); $im.Dispose()
  $names += $files[$i].BaseName
}
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $bmp.Dispose()

$utf8 = New-Object System.Text.UTF8Encoding $false
$page = [IO.File]::ReadAllText($html, $utf8)
$re = [regex]"var ICONS='[^']*'"
if (-not $re.IsMatch($page)) { throw "var ICONS='...' not found in $html" }
$page = $re.Replace($page, "var ICONS='" + ($names -join '|') + "'", 1)
[IO.File]::WriteAllText($html, $page, $utf8)

"icons=$($files.Count) rows=$rows bytes=$((Get-Item $out).Length)"
if ($missing.Count) { "no icon on PokeAPI: $($missing -join ', ')" }
