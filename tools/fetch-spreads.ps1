# NOT USED ANY MORE: since 19/12/2026 Pikalytics blocks scripts (403) and the user removed it from every update.
# No other script or workflow calls this one; do not run it unless Pikalytics gives permission. data/spreads.json
# is old data that only the damage-calc tools may read; data/sets.json now comes from tools/build-sets.ps1.
#
# Reads the most played sets of some species from Pikalytics and stores them in data/spreads.json.
# Source: https://www.pikalytics.com/pokedex/<format>/<Name> (one HTML page per species)
#   spreads, natures       Pokemon Champions Ranked Battle Data (in-game), % of players
#   items, abilities, moves  two shares: tournaments (t) and in-game ranked (g)
# Pikalytics merges Megas into the base species: a Mega gets the data of its base form.
#
#   & .\tools\fetch-spreads.ps1 heatran, gardevoirmega      # fetch if missing or older than -MaxAgeHours
#   & .\tools\fetch-spreads.ps1 -All                        # every species in data/meta.json usage and top teams
#   & .\tools\fetch-spreads.ps1 heatran -Force -Json        # always refetch; print JSON instead of the summary
#
# Output schema (data/spreads.json):
#   format, species: { id: { page, source, fetched (ISO UTC), spreads:[{sp:{hp,atk,def,spa,spd,spe}, u}],
#                            natures:[{n,u}], items:[{n,t,g}], abilities:[{n,t,g}], moves:[{n,t,g}] } }
#   u, t, g are percentages; t or g is null when Pikalytics shows no share. A species Pikalytics has
#   no page for gets {page, source, fetched, missing:true}.
param(
  [Parameter(Position = 0)][string[]]$Species,
  [switch]$All,
  [switch]$Force,
  [switch]$Json,
  [int]$MaxAgeHours = 24,
  [int]$Top = 3,
  [string]$out = (Join-Path (Split-Path $PSScriptRoot -Parent) 'data\spreads.json'),
  [string]$champ = (Join-Path (Split-Path $PSScriptRoot -Parent) 'data\champions.json'),
  [string]$meta = (Join-Path (Split-Path $PSScriptRoot -Parent) 'data\meta.json'),
  [string]$format = 'gen9championsvgc2026regmd'
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$ua = 'Mozilla/5.0 (VGC Team Planner)'
$utf8 = New-Object System.Text.UTF8Encoding $false

function ToId($s) { return ($s.ToLower() -replace '[^a-z0-9]', '') }
function Get-Page($url) {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri $url -UserAgent $ua -TimeoutSec 60
    return $utf8.GetString($r.RawContentStream.ToArray())
  } catch {
    if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 404) { return $null }
    # too many requests (HTTP 429, Cloudflare error 1015): the caller waits and retries
    if (($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 429) -or "$($_.ErrorDetails.Message) $($_.Exception.Message)" -match '1015') { return '__RATE__' }
    throw
  }
}
function Get-Section($html, $start, $stop) {
  $i = $html.IndexOf($start)
  if ($i -lt 0) { return '' }
  $j = $html.IndexOf($stop, $i + $start.Length)
  if ($j -lt 0) { $j = [Math]::Min($html.Length, $i + 60000) }
  return $html.Substring($i, $j - $i)
}
function Get-Pct($s) { if ($s -match '([0-9.]+)%') { return [double]$Matches[1] } else { return $null } }

function Read-Spreads($html) {
  $sec = Get-Section $html 'id="dex_spreads_wrapper"' '</h2>'
  $list = @()
  foreach ($row in ($sec -split 'pokedex-sp-row') | Select-Object -Skip 1) {
    $sp = [ordered]@{}
    foreach ($m in [regex]::Matches($row, 'pokedex-sp-(hp|atk|def|spa|spd|spe)"><b>(\d+)</b>')) { $sp[$m.Groups[1].Value] = [int]$m.Groups[2].Value }
    $u = Get-Pct ([regex]::Match($row, 'pokedex-inline-right">([^<]*)<').Groups[1].Value)
    if ($sp.Count) { $list += [ordered]@{ sp = $sp; u = $u } }
  }
  return , $list
}
function Read-Natures($html) {
  $sec = Get-Section $html 'id="dex_natures_wrapper"' '</h2>'
  $list = @()
  foreach ($m in [regex]::Matches($sec, 'pokedex-inline-text-offset">([A-Za-z]+)</div>\s*<div class="pokedex-inline-right">([^<]*)<')) {
    $list += [ordered]@{ n = $m.Groups[1].Value; u = (Get-Pct $m.Groups[2].Value) }
  }
  return , $list
}
function Read-Shares($html, $wrapper) {
  $sec = Get-Section $html ('id="' + $wrapper + '"') '</h2>'
  $list = @()
  foreach ($row in ($sec -split 'pokedex-move-entry-new') | Select-Object -Skip 1) {
    $n = [regex]::Match($row, 'pokedex-ref-link">([^<]+)</a>')
    if (-not $n.Success) { continue }
    $sh = [regex]::Matches($row, '<span class="pokedex-source-share[^"]*"[^>]*>([^<]*)<')
    $t = $null; $g = $null
    if ($sh.Count -ge 1) { $t = Get-Pct $sh[0].Groups[1].Value }
    if ($sh.Count -ge 2) { $g = Get-Pct $sh[1].Groups[1].Value }
    $list += [ordered]@{ n = [Net.WebUtility]::HtmlDecode($n.Groups[1].Value); t = $t; g = $g }
  }
  return , $list
}

$C = [IO.File]::ReadAllText($champ, $utf8) | ConvertFrom-Json
if ($All) {
  $M = [IO.File]::ReadAllText($meta, $utf8) | ConvertFrom-Json
  $Species = @($M.usage | ForEach-Object { $_.id })
  # and every species of the top teams (the page simulates them with these spreads, via data/sets.json)
  $Species = @($Species + @($M.teams | ForEach-Object { $_.sets } | ForEach-Object { $_.id }) | Select-Object -Unique)
}
if (-not $Species) { throw 'Name at least one species (Showdown id or name), or use -All.' }

$data = [ordered]@{ format = $format; species = [ordered]@{} }
if (Test-Path $out) {
  $old = [IO.File]::ReadAllText($out, $utf8) | ConvertFrom-Json
  if ($old.format -eq $format) { foreach ($p in $old.species.PSObject.Properties) { $data.species[$p.Name] = $p.Value } }
}

$now = [DateTime]::UtcNow
$asked = @()
$fetched = 0
foreach ($s in $Species) {
  $id = ToId $s
  $sp = $C.species.$id
  if (-not $sp) { Write-Warning "Not a legal species in champions.json: $s"; continue }
  $asked += $id
  # Megas (and Floette-Mega) use the page of their base form
  $src = $(if ($sp[8] -and $id -match 'mega') { $sp[8] } else { $id })
  $page = $C.species.$src[0]
  $cached = $data.species[$src]
  if (-not $Force -and $cached -and $cached.fetched -and ($now - [DateTime]::Parse($cached.fetched).ToUniversalTime()).TotalHours -lt $MaxAgeHours) { continue }
  if ($fetched) { Start-Sleep -Milliseconds 1200 }
  $url = "https://www.pikalytics.com/pokedex/$format/" + [Uri]::EscapeDataString($page)
  $html = Get-Page $url
  if ($html -eq '__RATE__') { Write-Warning "Pikalytics is limiting the requests: waiting 60 s."; Start-Sleep -Seconds 60; $html = Get-Page $url }
  if ($html -eq '__RATE__') { Write-Warning "Pikalytics is still limiting the requests: stopped after $fetched pages; the species not read keep their old data. Run the script again later."; break }
  $fetched++
  $entry = [ordered]@{ page = $page; source = $src; fetched = $now.ToString('s') + 'Z' }
  if (-not $html -or $html.IndexOf('id="dex_spreads_wrapper"') -lt 0) {
    $entry.missing = $true
    Write-Warning "Pikalytics has no set data for $page."
  } else {
    $entry.spreads = Read-Spreads $html
    $entry.natures = Read-Natures $html
    $entry.items = Read-Shares $html 'items_wrapper'
    $entry.abilities = Read-Shares $html 'abilities_wrapper'
    $entry.moves = Read-Shares $html 'moves_wrapper'
    if (-not $entry.spreads.Count) { Write-Warning "No spreads parsed for ${page}: the Pikalytics page may have changed." }
  }
  $data.species[$src] = $entry
}
if ($fetched) { [IO.File]::WriteAllText($out, ($data | ConvertTo-Json -Depth 8 -Compress), $utf8) }

# Output: the entries for the species asked for (Megas point to their base form)
$result = [ordered]@{}
foreach ($id in $asked) {
  $src = $(if ($C.species.$id[8] -and $id -match 'mega') { $C.species.$id[8] } else { $id })
  $result[$id] = $data.species[$src]
}
if ($Json) { return ($result | ConvertTo-Json -Depth 8 -Compress) }

function Format-Spread($sp) { (($sp.PSObject.Properties | ForEach-Object { "$($_.Value) $($_.Name)" }) -join ' / ') }
foreach ($id in $result.Keys) {
  $e = $result[$id] | ConvertTo-Json -Depth 8 | ConvertFrom-Json
  $note = $(if ($e.source -ne $id) { " (dati di $($e.page): Pikalytics unisce le Mega alla forma base)" } else { '' })
  "== $id$note, letto $($e.fetched)"
  if ($e.missing) { '  nessun dato su Pikalytics'; continue }
  $i = 0
  foreach ($x in @($e.spreads | Select-Object -First $Top)) { $i++; "  spread $i : $(Format-Spread $x.sp)  ($($x.u)%)" }
  "  natura   : " + ((@($e.natures | Select-Object -First $Top) | ForEach-Object { "$($_.n) $($_.u)%" }) -join ', ')
  "  strumento: " + ((@($e.items | Select-Object -First $Top) | ForEach-Object { "$($_.n) $($_.t)/$($_.g)%" }) -join ', ') + '  (tornei/classificate)'
  "  abilita  : " + ((@($e.abilities | Select-Object -First 2) | ForEach-Object { "$($_.n) $($_.t)/$($_.g)%" }) -join ', ')
  "  mosse    : " + ((@($e.moves | Select-Object -First 6) | ForEach-Object { $_.n }) -join ', ')
}
