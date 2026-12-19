# Updates data/meta.json from the tournament sources (tools/fetch-tournaments.ps1): top teams with their sets,
# usage % and win rate of every species, counted on all the team lists read.
# Pikalytics is not read any more: it blocks scripts (decision of the user, 19/12/2026).
# Output schema (read by index.html):
#   updated   ISO time of this run (UTC)
#   format, totalTeams (team lists counted)
#   usage:  [{id, n, u (% of the team lists), w (win rate % or null)}]   a Mega counts as its base form
#   cores:  {}   (the page computes the cores from the top teams)
#   teams:  [{who, rec, ev, rank, date, link, arch:[...], src, sets:[{id, item, ab, nat, mv:[moveIds], sp?}]}]
#   plus mu, sources, ms, np, off: see fetch-tournaments.ps1
# Prints a summary, warnings and what changed since the previous meta.json.
param(
  [string]$out = (Join-Path (Split-Path $PSScriptRoot -Parent) 'data\meta.json'),
  [string]$champ = (Join-Path (Split-Path $PSScriptRoot -Parent) 'data\champions.json'),
  [string]$format = 'gen9championsvgc2026regmd'
)
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false

# previous file: for the changes, and as the base the tournament teams are written into
$prev = $null
if (Test-Path $out) { try { $prev = [IO.File]::ReadAllText($out, $utf8) | ConvertFrom-Json } catch {} }
if (-not $prev) {
  New-Item -ItemType Directory -Force (Split-Path $out -Parent) | Out-Null
  $base = [ordered]@{ updated = ''; format = $format; totalTeams = 0; usage = @(); cores = [ordered]@{}; teams = @() }
  [IO.File]::WriteAllText($out, ($base | ConvertTo-Json -Depth 4 -Compress), $utf8)
}

& (Join-Path $PSScriptRoot 'fetch-tournaments.ps1') -meta $out -out (Join-Path (Split-Path $out -Parent) 'tournaments.json') -champ $champ

$meta = [IO.File]::ReadAllText($out, $utf8) | ConvertFrom-Json
$usage = @($meta.usage)
if ($usage.Count -lt 10) { throw "Usage list looks wrong ($($usage.Count) entries): check the tournament sources." }
"Meta $format aggiornato: $($meta.updated)"
"Team list contate: $($meta.totalTeams) | top team: $(@($meta.teams).Count) | specie: $($usage.Count)"
"Top 5 per uso: " + (($usage | Select-Object -First 5 | ForEach-Object { "$($_.n) $($_.u)%" }) -join ', ')
if ($prev -and $prev.usage) {
  $old = @{}; foreach ($u in $prev.usage) { $old[$u.id] = $u.u }
  $chg = @(); $i = 0
  foreach ($u in ($usage | Select-Object -First 20)) {
    $i++
    if (-not $old.ContainsKey($u.id)) { $chg += "$($u.n) nuovo in top 20 ($i.)" }
    elseif ([math]::Abs($old[$u.id] - $u.u) -ge 2) { $chg += "$($u.n) $($old[$u.id])% -> $($u.u)%" }
  }
  "Rispetto all'aggiornamento del $($prev.updated):"
  if ($chg.Count) { $chg | ForEach-Object { "  $_" } } else { "  nessun cambiamento di rilievo nella top 20" }
  $oldTeams = @{}; foreach ($t in $prev.teams) { $oldTeams["$($t.who)|$($t.ev)"] = 1 }
  $new = @($meta.teams | Where-Object { -not $oldTeams.ContainsKey("$($_.who)|$($_.ev)") })
  "  team nuovi tra i top team: $($new.Count)"
}
