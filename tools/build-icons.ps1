# Builds the app icons (browser tab, PWA manifest, iPhone home screen) from one source image.
# Source: tools/icon-source.png (square, ideally 512px or more; transparent background is fine).
#   icons/icon-192.png, icons/icon-512.png   transparent, whole image
#   icons/icon-maskable-512.png              white full-bleed background, image in the central 80% (Android safe zone)
#   icons/apple-touch-icon.png (180px)       white background (iOS would fill transparency with black)
# After changing the icons, bump VERSION in sw.js so installed copies pick them up.
param(
  [string]$src = (Join-Path $PSScriptRoot 'icon-source.png'),
  [string]$out = (Join-Path (Split-Path $PSScriptRoot -Parent) 'icons')
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
New-Item -ItemType Directory -Force $out | Out-Null
$img = [System.Drawing.Image]::FromFile((Resolve-Path $src))

function New-Icon([int]$size, [string]$file, [double]$scale, [bool]$white) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = 'HighQualityBicubic'; $g.SmoothingMode = 'AntiAlias'
  $g.PixelOffsetMode = 'HighQuality'; $g.CompositingQuality = 'HighQuality'
  if ($white) { $g.Clear([System.Drawing.Color]::White) } else { $g.Clear([System.Drawing.Color]::Transparent) }
  # fit the source (any aspect ratio) inside scale*size, centred
  $box = $size * $scale
  $k = [Math]::Min($box / $img.Width, $box / $img.Height)
  $w = $img.Width * $k; $h = $img.Height * $k
  $attr = New-Object System.Drawing.Imaging.ImageAttributes
  $attr.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)
  $dest = New-Object System.Drawing.Rectangle ([int](($size - $w) / 2)), ([int](($size - $h) / 2)), ([int]$w), ([int]$h)
  $g.DrawImage($img, $dest, 0, 0, $img.Width, $img.Height, [System.Drawing.GraphicsUnit]::Pixel, $attr)
  $g.Dispose()
  $bmp.Save((Join-Path $out $file), [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  "{0,-24} {1}px" -f $file, $size
}
New-Icon 192 'icon-192.png' 1.0 $false
New-Icon 512 'icon-512.png' 1.0 $false
New-Icon 512 'icon-maskable-512.png' 0.8 $true
New-Icon 180 'apple-touch-icon.png' 0.9 $true
$img.Dispose()
