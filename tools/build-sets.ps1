# Builds data/sets.json from data/spreads.json: for each species the most played SP spread and nature.
# The page reads it to fill in the spreads when a top team is copied into "I miei team" (the team sets
# from Pikalytics have item, ability and moves, but no spread).
# Run tools/fetch-spreads.ps1 first for the species you need (e.g. every species of the top teams).
#
# Output schema (data/sets.json):
#   updated (ISO UTC), species: { id: { sp:[hp,atk,def,spa,spd,spe], nat, u (% of the spread) } }
#   Megas use the id of their base form (Pikalytics merges them).
param(
  [string]$spreads = (Join-Path (Split-Path $PSScriptRoot -Parent) 'data\spreads.json'),
  [string]$out = (Join-Path (Split-Path $PSScriptRoot -Parent) 'data\sets.json')
)
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
$S = [IO.File]::ReadAllText($spreads, $utf8) | ConvertFrom-Json
$keys = 'hp', 'atk', 'def', 'spa', 'spd', 'spe'
$res = [ordered]@{}
$skip = @()
foreach ($p in $S.species.PSObject.Properties) {
  $v = $p.Value
  if ($v.missing -or -not $v.spreads -or $v.spreads.Count -eq 0) { $skip += $p.Name; continue }
  $top = $v.spreads[0]
  $sp = @()
  foreach ($k in $keys) { $n = $top.sp.$k; if ($n) { $sp += [int]$n } else { $sp += 0 } }
  $nat = if ($v.natures -and $v.natures.Count) { [string]$v.natures[0].n } else { 'Hardy' }
  $res[$p.Name] = [ordered]@{ sp = $sp; nat = $nat; u = [double]$top.u }
}
$o = [ordered]@{ updated = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'); species = $res }
$json = $o | ConvertTo-Json -Depth 5 -Compress
[IO.File]::WriteAllText($out, $json, $utf8)
"sets.json: $($res.Count) species, $([math]::Round($json.Length / 1024, 1)) KB"
if ($skip.Count) { "Senza spread: " + ($skip -join ', ') }
