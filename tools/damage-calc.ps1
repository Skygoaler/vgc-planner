# Damage calculator for Pokemon Champions (Reg M-D), built on the NCP engine in tools/damage/.
# Runs the JavaScript engine in headless Microsoft Edge (no Node or Python needed).
#
#   & .\tools\damage-calc.ps1 -Json '{"attacker":{...},"defender":{...},"moves":["Earthquake"]}'
#   & .\tools\damage-calc.ps1 -File request.json -Summary
#   Get-Content request.json -Raw | & .\tools\damage-calc.ps1
#
# Output: JSON (one result, or an array for an array / {requests:[...]} input).
# -Summary prints one readable line per move instead. Request schema: tools/damage/README.md
param(
  [string]$Json,
  [string]$File,
  [switch]$Summary,
  [string]$Out,
  [string]$Edge
)
$ErrorActionPreference = 'Stop'
if (-not $Json -and $File) { $Json = [IO.File]::ReadAllText((Resolve-Path $File)) }
if (-not $Json -and $input) { $Json = ($input | Out-String) }
if (-not $Json) { throw 'Give the request with -Json, -File or the pipeline.' }

$root = Split-Path $PSScriptRoot -Parent
$engine = Join-Path $PSScriptRoot 'damage'
if (-not $Edge) {
  foreach ($c in @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe")) {
    if (Test-Path $c) { $Edge = $c; break }
  }
}
if (-not $Edge -or -not (Test-Path $Edge)) { throw 'Microsoft Edge not found: pass its path with -Edge.' }

$cache = Join-Path $PSScriptRoot '.cache\damage'
New-Item -ItemType Directory -Force $cache | Out-Null
$profileDir = Join-Path $cache 'edge-profile'

function ConvertTo-FileUrl([string]$p) { 'file:///' + ($p -replace '\\', '/' -replace ' ', '%20') }

$scripts = @('shim.js', 'ncp/type_data.js', 'ncp/nature_data.js', 'ncp/stat_data.js', 'ncp/pokedex.js', 'ncp/move_data.js',
  'ncp/ability_data.js', 'ncp/item_data.js', 'ncp/damage_MASTER.js', 'ncp/damage_SV.js', 'ncp/ko_chance.js', 'adapter.js')
$tags = ($scripts | ForEach-Object { '<script src="' + (ConvertTo-FileUrl (Join-Path $engine $_)) + '"></script>' }) -join "`n"
# Keep the request inert inside the page: no "</script" can close the tag early.
$req = $Json.Trim() -replace '</', '<\/'
$html = @"
<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><pre id="out"></pre>
<script>window.onerror=function(m,s,l){document.getElementById('out').textContent=JSON.stringify({error:'JS: '+m+' ('+String(s).split('/').pop()+':'+l+')'});};</script>
$tags
<script type="application/json" id="req">$req</script>
<script>
(function(){var o=document.getElementById('out');if(o.textContent)return;var r;
try{r=vgcDamage.run(JSON.parse(document.getElementById('req').textContent));}catch(e){r={error:String(e&&e.message||e)};}
o.textContent=JSON.stringify(r).replace(/[^\x00-\x7e]/g,function(c){return '\\u'+('000'+c.charCodeAt(0).toString(16)).slice(-4);});})();
</script>
</body></html>
"@

$page = Join-Path $cache ('run-' + [guid]::NewGuid().ToString('N') + '.html')
[IO.File]::WriteAllText($page, $html, (New-Object Text.UTF8Encoding $false))
try {
  $edgeArgs = @('--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    "--user-data-dir=$profileDir", '--allow-file-access-from-files', '--dump-dom', (ConvertTo-FileUrl $page))
  $psi = New-Object Diagnostics.ProcessStartInfo $Edge
  $psi.Arguments = ($edgeArgs | ForEach-Object { if ($_ -match ' ') { '"' + $_ + '"' } else { $_ } }) -join ' '
  $psi.UseShellExecute = $false; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
  $proc = [Diagnostics.Process]::Start($psi)
  $errTask = $proc.StandardError.ReadToEndAsync()
  $dom = $proc.StandardOutput.ReadToEnd()
  $proc.WaitForExit()
} finally {
  Remove-Item $page -ErrorAction SilentlyContinue
}
$m = [regex]::Match($dom, '<pre id="out">(.*?)</pre>', 'Singleline')
if (-not $m.Success -or -not $m.Groups[1].Value) { throw ('No result from Edge. ' + $errTask.Result) }
$result = [Net.WebUtility]::HtmlDecode($m.Groups[1].Value)

if ($Out) { [IO.File]::WriteAllText($Out, $result, (New-Object Text.UTF8Encoding $false)) }
if (-not $Summary) { return $result }

$data = $result | ConvertFrom-Json
foreach ($r in @($data)) {
  if ($r.error) { "ERRORE: $($r.error)"; continue }
  foreach ($w in @($r.warnings)) { if ($w) { "! $w" } }
  foreach ($x in @($r.results)) { $x.text }
  foreach ($x in @($r.reverse)) { if ($x) { $x.text } }
  ''
}
