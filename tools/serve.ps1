# Development only: serves the project on http://127.0.0.1:8765/ for local testing (file:// pages cannot fetch
# data/champions.json). The published app is the static site on GitHub Pages: it needs no server on the user's PC.
# The service worker is skipped on 127.0.0.1 unless the URL has ?sw (e.g. http://127.0.0.1:8765/?sw).
# Stop it with Ctrl+C or by closing the window.
param([string]$root = (Split-Path $PSScriptRoot -Parent), [int]$port = 8765)
$root = [IO.Path]::GetFullPath($root)
$l = New-Object System.Net.HttpListener
$l.Prefixes.Add("http://127.0.0.1:$port/")
$l.Start()
"Serving $root at http://127.0.0.1:$port/"
$types = @{ '.html' = 'text/html; charset=utf-8'; '.json' = 'application/json'; '.png' = 'image/png'; '.js' = 'text/javascript'; '.css' = 'text/css'; '.webmanifest' = 'application/manifest+json' }
while ($l.IsListening) {
  $c = $l.GetContext()
  $p = [Uri]::UnescapeDataString($c.Request.Url.AbsolutePath.TrimStart('/'))
  if (-not $p) { $p = 'index.html' }
  $f = [IO.Path]::GetFullPath((Join-Path $root $p))
  $c.Response.Headers.Add('Cache-Control', 'no-store')
  if ($f.StartsWith($root) -and (Test-Path $f -PathType Leaf)) {
    $b = [IO.File]::ReadAllBytes($f); $e = [IO.Path]::GetExtension($f)
    $c.Response.ContentType = $(if ($types[$e]) { $types[$e] } else { 'application/octet-stream' })
    $c.Response.OutputStream.Write($b, 0, $b.Length)
  } else { $c.Response.StatusCode = 404 }
  $c.Response.Close()
}
