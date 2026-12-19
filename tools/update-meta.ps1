# Reads the current Reg M-D meta from Pikalytics and writes data/meta.json.
# Sources:
#   https://www.pikalytics.com/pokedex/<format>          usage % and win rate (HTML list)
#   https://www.pikalytics.com/api/topteams/<format>     top teams with full sets, cores, total teams (JSON)
#   https://www.pikalytics.com/topteams                  dates of the top teams (HTML)
# Output schema (read by index.html):
#   updated   ISO time of this run (UTC)
#   format, totalTeams
#   usage:  [{id, n, u (usage %), w (win rate % or null)}]
#   cores:  {"2":[{m:[ids], c:count, u:%}], "3":[...], "4":[...]}
#   teams:  [{who, rec, ev, rank, date, link, arch:[...], sets:[{id, item, ab, mv:[moveIds]}]}]
# At the end fetch-tournaments.ps1 adds the best teams of Victory Road and the World Cup (src vr|wc, with nat)
# and writes data/tournaments.json next to the meta; -NoTournaments skips it.
# Prints a summary, warnings and what changed since the previous meta.json.
param(
  [string]$out = (Join-Path (Split-Path $PSScriptRoot -Parent) 'data\meta.json'),
  [string]$champ = (Join-Path (Split-Path $PSScriptRoot -Parent) 'data\champions.json'),
  [string]$format = 'gen9championsvgc2026regmd',
  [int]$maxTeams = 200,
  [switch]$NoTournaments
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$ua = 'Mozilla/5.0 (VGC Team Planner)'
$utf8 = New-Object System.Text.UTF8Encoding $false

function Get-Text($url) {
  $r = Invoke-WebRequest -UseBasicParsing -Uri $url -UserAgent $ua -TimeoutSec 60
  # decode as UTF-8 whatever the response headers say
  return $utf8.GetString($r.RawContentStream.ToArray())
}
function ToId($s) { return ($s.ToLower() -replace '[^a-z0-9]', '') }

$C = [IO.File]::ReadAllText($champ, $utf8) | ConvertFrom-Json
$warn = New-Object System.Collections.Generic.List[string]
$seenWarn = @{}
function Add-Warn($w) { if (-not $seenWarn.ContainsKey($w)) { $seenWarn[$w] = 1; $warn.Add($w) } }
# Pikalytics names whose Showdown id differs from the one in champions.json
$ALIAS = @{ 'floetteeternalmega' = 'floettemega' }
function SpeciesId($name) {
  $id = ToId $name
  if ($ALIAS.ContainsKey($id)) { $id = $ALIAS[$id] }
  if (-not $C.species.$id) { Add-Warn "species not in champions.json: $name" }
  return $id
}
# The top teams API names some female forms like the male one (e.g. "Indeedee" for Indeedee-F).
# If the set has a move the named form cannot learn but the -F form learns all its moves, use the -F form.
function Learns($id, $mid) {
  $s = $C.species.$id
  if (-not $s) { return $false }
  return @($C.learn.($s[5])) -contains $mid
}
function FixGender($id, $mv) {
  $f = "${id}f"
  if (-not $C.species.$f -or $C.species.$f[0] -notmatch '-F$' -or $mv.Count -eq 0) { return $id }
  $bad = @($mv | Where-Object { -not (Learns $id $_) })
  if ($bad.Count -eq 0) { return $id }
  $okF = @($mv | Where-Object { -not (Learns $f $_) })
  if ($okF.Count -eq 0) { return $f }
  return $id
}

# --- usage and win rate ---
$html = Get-Text "https://www.pikalytics.com/pokedex/$format"
$usage = @()
# one <a class="... pokedex_entry" data-name="X" style="--share: NN.NN"> per species; Megas are merged into the base species
foreach ($chunk in ($html -split 'pokedex_entry" data-name="') | Select-Object -Skip 1) {
  $m = [regex]::Match($chunk, '^([^"]+)" style="--share: ([0-9.]+)"')
  if (-not $m.Success) { continue }
  $w = [regex]::Match($chunk, 'pokedex-list-winrate">([0-9.]+)%')
  $name = [Net.WebUtility]::HtmlDecode($m.Groups[1].Value)
  $usage += [ordered]@{ id = (SpeciesId $name); n = $name; u = [double]$m.Groups[2].Value; w = $(if ($w.Success) { [double]$w.Groups[1].Value } else { $null }) }
}
if ($usage.Count -lt 10) { throw "Usage list looks wrong ($($usage.Count) entries): the Pikalytics page may have changed." }

# --- top teams, cores ---
$api = (Get-Text "https://www.pikalytics.com/api/topteams/$format") | ConvertFrom-Json
if (-not $api.teams -or $api.teams.Count -lt 10) { throw "Top teams API returned no teams." }

# dates are only in the HTML page: map "author|tournament" -> ISO date
$dates = @{}
try {
  $th = Get-Text 'https://www.pikalytics.com/topteams'
  foreach ($chunk in ($th -split 'class="teams-entry"') | Select-Object -Skip 1) {
    $m = [regex]::Match($chunk, '^\s*data-author-id="([^"]*)" data-tournament-id="([^"]*)"')
    $d = [regex]::Match($chunk, '<span title="(\d{4}-\d\d-\d\dT[^"]+)"')
    if ($m.Success -and $d.Success) { $dates["$($m.Groups[1].Value)|$($m.Groups[2].Value)"] = $d.Groups[1].Value.Substring(0, 10) }
  }
} catch { Add-Warn "team dates not read: $($_.Exception.Message)" }

$teams = @()
foreach ($t in ($api.teams | Select-Object -First $maxTeams)) {
  $sets = @()
  foreach ($p in $t.pokemon) {
    $mv = @()
    foreach ($x in @($p.moves)) {
      $name = if ($x -is [string]) { $x } else { $x.name }
      if (-not $name) { continue }
      $mid = ToId $name
      if (-not $C.moves.$mid) { Add-Warn "move not in champions.json: $name" }
      $mv += $mid
    }
    $sets += [ordered]@{ id = (FixGender (SpeciesId $p.name) $mv); item = [string]$p.item; ab = [string]$p.ability; mv = $mv }
  }
  $key = "$($t.authorId)|$($t.tournamentId)"
  $teams += [ordered]@{
    who  = [string]$t.author
    rec  = [string]$t.record
    ev   = [string]$t.tournamentLabel
    rank = $t.tournamentRanking
    date = $(if ($dates.ContainsKey($key)) { $dates[$key] } else { '' })
    link = $(if ([string]$t.link -match '^https://') { [string]$t.link } else { '' })
    arch = @($t.archetypes | Where-Object { $_ })
    sets = $sets
  }
}

$cores = [ordered]@{}
foreach ($size in '2', '3', '4') {
  $list = @()
  # note: PowerShell names are case-insensitive, so never call a loop variable $c here ($C holds champions.json)
  foreach ($core in ($api.cores.$size | Select-Object -First 12)) {
    $list += [ordered]@{ m = @($core.pokemon | ForEach-Object { SpeciesId $_.name }); c = [int]$core.count; u = [double]$core.usage }
  }
  $cores[$size] = $list
}

$meta = [ordered]@{
  updated    = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
  format     = $format
  totalTeams = [int]$api.totalTeams
  usage      = $usage
  cores      = $cores
  teams      = $teams
}

# --- what changed since the previous file ---
$prev = $null
if (Test-Path $out) { try { $prev = [IO.File]::ReadAllText($out, $utf8) | ConvertFrom-Json } catch {} }

$json = $meta | ConvertTo-Json -Depth 8 -Compress
New-Item -ItemType Directory -Force (Split-Path $out -Parent) | Out-Null
[IO.File]::WriteAllText($out, $json, $utf8)

"Meta $format aggiornato: $($meta.updated)"
"Team nel database Pikalytics: $($meta.totalTeams) | top team salvati: $($teams.Count) | voci di uso: $($usage.Count) | $([math]::Round($json.Length / 1024)) KB"
"Top 5 per uso: " + (($usage | Select-Object -First 5 | ForEach-Object { "$($_.n) $($_.u)%" }) -join ', ')
if ($prev) {
  $old = @{}; $i = 0; foreach ($u in $prev.usage) { $i++; $old[$u.id] = @{ r = $i; u = $u.u } }
  $chg = @(); $i = 0
  foreach ($u in ($usage | Select-Object -First 20)) {
    $i++
    if (-not $old.ContainsKey($u.id)) { $chg += "$($u.n) nuovo in top 20 ($i.)" }
    elseif ([math]::Abs($old[$u.id].u - $u.u) -ge 2) { $chg += "$($u.n) $($old[$u.id].u)% -> $($u.u)%" }
  }
  "Rispetto all'aggiornamento del $($prev.updated):"
  if ($chg.Count) { $chg | ForEach-Object { "  $_" } } else { "  nessun cambiamento di rilievo nella top 20" }
  $oldTeams = @{}; foreach ($t in $prev.teams) { $oldTeams["$($t.who)|$($t.ev)"] = 1 }
  $new = @($teams | Where-Object { -not $oldTeams.ContainsKey("$($_.who)|$($_.ev)") })
  "  team nuovi tra i top team: $($new.Count)"
}
if ($warn.Count) { "AVVISI:"; $warn | ForEach-Object { "  $_" } }

# --- teams of the tournament sites (Victory Road, World Cup of VGC) ---
if (-not $NoTournaments) {
  try { & (Join-Path $PSScriptRoot 'fetch-tournaments.ps1') -meta $out -out (Join-Path (Split-Path $out -Parent) 'tournaments.json') -champ $champ }
  catch { "AVVISO: team dei tornei non aggiunti: $($_.Exception.Message)" }
}
