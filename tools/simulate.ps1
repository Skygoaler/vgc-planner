# Battle simulator for Pokemon Champions (Reg M-D): plays N games between two teams with the
# Pokemon Showdown simulator (tools/sim/showdown-sim.js) and the AI of tools/sim/ai.js.
# Runs the browser JavaScript in headless Microsoft Edge: Node.js is not needed to run it.
#
#   & .\tools\simulate.ps1 -A team1.txt -B team2.txt -N 200
#   & .\tools\simulate.ps1 -A team1.txt -MetaB 3 -N 500 -Samples 2
#   & .\tools\simulate.ps1 -MetaA 1 -MetaB 2 -Json -Out result.json
#
# -A / -B       : a file with the team in Showdown format (EVs = SP), or the text itself
# -MetaA / -MetaB: 1-based index of a team in data/meta.json; SP and nature: the ones of the set (published
#                  by the player), else data/sets.json (teams published with SP), else assumed and reported.
#                  The nature of the tournament list wins over the one of sets.json. Nothing is downloaded.
# -N            : games (1-5000). -Seed: first seed (game i uses Seed+i-1). -Samples: games with full log.
# -Ai          : smart (default: search AI, looks ahead, about 1.3 games/s) or fast (heuristic AI, about 12 games/s).
# -Names        : two names for the teams. -Json: print the raw JSON. -Out: save the JSON.
param(
  [string]$A,
  [string]$B,
  [int]$MetaA = 0,
  [int]$MetaB = 0,
  [int]$N = 200,
  [int]$Seed = 1,
  [int]$Samples = 1,
  [ValidateSet('smart', 'fast')][string]$Ai = 'smart',
  [string[]]$Names,
  [switch]$Json,
  [string]$Out,
  [string]$Edge
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$simDir = Join-Path $PSScriptRoot 'sim'
foreach ($f in 'showdown-sim.js', 'ai.js', 'runner.js') {
  if (-not (Test-Path (Join-Path $simDir $f))) { throw "Missing tools/sim/$f (showdown-sim.js is built by: node tools/sim/build-sim.mjs)" }
}

$notes = New-Object System.Collections.ArrayList

function Read-Team([string]$t) {
  if (-not $t) { return $null }
  if ((Test-Path -LiteralPath $t -PathType Leaf)) { return [IO.File]::ReadAllText((Resolve-Path -LiteralPath $t)) }
  return $t
}

function Build-MetaTeam([int]$index) {
  $meta = [IO.File]::ReadAllText((Join-Path $root 'data\meta.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json
  if ($index -lt 1 -or $index -gt $meta.teams.Count) { throw "Meta team $index does not exist (1..$($meta.teams.Count))" }
  $team = $meta.teams[$index - 1]
  $champ = [IO.File]::ReadAllText((Join-Path $root 'data\champions.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json
  $setsFile = Join-Path $root 'data\sets.json'
  $sj = $null
  if (Test-Path $setsFile) { $sj = [IO.File]::ReadAllText($setsFile, [Text.Encoding]::UTF8) | ConvertFrom-Json }
  $statName = @('HP', 'Atk', 'Def', 'SpA', 'SpD', 'Spe')
  $lines = New-Object System.Collections.ArrayList
  foreach ($s in $team.sets) {
    $sp = $champ.species.($s.id)
    $base = if ($sp -and $sp[8]) { $sp[8] } else { $s.id }
    $baseName = if ($champ.species.$base) { $champ.species.$base[0] } else { $sp[0] }
    $evs = $null; $nature = $null; $arr = $null
    if ($s.sp -and @($s.sp).Count -eq 6) { $arr = @($s.sp); $nature = $s.nat }
    elseif ($sj -and $sj.species.$base) {
      # the spread that fits the moves: the same species can be physical or special (same rule as spreadFor in index.html)
      $d = $sj.species.$base; $ph = 0; $sc = 0
      foreach ($m in $s.mv) { $x = $champ.moves.$m; if ($x) { if ($x[2] -eq 'Ph') { $ph++ } elseif ($x[2] -eq 'Sp') { $sc++ } } }
      $k = if ($ph -and -not $sc) { 'ph' } elseif ($sc -and -not $ph) { 'sc' } else { '' }
      if ($k) {
        $use = if ($k -eq 'ph') { 1 } else { 3 }
        if ($d.$k) { $d = $d.$k } elseif ($d.sp[4 - $use] -gt 8 -and $d.sp[$use] -le 8) { $d = $null }
      }
      if ($d) { $arr = @($d.sp); $nature = $d.nat }
    }
    if ($arr) { $evs = (@(0..5 | Where-Object { [int]$arr[$_] } | ForEach-Object { "$($arr[$_]) $($statName[$_])" })) -join ' / ' }
    if ($s.nat) { $nature = $s.nat }
    if (-not $evs) {
      # assumed: 32 in the better attacking stat, 32 Spe, 2 HP (the page computes a better one: calcSpread in index.html)
      $bs = $sp[2]
      if ($bs[1] -ge $bs[3]) { $evs = '2 HP / 32 Atk / 32 Spe'; if (-not $nature) { $nature = 'Jolly' } } else { $evs = '2 HP / 32 SpA / 32 Spe'; if (-not $nature) { $nature = 'Timid' } }
      [void]$notes.Add("$($sp[0]): SP ipotizzati ($evs, $nature), nessuna spread pubblicata")
    }
    if (-not $nature) { $nature = 'Serious' }
    [void]$lines.Add("$baseName @ $($s.item)")
    if ($s.ab) { [void]$lines.Add("Ability: $($s.ab)") }
    [void]$lines.Add('Level: 50')
    [void]$lines.Add("EVs: $evs")
    [void]$lines.Add("$nature Nature")
    foreach ($m in $s.mv) { $mn = if ($champ.moves.$m) { $champ.moves.$m[0] } else { $m }; [void]$lines.Add("- $mn") }
    [void]$lines.Add('')
  }
  return @{ text = ($lines -join "`n"); name = "$($team.who) ($($team.rec))" }
}

$teamA = Read-Team $A; $teamB = Read-Team $B
$nameA = 'A'; $nameB = 'B'
if ($MetaA -gt 0) { $m = Build-MetaTeam $MetaA; $teamA = $m.text; $nameA = $m.name }
if ($MetaB -gt 0) { $m = Build-MetaTeam $MetaB; $teamB = $m.text; $nameB = $m.name }
if (-not $teamA -or -not $teamB) { throw 'Give both teams: -A/-MetaA and -B/-MetaB.' }
if ($Names -and $Names.Count -ge 2) { $nameA = $Names[0]; $nameB = $Names[1] }
if ($A -and -not $Names -and (Test-Path -LiteralPath $A -PathType Leaf)) { $nameA = [IO.Path]::GetFileNameWithoutExtension($A) }
if ($B -and -not $Names -and (Test-Path -LiteralPath $B -PathType Leaf)) { $nameB = [IO.Path]::GetFileNameWithoutExtension($B) }
if ($nameA -eq $nameB) { $nameB = $nameB + ' (2)' }

$aiOpt = @{}
if ($Ai -eq 'fast') { $aiOpt = @{ mode = 'heuristic' } }
$req = @{ teamA = $teamA; teamB = $teamB; n = $N; seed = $Seed; samples = $Samples; names = @($nameA, $nameB); ai = $aiOpt } | ConvertTo-Json -Depth 4 -Compress

# ---- run in headless Edge (same approach as damage-calc.ps1) ----
if (-not $Edge) {
  foreach ($c in @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe")) {
    if (Test-Path $c) { $Edge = $c; break }
  }
}
if (-not $Edge -or -not (Test-Path $Edge)) { throw 'Microsoft Edge not found: pass its path with -Edge.' }
$cache = Join-Path $PSScriptRoot '.cache\sim'
New-Item -ItemType Directory -Force $cache | Out-Null
$profileDir = Join-Path $cache 'edge-profile'
function ConvertTo-FileUrl([string]$p) { 'file:///' + ($p -replace '\\', '/' -replace ' ', '%20') }
$tags = ('showdown-sim.js', 'ai.js', 'runner.js' | ForEach-Object { '<script src="' + (ConvertTo-FileUrl (Join-Path $simDir $_)) + '"></script>' }) -join "`n"
$reqSafe = $req -replace '</', '<\/'
$html = @"
<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><pre id="out"></pre>
<script>window.onerror=function(m,s,l){document.getElementById('out').textContent=JSON.stringify({error:'JS: '+m+' ('+String(s).split('/').pop()+':'+l+')'});};</script>
$tags
<script type="application/json" id="req">$reqSafe</script>
<script>
(function(){var o=document.getElementById('out');if(o.textContent)return;var r;
try{r=VGCSim.run(JSON.parse(document.getElementById('req').textContent));}catch(e){r={error:String(e&&e.message||e)};}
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
$mm = [regex]::Match($dom, '<pre id="out">(.*?)</pre>', 'Singleline')
if (-not $mm.Success -or -not $mm.Groups[1].Value) { throw ('No result from Edge. ' + $errTask.Result) }
$result = [Net.WebUtility]::HtmlDecode($mm.Groups[1].Value)
if ($Out) { [IO.File]::WriteAllText($Out, $result, (New-Object Text.UTF8Encoding $false)) }
if ($Json) { return $result }

$r = $result | ConvertFrom-Json
if ($r.error) { throw "Simulation error: $($r.error)" }
"$nameA contro $nameB - $($r.n) partite simulate ($($r.engine), $(if ($Ai -eq 'fast') { 'IA veloce' } else { 'IA che prevede' }), seed $Seed)"
"  $nameA vince $($r.wins[0]) partite ($($r.winRate)%), $nameB $($r.wins[1]), pareggi $($r.ties); turni medi $($r.avgTurns); $([math]::Round($r.ms / 1000, 1)) s"
if ($r.fallbacks -gt 0) { "  ! scelte dell'IA rifiutate e sostituite da quelle predefinite: $($r.fallbacks) ($(@($r.errors) -join '; '))" }
foreach ($note in $notes) { "  ! $note" }
for ($i = 0; $i -lt 2; $i++) {
  $nm = @($nameA, $nameB)[$i]
  $leads = $r.leads[$i].PSObject.Properties | Sort-Object Value -Descending | Select-Object -First 3 | ForEach-Object { "$($_.Name) $([math]::Round(100 * $_.Value / $r.n))%" }
  $brought = $r.brought[$i].PSObject.Properties | Sort-Object Value -Descending | ForEach-Object { "$($_.Name) $([math]::Round(100 * $_.Value / $r.n))%" }
  "  $nm - lead: $($leads -join ', ')"
  "  $nm - portati: $($brought -join ', ')"
}
foreach ($s in @($r.samples)) {
  if (-not $s) { continue }
  ''
  "---- Partita $($s.game): vince $($s.winner), $($s.turns) turni ----"
  $s.lines
}
