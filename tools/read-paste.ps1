# Reads a team "paste" (https://pokepast.es/<id>) or a Showdown team text file,
# checks it against the Champions Reg M-D data and prints:
#   - title, author, format (from the paste)
#   - every set: legality (species, item, ability, moves), SP check, level-50 stats, meta usage
#   - team checks: one Mega, no repeated items
#   - the team rewritten in Showdown teambuilder format (Megas as base species + stone,
#     base ability; the EVs line holds SP, as Showdown's Champions format expects)
# Usage:
#   & .\tools\read-paste.ps1 -url https://pokepast.es/77e39939f3cf1303
#   & .\tools\read-paste.ps1 -file team.txt -out normalized.txt
# The "EVs:" line of a Champions paste already holds SP (66 total, max 32). If any value is
# above 32 it is treated as classic EVs: 4 EVs for the first point, 8 for each further point.
param(
  [string]$url = '',
  [string]$file = '',
  [string]$out = '',
  [string]$champ = (Join-Path (Split-Path $PSScriptRoot -Parent) 'data\champions.json'),
  [string]$meta = (Join-Path (Split-Path $PSScriptRoot -Parent) 'data\meta.json'),
  [string]$format = 'gen9championsvgc2026regmd'
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$utf8 = New-Object System.Text.UTF8Encoding $false
function ToId($s) { return ($s.ToLower() -replace '[^a-z0-9]', '') }

# ---------- input ----------
$title = ''; $author = ''; $notes = ''; $text = ''
if ($url) {
  if ($url -notmatch '^https?://(www\.)?pokepast\.es/([0-9a-fA-F]+)') { throw "Not a pokepast.es link: $url" }
  $jurl = 'https://pokepast.es/' + $Matches[2] + '/json'
  $r = Invoke-WebRequest -UseBasicParsing -Uri $jurl -UserAgent 'Mozilla/5.0 (VGC Team Planner)' -TimeoutSec 30
  $j = $utf8.GetString($r.RawContentStream.ToArray()) | ConvertFrom-Json
  $title = [string]$j.title; $author = [string]$j.author; $notes = [string]$j.notes; $text = [string]$j.paste
} elseif ($file) {
  $text = [IO.File]::ReadAllText((Resolve-Path $file), $utf8)
} else { throw 'Give -url <pokepast link> or -file <team text>' }

$C = [IO.File]::ReadAllText($champ, $utf8) | ConvertFrom-Json
$M = $null; if (Test-Path $meta) { $M = [IO.File]::ReadAllText($meta, $utf8) | ConvertFrom-Json }
$itemSet = @{}; foreach ($i in $C.items) { $itemSet[(ToId $i)] = $i }
# "baseId|stoneId" -> Mega id (e.g. "raichu|raichuniteY" -> raichumegay)
$STONE = @{}
foreach ($p in $C.species.PSObject.Properties) { $v = $p.Value; if ($v[4] -and $v[8] -and $p.Name -match 'mega') { $STONE[[string]$v[8] + '|' + (ToId ([string]$v[4]))] = $p.Name } }

$STL = @('HP', 'Atk', 'Def', 'SpA', 'SpD', 'Spe')
# nature -> [plus index, minus index] (1..5 = Atk..Spe); neutral natures are absent
$NAT = @{
  lonely = @(1, 2); brave = @(1, 5); adamant = @(1, 3); naughty = @(1, 4)
  bold = @(2, 1); relaxed = @(2, 5); impish = @(2, 3); lax = @(2, 4)
  timid = @(5, 1); hasty = @(5, 2); jolly = @(5, 3); naive = @(5, 4)
  modest = @(3, 1); mild = @(3, 2); quiet = @(3, 5); rash = @(3, 4)
  calm = @(4, 1); gentle = @(4, 2); sassy = @(4, 5); careful = @(4, 3)
}
$NEUTRAL = @('hardy', 'docile', 'serious', 'bashful', 'quirky')

function Get-Usage($id, $s) {
  if (-not $M) { return $null }
  $cands = @($id)
  if ($s -and $s[8]) { $cands += [string]$s[8] }
  if ($s) { $cands += (ToId (([string]$s[0]) -split '-')[0]) }
  foreach ($cand in $cands) { $u = $M.usage | Where-Object { $_.id -eq $cand } | Select-Object -First 1; if ($u) { return $u } }
  return $null
}

# ---------- parse ----------
$blocks = ($text -replace "`r", '') -split "\n\s*\n" | Where-Object { $_.Trim() }
$sets = @(); $errs = New-Object System.Collections.Generic.List[string]
foreach ($b in $blocks) {
  $lines = @($b -split "\n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
  $head = $lines[0]; $item = ''
  if ($head -match '^(.*?)\s+@\s+(.+)$') { $head = $Matches[1]; $item = $Matches[2].Trim() }
  $gender = ''
  if ($head -match '^(.*?)\s*\((M|F)\)$') { $head = $Matches[1]; $gender = $Matches[2] }
  $nick = ''; $name = $head.Trim()
  if ($head -match '^(.*?)\s*\(([^()]+)\)$') { $nick = $Matches[1].Trim(); $name = $Matches[2].Trim() }
  $set = [ordered]@{ name = $name; nick = $nick; gender = $gender; item = $item; ab = ''; nat = ''; raw = @(0, 0, 0, 0, 0, 0); mv = @(); level = 50 }
  foreach ($l in $lines[1..($lines.Count - 1)]) {
    if ($lines.Count -lt 2) { break }
    if ($l -match '^Ability:\s*(.+)$') { $set.ab = $Matches[1].Trim() }
    elseif ($l -match '^Level:\s*(\d+)') { $set.level = [int]$Matches[1] }
    elseif ($l -match '^EVs:\s*(.+)$') {
      foreach ($p in ($Matches[1] -split '/')) {
        if ($p.Trim() -match '^(\d+)\s+(\w+)$') { $k = [array]::IndexOf(($STL | ForEach-Object { $_.ToLower() }), $Matches[2].ToLower()); if ($k -ge 0) { $set.raw[$k] = [int]$Matches[1] } }
      }
    }
    elseif ($l -match '^(\w+)\s+Nature$') { $set.nat = $Matches[1] }
    elseif ($l -match '^[-~]\s*(.+)$') { $set.mv += ($Matches[1] -replace '\s*\[.*\]$', '').Trim() }
  }
  $sets += $set
}

# ---------- check and report ----------
$report = New-Object System.Collections.Generic.List[string]
if ($url) { $report.Add("Paste: $url"); $report.Add("Titolo: $title"); $report.Add("Autore: $author"); $report.Add("Note: $($notes -replace "`r?`n", ' | ')") }
if ($notes -and $notes -notmatch [regex]::Escape($format)) { $errs.Add("Il formato nelle note non e' $format") }
$megas = 0; $items = @{}; $norm = New-Object System.Collections.Generic.List[string]
foreach ($set in $sets) {
  $id = ToId $set.name; $s = $C.species.$id
  $report.Add('')
  if (-not $s) { $errs.Add("$($set.name): specie non legale o sconosciuta"); $report.Add("$($set.name): SPECIE NON LEGALE"); continue }
  # base species holding its stone (teambuilder style) -> the Mega form, for stats and the Mega count
  $sk = $id + '|' + (ToId $set.item)
  if ($STONE.ContainsKey($sk)) { $id = $STONE[$sk]; $s = $C.species.$id }
  $isMega = [bool]$s[8] -and [bool]$s[4] -and ($id -match 'mega')
  $base = if ($isMega) { $C.species.([string]$s[8]) } else { $s }
  if ($isMega) { $megas++ }
  # item
  $itemName = $set.item
  if ($set.item) {
    $iid = ToId $set.item
    if (-not $itemSet.ContainsKey($iid)) { $errs.Add("$($set.name): strumento non legale '$($set.item)'") } else { $itemName = $itemSet[$iid] }
    if ($items.ContainsKey($iid)) { $errs.Add("Strumento ripetuto: $($set.item)") }; $items[$iid] = 1
  }
  if ($s[4] -and (ToId $set.item) -ne (ToId ([string]$s[4]))) { $errs.Add("$($set.name): richiede $($s[4])") }
  # ability: editor/teambuilder uses the base form's ability
  $baseAbs = @($base[3]); $battleAbs = @($s[3])
  $abOk = $baseAbs | Where-Object { (ToId $_) -eq (ToId $set.ab) } | Select-Object -First 1
  $abNote = ''
  if (-not $abOk) {
    if ($battleAbs | Where-Object { (ToId $_) -eq (ToId $set.ab) }) { $abNote = " (abilita' della Mega; nel teambuilder: $($baseAbs[0]))" }
    else { $errs.Add("$($set.name): abilita' non legale '$($set.ab)'") }
    $abOk = $baseAbs[0]
  }
  # moves
  $learn = @($C.learn.([string]$s[5])); $mvNames = @()
  foreach ($mvIn in $set.mv) {
    $mid = ToId $mvIn; $md = $C.moves.$mid
    if (-not $md) { $errs.Add("$($set.name): mossa sconosciuta '$mvIn'"); $mvNames += $mvIn; continue }
    if ($learn -notcontains $mid) { $errs.Add("$($set.name): non impara $($md[0])") }
    $mvNames += [string]$md[0]
  }
  # SP
  $raw = $set.raw; $classic = ($raw | Where-Object { $_ -gt 32 }).Count -gt 0
  $sp = @(); foreach ($v in $raw) { if ($classic) { $sp += $(if ($v -ge 4) { [Math]::Min(32, [Math]::Floor(($v - 4) / 8) + 1) } else { 0 }) } else { $sp += $v } }
  $tot = ($sp | Measure-Object -Sum).Sum
  if ($tot -gt 66) { $errs.Add("$($set.name): $tot SP (massimo 66)") }
  if ($set.level -ne 50) { $errs.Add("$($set.name): livello $($set.level), il formato usa il 50") }
  # stats (battle form)
  $nk = $set.nat.ToLower()
  if ($set.nat -and -not $NAT.ContainsKey($nk) -and $NEUTRAL -notcontains $nk) { $errs.Add("$($set.name): natura sconosciuta '$($set.nat)'") }
  $bs = @($s[2]); $st = @()
  for ($i = 0; $i -lt 6; $i++) {
    if ($i -eq 0) { $st += $bs[0] + $sp[0] + 75; continue }
    $v = $bs[$i] + $sp[$i] + 20; $f = 1.0
    if ($NAT.ContainsKey($nk)) { if ($NAT[$nk][0] -eq $i) { $f = 1.1 } elseif ($NAT[$nk][1] -eq $i) { $f = 0.9 } }
    $st += [Math]::Floor($v * $f)
  }
  $u = Get-Usage $id $s
  $useTxt = if ($u) { "uso $($u.u)% ($($u.id)), win rate $($u.w)%" } else { 'non presente nei dati di uso' }
  $report.Add("$($s[0]) [$(@($s[1]) -join '/')] @ $itemName | $($set.ab)$abNote | $($set.nat)")
  $report.Add("  SP: $(($sp | ForEach-Object { $_ }) -join '/') (totale $tot$(if ($classic) { ', convertiti da EV classici' }))")
  $report.Add("  Stat L50: " + ((0..5 | ForEach-Object { "$($STL[$_]) $($st[$_])" }) -join ', '))
  $report.Add("  Mosse: $($mvNames -join ', ')")
  $report.Add("  Meta: $useTxt")
  # normalized Showdown text
  $nm = if ($isMega) { [string]$base[0] } else { [string]$s[0] }
  $h = if ($set.nick) { "$($set.nick) ($nm)" } else { $nm }
  if ($set.gender) { $h += " ($($set.gender))" }
  if ($itemName) { $h += " @ $itemName" }
  $norm.Add($h); $norm.Add("Ability: $abOk"); $norm.Add('Level: 50')
  $ev = @(); for ($i = 0; $i -lt 6; $i++) { if ($sp[$i]) { $ev += "$($sp[$i]) $($STL[$i])" } }
  if ($ev.Count) { $norm.Add('EVs: ' + ($ev -join ' / ')) }
  if ($set.nat) { $norm.Add("$((Get-Culture).TextInfo.ToTitleCase($nk)) Nature") }
  foreach ($mvOut in $mvNames) { $norm.Add("- $mvOut") }
  $norm.Add('')
}
if ($sets.Count -ne 6) { $errs.Add("Il team ha $($sets.Count) Pokemon invece di 6") }
if ($megas -gt 1) { $errs.Add("Piu' di una Mega ($megas)") }

$report.Add('')
if ($errs.Count) { $report.Add('PROBLEMI:'); foreach ($e in $errs) { $report.Add("  - $e") } } else { $report.Add('Legalita'': tutto ok (specie, strumenti, abilita'', mosse, SP, una sola Mega).') }
$report.Add(''); $report.Add('--- Formato Showdown ---')
$showdown = ($norm -join "`n").TrimEnd()
$report.Add($showdown)
$report -join "`n"
if ($out) { [IO.File]::WriteAllText($out, $showdown + "`n", $utf8); "Scritto: $out" }
