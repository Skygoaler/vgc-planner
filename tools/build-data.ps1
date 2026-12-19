# Builds data/champions.json from the files downloaded by fetch-data.ps1.
# Output schema (compact arrays, read by index.html):
#   species: { id: [name, types, [hp,atk,def,spa,spd,spe], abilities, requiredItem, learnKey, weightkg, spriteId, baseId] }
#   moves:   { id: [name, type, category (Ph|Sp|St), basePower, priority, spread 0|1] }
#   learn:   { learnKey: [moveIds] }
#   items:   [names]
param(
  [string]$d = (Join-Path $PSScriptRoot '.cache\psdata'),
  [string]$out = (Join-Path (Split-Path $PSScriptRoot -Parent) 'data\champions.json')
)
$ErrorActionPreference = 'Stop'

function Get-TsBlocks($path) {
  # returns ordered hashtable: id -> hashtable of simple props (depth-2 lines)
  $res = [ordered]@{}; $cur = $null
  foreach ($line in [IO.File]::ReadLines($path)) {
    if ($line -match '^\t(\w+): \{') { $cur = @{}; $res[$matches[1]] = $cur; continue }
    if ($null -ne $cur -and $line -match '^\t\t(\w+): (.+?),?$') { $cur[$matches[1]] = $matches[2].Trim().Trim('"') }
  }
  return $res
}

# legal species: no isNonstandard and tier other than Illegal
$fd = Get-TsBlocks "$d\ch-formats-data.ts"
$legal = @($fd.Keys | Where-Object { -not $fd[$_].ContainsKey('isNonstandard') -and $fd[$_]['tier'] -ne 'Illegal' })

# learnsets
$learn = @{}; $cur = $null
foreach ($line in [IO.File]::ReadLines("$d\ch-learnsets.ts")) {
  if ($line -match '^\t(\w+): \{') { $cur = New-Object System.Collections.Generic.List[string]; $learn[$matches[1]] = $cur; continue }
  if ($null -ne $cur -and $line -match '^\t\t\t(\w+): \[') { $cur.Add($matches[1]) }
}

# abilities unobtainable in Champions
$chAb = Get-TsBlocks "$d\ch-abilities.ts"
$badAb = @{}; foreach ($k in $chAb.Keys) { if ($chAb[$k]['isNonstandard'] -and $chAb[$k]['isNonstandard'] -ne 'null') { $badAb[$k] = 1 } }

function ToId($s) { return ($s.ToLower() -replace '[^a-z0-9]', '') }

$dex = Get-Content "$d\pokedex.json" -Raw -Encoding UTF8 | ConvertFrom-Json
$species = [ordered]@{}; $usedLearn = @{}; $missing = @()
foreach ($id in $legal) {
  $p = $dex.$id; if (-not $p) { $missing += $id; continue }
  $lk = $id
  if (-not $learn.ContainsKey($lk)) {
    # Megas and other formes use the base form's learnset; Floette-Mega comes from Floette-Eternal
    $cands = @(); if ($id -eq 'floettemega') { $cands += 'floetteeternal' }
    if ($p.changesFrom) { $cands += ToId $p.changesFrom }
    if ($p.baseSpecies) { $cands += ToId $p.baseSpecies }
    $lk = $null; foreach ($c in $cands) { if ($learn.ContainsKey($c)) { $lk = $c; break } }
  }
  if (-not $lk) { $missing += "$id(nolearn)"; continue }
  $usedLearn[$lk] = 1
  $abs = @(); foreach ($pr in $p.abilities.PSObject.Properties) { if (-not $badAb.ContainsKey((ToId $pr.Value))) { $abs += $pr.Value } }
  $bs = $p.baseStats
  $sid = if ($p.baseSpecies) { (ToId $p.baseSpecies) + '-' + (ToId $p.forme) } else { ToId $p.name }
  $baseId = ''
  if ($p.name -match '-Mega') { $baseId = if ($id -eq 'floettemega') { 'floetteeternal' } elseif ($p.changesFrom) { ToId $p.changesFrom } else { ToId $p.baseSpecies } }
  $species[$id] = @($p.name, @($p.types), @($bs.hp, $bs.atk, $bs.def, $bs.spa, $bs.spd, $bs.spe), $abs, $(if ($p.requiredItem) { $p.requiredItem } else { '' }), $lk, [double]$p.weightkg, $sid, $baseId)
}

# moves: global data, overridden by the Champions mod where it changes them
$mj = Get-Content "$d\moves.json" -Raw -Encoding UTF8 | ConvertFrom-Json
$chMv = Get-TsBlocks "$d\ch-moves.ts"
$allMoves = @{}; foreach ($k in $usedLearn.Keys) { foreach ($m in $learn[$k]) { $allMoves[$m] = 1 } }
$moves = [ordered]@{}
foreach ($m in ($allMoves.Keys | Sort-Object)) {
  $x = $mj.$m; if (-not $x) { continue }
  $bp = [int]$x.basePower; $ty = $x.type; $cat = $x.category
  if ($chMv.Contains($m)) { $o = $chMv[$m]; if ($o['basePower']) { $bp = [int]$o['basePower'] }; if ($o['type']) { $ty = $o['type'] }; if ($o['category']) { $cat = $o['category'] } }
  $spread = 0; if ($x.target -eq 'allAdjacentFoes' -or $x.target -eq 'allAdjacent') { $spread = 1 }
  $moves[$m] = @($x.name, $ty, $cat.Substring(0, 2), $bp, [int]$x.priority, $spread)
}
$learnOut = [ordered]@{}; foreach ($k in ($usedLearn.Keys | Sort-Object)) { $learnOut[$k] = @($learn[$k] | Where-Object { $moves.Contains($_) }) }

# items: legal unless marked isNonstandard (the Champions mod overrides the global flag)
$it = Get-TsBlocks "$d\items.ts"; $chIt = Get-TsBlocks "$d\ch-items.ts"
$items = @()
foreach ($k in $it.Keys) {
  $ns = $it[$k]['isNonstandard']
  if ($chIt.Contains($k) -and $chIt[$k].ContainsKey('isNonstandard')) { $ns = $chIt[$k]['isNonstandard'] }
  if (-not $ns -or $ns -eq 'null') { if ($it[$k]['name']) { $items += $it[$k]['name'] } }
}

$o = [ordered]@{ species = $species; moves = $moves; learn = $learnOut; items = @($items | Sort-Object) }
$json = $o | ConvertTo-Json -Compress -Depth 6
New-Item -ItemType Directory -Force (Split-Path $out -Parent) | Out-Null
[IO.File]::WriteAllText($out, $json, (New-Object System.Text.UTF8Encoding $false))
"legal=$($legal.Count) species=$($species.Count) moves=$($moves.Count) learnsets=$($learnOut.Count) items=$($items.Count) bytes=$($json.Length)"
if ($missing.Count) { "missing: $($missing -join ', ')" }
