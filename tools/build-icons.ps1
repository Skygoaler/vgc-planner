# Draws the app icons used by the PWA manifest (icons/icon-192.png, icon-512.png, icon-maskable-512.png).
# Simple generated artwork: rounded square in the page accent colour with the text "VGC".
param([string]$out = (Join-Path (Split-Path $PSScriptRoot -Parent) 'icons'))
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
New-Item -ItemType Directory -Force $out | Out-Null

function New-Icon([int]$size, [string]$file, [bool]$maskable) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'; $g.TextRenderingHint = 'AntiAliasGridFit'
  $g.Clear([System.Drawing.Color]::Transparent)
  $accent = [System.Drawing.Color]::FromArgb(37, 125, 224)   # --accent
  $dark = [System.Drawing.Color]::FromArgb(21, 26, 36)       # --ink
  $brush = New-Object System.Drawing.SolidBrush $accent
  if ($maskable) {
    # maskable: full bleed background, content inside the central 80% safe zone
    $g.FillRectangle($brush, 0, 0, $size, $size)
  } else {
    $r = [int]($size * 0.22); $p = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $r * 2; $m = [int]($size * 0.02); $w = $size - 2 * $m
    $p.AddArc($m, $m, $d, $d, 180, 90); $p.AddArc($m + $w - $d, $m, $d, $d, 270, 90)
    $p.AddArc($m + $w - $d, $m + $w - $d, $d, $d, 0, 90); $p.AddArc($m, $m + $w - $d, $d, $d, 90, 90)
    $p.CloseFigure(); $g.FillPath($brush, $p)
  }
  # bottom band
  $band = New-Object System.Drawing.SolidBrush $dark
  $inset = if ($maskable) { [int]($size * 0.18) } else { [int]($size * 0.14) }
  $g.FillRectangle($band, $inset, [int]($size * 0.65), $size - 2 * $inset, [int]($size * 0.045))
  $fs = if ($maskable) { $size * 0.24 } else { $size * 0.30 }
  $font = New-Object System.Drawing.Font 'Arial', ([single]$fs), ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
  $sf = New-Object System.Drawing.StringFormat; $sf.Alignment = 'Center'; $sf.LineAlignment = 'Center'
  $rect = New-Object System.Drawing.RectangleF 0, ([single]($size * 0.18)), $size, ([single]($size * 0.44))
  $g.DrawString('VGC', $font, [System.Drawing.Brushes]::White, $rect, $sf)
  $g.Dispose()
  $bmp.Save((Join-Path $out $file), [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  "{0,-24} {1}px" -f $file, $size
}
New-Icon 192 'icon-192.png' $false
New-Icon 512 'icon-512.png' $false
New-Icon 512 'icon-maskable-512.png' $true
New-Icon 180 'apple-touch-icon.png' $true
