# Builds data/sets.json from the teams published with their real SP (data/tournaments.json, written by
# tools/fetch-tournaments.ps1): for each species the most played spread and, with it, the most played nature.
# The page uses it for the top teams without SP (simulations and "Copia nei miei team"). A species with no
# published spread is computed by the page once, the first time it is needed, and kept in the browser.
# Pikalytics is not read any more: it blocks scripts (decision of the user, 19/12/2026).
#
# Output schema (data/sets.json):
#   updated (ISO UTC), species: { id: { sp:[hp,atk,def,spa,spd,spe], nat, u (% of the published sets), n (sets) } }
#   Megas use the id of their base form.
#   ph / sc (optional): { sp, nat, n } the most played spread among the sets with only physical / only special attacks,
#   when it is not the main one: Garchomp is played physical, Mega Garchomp special (both under garchomp). Who reads the
#   file looks at the moves of the set first.
param(
  [string]$tournaments = (Join-Path (Split-Path $PSScriptRoot -Parent) 'data\tournaments.json'),
  [string]$champ = (Join-Path (Split-Path $PSScriptRoot -Parent) 'data\champions.json'),
  [string]$out = (Join-Path (Split-Path $PSScriptRoot -Parent) 'data\sets.json')
)
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
$T = [IO.File]::ReadAllText($tournaments, $utf8) | ConvertFrom-Json
$C = [IO.File]::ReadAllText($champ, $utf8) | ConvertFrom-Json
function BaseId($id) { $s = $C.species.$id; if ($s -and $s[8]) { return $s[8] } else { return $id } }

function StyleOf($mv) {
  $ph = 0; $sc = 0
  foreach ($m in @($mv)) { $x = $C.moves.$m; if ($x) { if ($x[2] -eq 'Ph') { $ph++ } elseif ($x[2] -eq 'Sp') { $sc++ } } }
  if ($ph -and -not $sc) { 'ph' } elseif ($sc -and -not $ph) { 'sc' } else { '' }
}
# the most played spread of a table and its most played nature
function TopSpread($tab) {
  $top = $tab.GetEnumerator() | Sort-Object @{ e = { $_.Value.n }; Descending = $true }, @{ e = { $_.Key } } | Select-Object -First 1
  $nat = $top.Value.nat.GetEnumerator() | Sort-Object @{ e = { $_.Value }; Descending = $true }, @{ e = { $_.Key } } | Select-Object -First 1
  @{ key = $top.Key; n = $top.Value.n; sp = @($top.Key -split ',' | ForEach-Object { [int]$_ }); nat = $(if ($nat) { [string]$nat.Key } else { 'Hardy' }) }
}
# species (or species|ph, species|sc) -> spread "a,b,c,d,e,f" -> {n, nat: {name: n}}
$by = @{}
$seen = @{}
foreach ($t in @($T.teams)) {
  foreach ($s in @($t.sets)) {
    if (-not $s.sp -or @($s.sp).Count -ne 6) { continue }
    $sp = @($s.sp | ForEach-Object { [int]$_ })
    $sum = ($sp | Measure-Object -Sum).Sum
    if ($sum -gt 66 -or @($sp | Where-Object { $_ -gt 32 -or $_ -lt 0 }).Count) { continue }
    $id = BaseId $s.id
    # the same player can publish the same team more than once: count it once
    $k = "$($t.who)|$id|$($sp -join ',')"
    if ($seen.ContainsKey($k)) { continue }
    $seen[$k] = 1
    $key = $sp -join ','; $nat = [string]$s.nat; $style = StyleOf $s.mv
    foreach ($g in @($id) + $(if ($style) { "$id|$style" } else { @() })) {
      if (-not $by.ContainsKey($g)) { $by[$g] = @{} }
      if (-not $by[$g].ContainsKey($key)) { $by[$g][$key] = @{ n = 0; nat = @{} } }
      $e = $by[$g][$key]; $e.n++
      if ($nat) { $e.nat[$nat] = 1 + [int]$e.nat[$nat] }
    }
  }
}

$res = [ordered]@{}
foreach ($id in ($by.Keys | Where-Object { $_ -notlike '*|*' } | Sort-Object)) {
  $all = ($by[$id].Values | ForEach-Object { $_.n } | Measure-Object -Sum).Sum
  $top = TopSpread $by[$id]
  $res[$id] = [ordered]@{ sp = $top.sp; nat = $top.nat; u = [math]::Round(100 * $top.n / $all, 1); n = [int]$all }
  foreach ($style in 'ph', 'sc') {
    if (-not $by.ContainsKey("$id|$style")) { continue }
    $x = TopSpread $by["$id|$style"]
    if ($x.key -ne $top.key) { $res[$id][$style] = [ordered]@{ sp = $x.sp; nat = $x.nat; n = [int]$x.n } }
  }
}
$o = [ordered]@{ updated = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'); species = $res }
$json = $o | ConvertTo-Json -Depth 5 -Compress
[IO.File]::WriteAllText($out, $json, $utf8)
"sets.json: $($res.Count) specie con una spread pubblicata, $([math]::Round($json.Length / 1024, 1)) KB (le altre le calcola la pagina)"
