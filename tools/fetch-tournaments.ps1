# Reads the open team lists and the head-to-head results of two tournament sources and adds the best
# teams to the top teams of data/meta.json.
# Sources (open team lists: species, item, ability, nature, moves; no SP):
#   Victory Road circuit  https://circuit.victoryroad.pro/                 tournaments of the current regulation
#     /tournament/<slug>/metagame   <script id="metagame-json">  teams with sets and record per phase
#     /tournament/<slug>            <script id="partidas-json">  rounds: opponent and result of every player
#   World Cup of VGC      https://worldcupvgc.com/matches                  all matches, then one page per match
#     /matches/<slug>               sets: players, games won, link to the paste
#   VR Pastes API         https://vrpaste-backend.vercel.app/api/paste/<id>?lang=english   (JSON of a paste)
#   pokestats.top API     https://pokestats.top/api/...                    (JSON: {code, data, msg})
#     /championships/formats             tournaments per regulation; official ones have the id "<rk9 id>-0" (Masters)
#     /championships/<id>/standings      every player of an official tournament: placing, record, open team list
#     /ots/teams                         recent teams: Limitless top cuts (source limitless) and published teams
#                                        with their SP (source open_teams); ladder teams (source replay) are skipped
#   pokedata.ovh          https://www.pokedata.ovh/standings2/             official tournaments (data from RK9)
#     POST id=<rk9 id>, division=Masters   standings page: player id (data-pid) and placing of every player
#     getrun.php?id=<rk9 id>&division=Masters&player=<pid>   rounds of one player: opponent, won (r3) or lost (r0)
# Output:
#   data/tournaments.json  {updated, reg, events:[{id, src, name, date, n}], teams:[...], games:[...]}
#     teams: [{who, rec, ev, rank, date, link, arch, src, e (event id), w, l, sets:[{id, item, ab, nat, mv, sp?}]}]
#       src: vr = Victory Road, wc = World Cup, po = official tournament, lt = Limitless, ot = published team (sp)
#     games: [{e, r (round), a, b (indexes in teams), s ("2-1": games of a - games of b; official: "1-0" = a won)}]
#   data/meta.json         the selected teams are added to "teams" (with their src); the teams of an earlier run
#                          are replaced. A published team that is already a top team gives its SP to that team.
#                          update-meta.ps1 calls this script at the end.
# Downloads are cached in tools/.cache/tournaments: pastes never change; finished matches and tournaments
# are not read again.
param(
  [string]$out = (Join-Path (Split-Path $PSScriptRoot -Parent) 'data\tournaments.json'),
  [string]$meta = (Join-Path (Split-Path $PSScriptRoot -Parent) 'data\meta.json'),
  [string]$champ = (Join-Path (Split-Path $PSScriptRoot -Parent) 'data\champions.json'),
  [string]$cache = (Join-Path $PSScriptRoot '.cache\tournaments'),
  [string]$reg = 'M-D',
  # selection for data/meta.json: VR = top cut, or at least this share of swiss games won (7-4 in 11 rounds);
  # World Cup = at least this many sets won, and more won than lost
  [double]$vrMinShare = 0.6,
  [int]$wcMinWins = 1,
  # official tournaments: day 2, at least this share of games won and at most this placing (pokedata rounds
  # are read only for them);
  # Limitless: up to this placing
  [double]$poMinShare = 0.6,
  [int]$poMaxPlace = 64,
  [int]$ltMaxPlace = 8,
  # sources to read; the others keep the teams of the previous run
  [string[]]$Sources = @('vr', 'wc', 'po', 'lt', 'ot'),
  [switch]$MergeOnly,   # do not download: add data/tournaments.json to data/meta.json
  [switch]$NoMerge      # download and write data/tournaments.json only
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$ua = 'Mozilla/5.0 (VGC Team Planner)'
$utf8 = New-Object System.Text.UTF8Encoding $false
$DASH = [string][char]0x2013

function Get-Text($url) {
  $r = Invoke-WebRequest -UseBasicParsing -Uri $url -UserAgent $ua -TimeoutSec 60
  return $utf8.GetString($r.RawContentStream.ToArray())
}
function Post-Text($url, $body) {
  $r = Invoke-WebRequest -UseBasicParsing -Uri $url -Method Post -Body $body -UserAgent $ua -TimeoutSec 120
  return $utf8.GetString($r.RawContentStream.ToArray())
}
# text of a download, from the cache when it is there; $keep = save it (the data will not change any more)
function Get-Cached($file, $keep, [scriptblock]$get) {
  if (Test-Path $file) { return [IO.File]::ReadAllText($file, $utf8) }
  $txt = & $get
  if ($keep) { [IO.File]::WriteAllText($file, $txt, $utf8) }
  return $txt
}
function Read-PsApi($txt) {
  $j = $txt | ConvertFrom-Json
  if ($j.code -ne 0) { throw "pokestats: $($j.msg)" }
  return $j.data
}
function Read-Json($path) { return [IO.File]::ReadAllText($path, $utf8) | ConvertFrom-Json }
function Write-Json($path, $obj) {
  New-Item -ItemType Directory -Force (Split-Path $path -Parent) | Out-Null
  [IO.File]::WriteAllText($path, ($obj | ConvertTo-Json -Depth 10 -Compress), $utf8)
}
function ToId($s) { return ([string]$s).ToLower() -replace '[^a-z0-9]', '' }
function Html($s) { return [Net.WebUtility]::HtmlDecode([string]$s) }
function Rec($w, $l) { return "$w-$l" }

$warn = New-Object System.Collections.Generic.List[string]
$seenWarn = @{}
function Add-Warn($w) { if (-not $seenWarn.ContainsKey($w)) { $seenWarn[$w] = 1; $warn.Add($w) } }

$C = Read-Json $champ
$ITEMS = @{}; foreach ($i in $C.items) { $ITEMS[(ToId $i)] = $i }
# Mega Stone -> mega species ids (e.g. Raichunite Y -> raichumegay; Tatsugirinite -> three forms)
$STONE = @{}
foreach ($p in $C.species.PSObject.Properties) {
  $req = $p.Value[4]
  if ($req) { $k = ToId $req; if (-not $STONE.ContainsKey($k)) { $STONE[$k] = @() }; $STONE[$k] += $p.Name }
}
# names of the sources whose Showdown id differs from the one in champions.json
$ALIAS = @{ 'mausholdfour' = 'maushold'; 'palafinhero' = 'palafin'; 'basculegionm' = 'basculegion'; 'basculegionmale' = 'basculegion'; 'floetteeternalmega' = 'floettemega'; 'sinistchamasterpiece' = 'sinistcha' }
# item names written differently in some pastes
$ITEM_ALIAS = @{ 'raichuitey' = 'Raichunite Y'; 'grassseed' = 'Grassy Seed'; 'golisopodite' = 'Golisopite' }

# one set from the names of a source -> {id, item, ab, nat, mv}; a Mega Stone turns the species into its Mega,
# as in the Pikalytics teams (the ability stays the one of the base form, as in the editor)
function Make-Set($species, $item, $ability, $nature, $moves) {
  $id = ToId $species
  if ($ALIAS.ContainsKey($id)) { $id = $ALIAS[$id] }
  if (-not $C.species.$id) { Add-Warn "species not in champions.json: $species"; return $null }
  $itemName = [string]$item
  $iid = ToId $itemName
  if ($ITEM_ALIAS.ContainsKey($iid)) { $itemName = $ITEM_ALIAS[$iid]; $iid = ToId $itemName }
  if ($iid -and -not $ITEMS.ContainsKey($iid)) { Add-Warn "item not in champions.json: $itemName" }
  elseif ($iid) { $itemName = $ITEMS[$iid] }
  if ($iid -and $STONE.ContainsKey($iid)) {
    $mega = @($STONE[$iid] | Where-Object { $C.species.$_[8] -eq $id })
    if ($mega.Count -eq 1) { $id = $mega[0] }
  }
  $mv = @()
  foreach ($m in @($moves)) {
    if (-not $m) { continue }
    $mid = ToId $m
    if (-not $C.moves.$mid) { Add-Warn "move not in champions.json: $m" }
    $mv += $mid
  }
  $nat = [string]$nature -replace ' Nature$', ''
  return [ordered]@{ id = $id; item = $itemName; ab = [string]$ability; nat = $nat; mv = $mv }
}

# archetypes as Pikalytics names them: tailwind, trick-room, sun, rain, snow, sand, perish-trap
$WEATHER = @{ 'drought' = 'sun'; 'drizzle' = 'rain'; 'snowwarning' = 'snow'; 'sandstream' = 'sand'; 'orichalcumpulse' = 'sun' }
function Get-Arch($sets) {
  $a = @{}
  foreach ($s in $sets) {
    $abs = @(ToId $s.ab)
    $sp = $C.species.($s.id)
    if ($sp -and $sp[4]) { $abs += @($sp[3] | ForEach-Object { ToId $_ }) }   # a Mega has the ability of the Mega
    foreach ($x in $abs) { if ($WEATHER.ContainsKey($x)) { $a[$WEATHER[$x]] = 1 } }
    if ($s.mv -contains 'tailwind') { $a['tailwind'] = 1 }
    if ($s.mv -contains 'trickroom') { $a['trick-room'] = 1 }
    if ($s.mv -contains 'perishsong') { $a['perish-trap'] = 1 }
  }
  return @('sun', 'rain', 'snow', 'sand', 'perish-trap', 'trick-room', 'tailwind' | Where-Object { $a.ContainsKey($_) })
}

# --- VR Pastes ---
$pasteDir = Join-Path $cache 'vrp'
New-Item -ItemType Directory -Force $pasteDir | Out-Null
function Get-Paste($pasteId) {
  if ($pasteId -notmatch '^[A-Za-z0-9]+$') { return $null }
  $f = Join-Path $pasteDir "$pasteId.json"
  if (-not (Test-Path $f)) {
    try {
      $txt = Get-Text "https://vrpaste-backend.vercel.app/api/paste/${pasteId}?lang=english"
      [IO.File]::WriteAllText($f, $txt, $utf8)
      Start-Sleep -Milliseconds 150
    } catch { Add-Warn "paste not read: $pasteId ($($_.Exception.Message))"; return $null }
  }
  $p = Read-Json $f
  if (-not $p.teams) { return $null }
  return $p
}

$events = @(); $teams = @(); $games = @()
# a source that fails: its partial data goes away and the teams of the previous run of that source stay
function Undo-Source($t0, $g0, $e0) {
  $script:teams = @($script:teams | Select-Object -First $t0)
  $script:games = @($script:games | Select-Object -First $g0)
  $script:events = @($script:events | Select-Object -First $e0)
}
function Keep-Previous($src, [switch]$quiet) {
  if (-not (Test-Path $out)) { return }
  $old = Read-Json $out
  $map = @{}
  for ($i = 0; $i -lt @($old.teams).Count; $i++) {
    if ($old.teams[$i].src -eq $src) { $map[$i] = $script:teams.Count; $script:teams += $old.teams[$i] }
  }
  foreach ($g in @($old.games)) {
    if ($map.ContainsKey([int]$g.a) -and $map.ContainsKey([int]$g.b)) {
      $script:games += [ordered]@{ e = $g.e; r = $g.r; a = $map[[int]$g.a]; b = $map[[int]$g.b]; s = $g.s }
    }
  }
  $script:events += @($old.events | Where-Object { $_.src -eq $src })
  if (-not $quiet) { Add-Warn "${src}: kept the $($map.Count) teams of the previous run" }
}

if (-not $MergeOnly) {
  # ===== Victory Road =====
  $t0 = $teams.Count; $g0 = $games.Count; $e0 = $events.Count
  if ($Sources -notcontains 'vr') { Keep-Previous 'vr' -quiet } else { try {
    $vrHome = Get-Text 'https://circuit.victoryroad.pro/'
    $slugs = @([regex]::Matches($vrHome, 'href="/tournament/([a-z0-9-]+)"') | ForEach-Object { $_.Groups[1].Value } | Select-Object -Unique)
    $vrDir = Join-Path $cache 'vr'
    New-Item -ItemType Directory -Force $vrDir | Out-Null
    foreach ($slug in $slugs) {
      $fT = Join-Path $vrDir "$slug.html"; $fM = Join-Path $vrDir "$slug-metagame.html"
      if (Test-Path (Join-Path $vrDir "$slug-not-$reg.skip")) { continue }   # tournament of another regulation
      if ((Test-Path $fT) -and (Test-Path $fM)) { $tp = [IO.File]::ReadAllText($fT, $utf8); $mp = [IO.File]::ReadAllText($fM, $utf8) }
      else {
        $tp = Get-Text "https://circuit.victoryroad.pro/tournament/$slug"
        if ($tp -notmatch "Regulation Set $reg\b") { [IO.File]::WriteAllText((Join-Path $vrDir "$slug-not-$reg.skip"), "other regulation", $utf8); continue }
        $mp = Get-Text "https://circuit.victoryroad.pro/tournament/$slug/metagame"
      }
      if ($tp -notmatch "Regulation Set $reg\b") { continue }
      $mJ = [regex]::Match($mp, '<script id="metagame-json" type="application/json">([\s\S]*?)</script>')
      $pJ = [regex]::Match($tp, '<script id="partidas-json" type="application/json">([\s\S]*?)</script>')
      if (-not $mJ.Success -or -not $pJ.Success) { Add-Warn "VR ${slug}: data not found in the page (the site may have changed)"; continue }
      $MJ = $mJ.Groups[1].Value | ConvertFrom-Json
      $PJ = $pJ.Groups[1].Value | ConvertFrom-Json
      $name = Html ([regex]::Match($tp, '<title>([^<]+?) \S ').Groups[1].Value)
      if (-not $name) { $name = $slug }
      # date: "12 December - 14:00 UTC" and the years of the season ("September 2026 - August 2027")
      $date = ''
      $d = [regex]::Match($tp, '(\d{1,2}) (January|February|March|April|May|June|July|August|September|October|November|December) \S+ \d\d:\d\d UTC')
      $yy = [regex]::Matches($tp, '(?:January|February|March|April|May|June|July|August|September|October|November|December) (20\d\d)')
      if ($d.Success) {
        $mon = [datetime]::ParseExact($d.Groups[2].Value, 'MMMM', [Globalization.CultureInfo]::InvariantCulture).Month
        $years = @($yy | ForEach-Object { [int]$_.Groups[1].Value } | Sort-Object -Unique)
        $year = if ($years.Count) { if ($mon -ge 9 -or $years.Count -eq 1) { $years[0] } else { $years[-1] } } else { (Get-Date).Year }
        $date = '{0:D4}-{1:D2}-{2:D2}' -f $year, $mon, [int]$d.Groups[1].Value
      }
      $finished = $false
      foreach ($h in $PJ.h) { foreach ($r in @($h)) { if ("$($r[0])" -eq 'Finals') { $finished = $true } } }
      if ($finished -and -not (Test-Path $fT)) { [IO.File]::WriteAllText($fT, $tp, $utf8); [IO.File]::WriteAllText($fM, $mp, $utf8) }

      $STR = $MJ.s
      $byRank = @{}
      foreach ($p in $MJ.j) {
        if (-not ($p[1] -is [array])) { continue }
        $sets = @()
        foreach ($mon in $p[1]) {
          if (-not ($mon -is [array]) -or $mon.Count -lt 5 -or $mon[0] -lt 0) { continue }
          $sp = $STR[$MJ.sn.("$($mon[0])")]
          $set = Make-Set $sp $(if ($mon[1] -ge 0) { $STR[$mon[1]] } else { '' }) $STR[$mon[2]] $STR[$mon[3]] @(@($mon[4]) | ForEach-Object { $STR[$_] })
          if ($set) { $sets += $set }
        }
        if ($sets.Count -lt 6 -or @($sets | Where-Object { $_.mv.Count -eq 0 }).Count) { continue }   # team without a full list
        $all = $p[0][0]; $swiss = $p[0][1]
        $link = [string]$p[6]; if ($link -and $link -notmatch '^https?://') { $link = "https://$link" }
        $byRank[[int]$p[2]] = $teams.Count
        $teams += [ordered]@{
          who = Html $STR[$p[3]]; rec = (Rec $all[0] $all[1]); ev = $name; rank = [int]$p[2]; date = $date
          link = $(if ($link -match 'vrpastes|pokepast') { $link } else { "https://circuit.victoryroad.pro/tournament/$slug" })
          arch = @(Get-Arch $sets); src = 'vr'; e = $slug; w = [int]$all[0]; l = [int]$all[1]
          cut = [bool]($p[0][4] -and ($p[0][4][0] + $p[0][4][1]) -gt 0)
          share = $(if (($swiss[0] + $swiss[1]) -gt 0) { [math]::Round($swiss[0] / ($swiss[0] + $swiss[1]), 3) } else { 0 })
          sets = $sets
        }
      }
      # rounds: P.j is in standings order (rank = index + 1); each game is listed by both players
      $n = 0
      for ($i = 0; $i -lt $PJ.h.Count; $i++) {
        foreach ($r in @($PJ.h[$i])) {
          $o = $r[1]
          if ($null -eq $o -or "$o" -notmatch '^\d+$' -or [int]$o -le $i) { continue }
          $ta = $byRank[$i + 1]; $tb = $byRank[[int]$o + 1]
          if ($null -eq $ta -or $null -eq $tb) { continue }
          $sc = ([string]$r[3]).Replace($DASH, "-")
          $games += [ordered]@{ e = $slug; r = [string]$r[0]; a = $ta; b = $tb; s = $sc }
          $n++
        }
      }
      $events += [ordered]@{ id = $slug; src = 'vr'; name = $name; date = $date; n = $MJ.j.Count; games = $n }
      "Victory Road: $name ($date), $($MJ.j.Count) giocatori, $($byRank.Count) team completi, $n incontri"
    }
  } catch { Add-Warn "Victory Road not read: $($_.Exception.Message)"; Undo-Source $t0 $g0 $e0; Keep-Previous 'vr' } }

  # ===== World Cup of VGC =====
  $t0 = $teams.Count; $g0 = $games.Count; $e0 = $events.Count
  if ($Sources -notcontains 'wc') { Keep-Previous 'wc' -quiet } else { try {
    $list = Get-Text 'https://worldcupvgc.com/matches'
    $slugs = @([regex]::Matches($list, 'href="/matches/([a-z0-9-]+)"') | ForEach-Object { $_.Groups[1].Value } | Select-Object -Unique)
    $wcDir = Join-Path $cache 'wc'
    New-Item -ItemType Directory -Force $wcDir | Out-Null
    $wcSets = @()   # one per player per set
    $wcName = 'World Cup of VGC'
    foreach ($slug in $slugs) {
      $f = Join-Path $wcDir "$slug.json"
      if (Test-Path $f) { $mt = Read-Json $f }
      else {
        $pg = Get-Text "https://worldcupvgc.com/matches/$slug"
        $desc = Html ([regex]::Match($pg, '<meta name="description" content="([^"]*)"').Groups[1].Value)
        $dm = [regex]::Match($desc, '([A-Z][A-Za-z0-9 -]+), Week (\d+) of the (.+?)\.?$')
        $ol = [regex]::Match($pg, '<h2[^>]*>Sets</h2>([\s\S]*?)</ol>')
        $sets = @(); $done = $ol.Success
        if ($ol.Success) {
          foreach ($chunk in ($ol.Groups[1].Value -split 'Set <!-- -->') | Select-Object -Skip 1) {
            $num = [regex]::Match($chunk, '^(\d+)').Groups[1].Value
            $pl = @([regex]::Matches($chunk, 'title="([^"]+)" href="/teams/([a-z0-9-]+)/players/([a-z0-9-]+)"([\s\S]*?)aria-label="(\d+) games?"'))
            if ($pl.Count -ne 2) { $done = $false; continue }
            $two = @()
            foreach ($x in $pl) {
              $body = $x.Groups[4].Value
              $lk = [regex]::Match($body, 'href="(https://[^"]+)"[^>]*>Paste')
              $two += [ordered]@{
                who = Html $x.Groups[1].Value; team = $x.Groups[2].Value; player = $x.Groups[3].Value
                link = $(if ($lk.Success) { $lk.Groups[1].Value } else { '' })
                mons = @([regex]::Matches($body, '<img[^>]*alt="([^"]+)"') | ForEach-Object { Html $_.Groups[1].Value } | Where-Object { $_ })
                g = [int]$x.Groups[5].Value
              }
            }
            if ($two[0].g -lt 2 -and $two[1].g -lt 2) { $done = $false; continue }   # not played yet
            $sets += [ordered]@{ n = $num; p = $two }
          }
        }
        $mt = [ordered]@{ slug = $slug; stage = $dm.Groups[1].Value; week = $dm.Groups[2].Value; event = $dm.Groups[3].Value; sets = $sets }
        if ($done -and $sets.Count) { Write-Json $f $mt }
        Start-Sleep -Milliseconds 150
      }
      if ($mt.event) { $wcName = $mt.event }
      foreach ($s in @($mt.sets)) {
        $wcSets += [ordered]@{ slug = $slug; stage = $mt.stage; week = $mt.week; n = $s.n; a = $s.p[0]; b = $s.p[1] }
      }
    }
    # teams: one per player and paste (same 6 species = same team); record = sets won and lost
    $wcTeams = @{}; $order = @()
    function WcKey($p) { return "$($p.player)|$($p.link)" }
    foreach ($ws in $wcSets) {
      foreach ($p in @($ws.a, $ws.b)) {
        $k = WcKey $p
        if ($wcTeams.ContainsKey($k)) { continue }
        $sets = @(); $date = ''
        if ($p.link -match 'vrpastes\.com/([A-Za-z0-9]+)') {
          $paste = Get-Paste $Matches[1]
          if ($paste) {
            foreach ($m in $paste.teams) { $set = Make-Set $m.species $m.item $m.ability $m.nature @($m.moves); if ($set) { $sets += $set } }
            $ca = [string]$paste.createdAt
            if ($ca -match '^\d{9,}$') { $date = [DateTimeOffset]::FromUnixTimeSeconds([long]$ca).UtcDateTime.ToString('yyyy-MM-dd') }
            elseif ($ca -match '^\d{4}-\d\d-\d\d') { $date = $ca.Substring(0, 10) }
          }
        } elseif ($p.link) { Add-Warn "World Cup: paste not on vrpastes, skipped: $($p.link)" }
        $wcTeams[$k] = [ordered]@{ p = $p; sets = $sets; date = $date; w = 0; l = 0; idx = $null; stage = $ws.stage; week = $ws.week }
        $order += $k
      }
      $ka = WcKey $ws.a; $kb = WcKey $ws.b
      if ($ws.a.g -gt $ws.b.g) { $wcTeams[$ka]['w'] += 1; $wcTeams[$kb]['l'] += 1 } else { $wcTeams[$kb]['w'] += 1; $wcTeams[$ka]['l'] += 1 }
    }
    # same player with the same 6 species in two pastes: one team, records added
    $merged = @{}
    foreach ($k in $order) {
      $t = $wcTeams[$k]
      if ($t.sets.Count -lt 6) { continue }
      $key = "$($t.p.player)|" + ((@($t.sets | ForEach-Object { $_.id }) | Sort-Object) -join ',')
      if ($merged.ContainsKey($key)) { $m = $wcTeams[$merged[$key]]; $m['w'] += $t.w; $m['l'] += $t.l; $t['idx'] = -1; $t['same'] = $merged[$key]; continue }
      $merged[$key] = $k
    }
    foreach ($k in $order) {
      $t = $wcTeams[$k]
      if ($t.sets.Count -lt 6 -or $t.idx -eq -1) { continue }
      $t['idx'] = $teams.Count
      $teams += [ordered]@{
        who = $t.p.who; rec = (Rec $t.w $t.l); ev = "$wcName - Week $($t.week) ($((Get-Culture).TextInfo.ToTitleCase(($t.p.team -replace '-', ' '))))"; rank = $null; date = $t.date
        link = $t.p.link; arch = @(Get-Arch $t.sets); src = 'wc'; e = 'wc'; w = $t.w; l = $t.l; cut = $false; share = 0
        sets = $t.sets
      }
    }
    foreach ($k in $order) { $t = $wcTeams[$k]; if ($t.idx -eq -1) { $t['idx'] = $wcTeams[$t.same].idx } }
    foreach ($ws in $wcSets) {
      $ta = $wcTeams[(WcKey $ws.a)].idx; $tb = $wcTeams[(WcKey $ws.b)].idx
      if ($null -eq $ta -or $null -eq $tb) { continue }
      $games += [ordered]@{ e = 'wc'; r = "$($ws.stage) W$($ws.week) $($ws.slug)"; a = $ta; b = $tb; s = "$($ws.a.g)-$($ws.b.g)" }
    }
    $nT = @($teams | Where-Object { $_.src -eq 'wc' }).Count
    $events += [ordered]@{ id = 'wc'; src = 'wc'; name = $wcName; date = ''; n = $nT; games = $wcSets.Count }
    "World Cup: $($slugs.Count) match, $($wcSets.Count) set giocati, $nT team completi"
  } catch { Add-Warn "World Cup not read: $($_.Exception.Message)"; Undo-Source $t0 $g0 $e0; Keep-Previous 'wc' } }

  # ===== official tournaments (Play! Pokemon): team lists from pokestats.top, rounds from pokedata.ovh =====
  $t0 = $teams.Count; $g0 = $games.Count; $e0 = $events.Count
  if ($Sources -notcontains 'po') { Keep-Previous 'po' -quiet } else { try {
    $poDir = Join-Path $cache 'po'
    New-Item -ItemType Directory -Force $poDir | Out-Null
    $fmt = Read-PsApi (Get-Text 'https://pokestats.top/api/championships/formats')
    # Masters only: the id ends with -0 (-1 = Seniors)
    $poEvents = @(@($fmt | Where-Object { $_.reg -eq "Champions Reg.$reg" }) | ForEach-Object { $_.championships } | Where-Object { $_.id -match '^\d+-0$' })
    foreach ($ev in $poEvents) {
      $rk9 = $ev.id -replace '-0$', ''
      # a tournament ends in 3 days: after that its data does not change and stays in the cache
      $over = ((Get-Date).ToUniversalTime() - [datetime]::ParseExact($ev.start_date, 'yyyy-MM-dd', $null)).TotalDays -gt 4
      $evId = $ev.id
      $st = Read-PsApi (Get-Cached (Join-Path $poDir "$evId-standings.json") $over { Get-Text "https://pokestats.top/api/championships/$evId/standings" })
      $rows = @()
      foreach ($p in @($st)) {
        $sets = @()
        foreach ($m in @($p.pokemons)) { if ($m.pokemon) { $set = Make-Set $m.pokemon $m.item $m.ability $m.nature @($m.moves); if ($set) { $sets += $set } } }
        $rm = [regex]::Match([string]$p.record, '^(\d+)-(\d+)(?:-(\d+))?')
        $w = [int]$rm.Groups[1].Value; $l = [int]$rm.Groups[2].Value; $tie = $(if ($rm.Groups[3].Success) { [int]$rm.Groups[3].Value } else { 0 })
        $rows += [ordered]@{ p = $p; sets = $sets; w = $w; l = $l; n = $w + $l + $tie }
      }
      # rounds of day 1 = the most common number of games (players who dropped play fewer, day 2 more)
      $day1 = [int](@($rows | Group-Object { $_.n } | Sort-Object Count -Descending)[0].Name)
      $byPlace = @{}
      foreach ($r in $rows) {
        if ($r.sets.Count -lt 6 -or @($r.sets | Where-Object { $_.mv.Count -eq 0 }).Count) { continue }
        $share = $(if (($r.w + $r.l) -gt 0) { [math]::Round($r.w / ($r.w + $r.l), 3) } else { 0 })
        $byPlace[[int]$r.p.placing] = $teams.Count
        $teams += [ordered]@{
          who = ([string]$r.p.player -replace ("_" + [int]$r.p.placing + "$"), ""); rec = (Rec $r.w $r.l); ev = [string]$ev.name; rank = [int]$r.p.placing; date = [string]$ev.start_date
          link = "https://www.pokedata.ovh/standings2/$rk9/Masters"; arch = @(Get-Arch $r.sets); src = 'po'; e = $evId
          w = $r.w; l = $r.l; cut = $false; d2 = [bool]($r.n -gt $day1); share = $share; sets = $r.sets
        }
      }
      # rounds from pokedata, only for the players that go to data/meta.json
      $n = 0; $seen = @{}
      try {
        $pg = Get-Cached (Join-Path $poDir "$evId-pokedata.html") $over { Post-Text 'https://www.pokedata.ovh/standings2/' @{ id = $rk9; division = 'Masters' } }
        # players by name (the placings of the two sites differ at the bottom); same name: the closest placing
        $byName = @{}
        foreach ($ti in $byPlace.Values) { $nk = ToId $teams[$ti].who; if (-not $byName.ContainsKey($nk)) { $byName[$nk] = @() }; $byName[$nk] += $ti }
        $pidOf = @{}; $teamOfPid = @{}
        foreach ($m in [regex]::Matches($pg, '<tbody class="pl[^"]*" data-n="([^"]*)"[^>]*>\s*<tr class="row" id="p(\d+)" data-pid="\d+"><td class="rk[^"]*">(\d+)</td>')) {
          $place = [int]$m.Groups[3].Value; $pdId = $m.Groups[2].Value
          $cand = @($byName[(ToId (Html $m.Groups[1].Value))] | Where-Object { $null -ne $_ -and -not $pidOf.ContainsKey($_) })
          if (-not $cand.Count) { continue }
          $ti = @($cand | Sort-Object { [math]::Abs([int]$teams[$_].rank - $place) })[0]
          $pidOf[$ti] = $pdId; $teamOfPid[$pdId] = $ti
        }
        if (-not $pidOf.Count) { throw 'no player found in the standings page (the site may have changed)' }
        foreach ($ti in @($pidOf.Keys | Sort-Object)) {
          $t = $teams[$ti]
          if (-not ($t.d2 -and $t.share -ge $poMinShare -and $t.rank -le $poMaxPlace)) { continue }
          $pdId = $pidOf[$ti]
          $fR = Join-Path $poDir "$evId-run-$pdId.html"
          $fresh = -not (Test-Path $fR)
          $run = Get-Cached $fR $over { Get-Text "https://www.pokedata.ovh/standings2/getrun.php?id=$rk9&division=Masters&player=$pdId" }
          if ($fresh) { Start-Sleep -Milliseconds 300 }
          foreach ($m in [regex]::Matches($run, '(?s)<tr class="r(\d)"><td class="rn">(\d+)</td>(.*?)</tr>')) {
            $res = $m.Groups[1].Value
            if ($res -ne '3' -and $res -ne '0') { continue }   # 3 = won, 0 = lost; ties and byes are left out
            $om = [regex]::Match($m.Groups[3].Value, 'id="\d+_(\d+)_\d+_')
            if (-not $om.Success) { continue }
            $oi = $teamOfPid[$om.Groups[1].Value]
            if ($null -eq $oi) { continue }
            $round = $m.Groups[2].Value
            $k = "$round|" + [math]::Min($ti, $oi) + '|' + [math]::Max($ti, $oi)
            if ($seen.ContainsKey($k)) { continue }
            $seen[$k] = 1
            $games += [ordered]@{ e = $evId; r = $round; a = $ti; b = $oi; s = $(if ($res -eq '3') { '1-0' } else { '0-1' }) }
            $n++
          }
        }
      } catch { Add-Warn "pokedata ${evId}: rounds not read: $($_.Exception.Message)" }
      $events += [ordered]@{ id = $evId; src = 'po'; name = [string]$ev.name; date = [string]$ev.start_date; n = @($st).Count; games = $n }
      "Ufficiale: $($ev.name) ($($ev.start_date)), $(@($st).Count) giocatori, $($byPlace.Count) team completi, $n incontri"
    }
    if (-not $poEvents.Count) { "Ufficiali: nessun torneo in Reg $reg" }
  } catch { Add-Warn "official tournaments not read: $($_.Exception.Message)"; Undo-Source $t0 $g0 $e0; Keep-Previous 'po' } }

  # ===== Limitless top cuts and published teams with their SP (pokestats.top, /ots/teams) =====
  $t0 = $teams.Count; $g0 = $games.Count; $e0 = $events.Count
  $wantLt = $Sources -contains 'lt'; $wantOt = $Sources -contains 'ot'
  if (-not $wantLt) { Keep-Previous 'lt' -quiet }
  if (-not $wantOt) { Keep-Previous 'ot' -quiet }
  if ($wantLt -or $wantOt) { try {
    $ots = @(Read-PsApi (Get-Text 'https://pokestats.top/api/ots/teams') | Where-Object { $_.reg -eq $reg })
    # "fu ke" (replica) notes: the team of another player, e.g. "<replica> <place> PyroPixl <team>"
    $REPLICA = [string][char]0x590D + [char]0x523B + '(?:' + [char]0x7B2C + '\d+' + [char]0x540D + ')?\s*(.+?)\s*(?:' + [char]0x51A0 + [char]0x519B + ')?' + [char]0x961F + [char]0x4F0D
    $nLt = 0; $nOt = 0
    foreach ($o in $ots) {
      $sk = $(if ($o.source -eq 'limitless') { 'lt' } elseif ($o.source -eq 'open_teams') { 'ot' } else { '' })
      if (-not $sk -or ($sk -eq 'lt' -and -not $wantLt) -or ($sk -eq 'ot' -and -not $wantOt)) { continue }
      if ($sk -eq 'lt' -and (-not $o.placing -or [int]$o.placing -gt $ltMaxPlace)) { continue }
      $sets = @(); $spOk = $true
      foreach ($m in @($o.pokemons)) {
        if (-not $m.pokemon) { continue }
        $set = Make-Set $m.pokemon $m.item $m.ability $m.nature @($m.moves)
        if (-not $set) { continue }
        if ($sk -eq 'ot') {
          $sp = @($m.evs | ForEach-Object { [int]$_ })
          $sum = ($sp | Measure-Object -Sum).Sum
          if ($sp.Count -ne 6 -or $sum -lt 1 -or $sum -gt 66 -or @($sp | Where-Object { $_ -lt 0 -or $_ -gt 32 }).Count) { $spOk = $false }
          else { $set['sp'] = $sp }
        }
        $sets += $set
      }
      if ($sets.Count -lt 6 -or @($sets | Where-Object { $_.mv.Count -eq 0 }).Count) { continue }
      if ($sk -eq 'ot' -and -not $spOk) { continue }   # a published team is useful for its SP
      $who = [string]$o.player_id
      $rp = [regex]::Match([string]$o.notes, $REPLICA)
      if ($rp.Success) { $who = $rp.Groups[1].Value.Trim() }
      $rm = [regex]::Match([string]$o.record, '^(\d+)-(\d+)')
      $w = $(if ($rm.Success) { [int]$rm.Groups[1].Value } else { 0 }); $l = $(if ($rm.Success) { [int]$rm.Groups[2].Value } else { 0 })
      $teams += [ordered]@{
        who = $who; rec = $(if ($rm.Success) { Rec $w $l } else { '' })
        ev = $(if ($o.event_name) { [string]$o.event_name } elseif ($sk -eq 'ot') { 'Team pubblicato' } else { 'Limitless' })
        rank = $(if ($o.placing) { [int]$o.placing } else { $null }); date = ([string]$o.event_date).Substring(0, [math]::Min(10, ([string]$o.event_date).Length))
        link = 'https://pokestats.top/championships/ots'; arch = @(Get-Arch $sets); src = $sk; e = $sk
        w = $w; l = $l; cut = $false; share = 0; sets = $sets
      }
      if ($sk -eq 'lt') { $nLt++ } else { $nOt++ }
    }
    if ($wantLt) { $events += [ordered]@{ id = 'lt'; src = 'lt'; name = 'Limitless'; date = ''; n = $nLt; games = 0 } }
    if ($wantOt) { $events += [ordered]@{ id = 'ot'; src = 'ot'; name = 'Team pubblicati'; date = ''; n = $nOt; games = 0 } }
    "pokestats: $nLt team Limitless (fino al $ltMaxPlace. posto), $nOt team pubblicati con gli SP"
  } catch {
    Add-Warn "pokestats teams not read: $($_.Exception.Message)"; Undo-Source $t0 $g0 $e0
    if ($wantLt) { Keep-Previous 'lt' }; if ($wantOt) { Keep-Previous 'ot' }
  } }

  if ($teams.Count -eq 0) {
    if (Test-Path $out) { Add-Warn 'no team read: data/tournaments.json kept as it was' }
    else { throw 'No team read from the tournament sites.' }
  } else {
    $data = [ordered]@{
      updated = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'); reg = $reg
      events = $events; teams = $teams; games = $games
    }
    Write-Json $out $data
    "Scritto $out : $($teams.Count) team, $($games.Count) incontri"
  }
}

# ===== add the selected teams to data/meta.json =====
if (-not $NoMerge) {
  if (-not (Test-Path $out)) { throw "$out not found: run the script without -MergeOnly first." }
  if (-not (Test-Path $meta)) { throw "$meta not found: run update-meta.ps1 first." }
  $TD = Read-Json $out
  $MetaObj = Read-Json $meta
  $keep = @($MetaObj.teams | Where-Object { -not $_.src })   # Pikalytics teams; tournament teams of an earlier run go away
  # same player and same species (a Mega counts as its base form: the sources do not always agree on X / Y / Z)
  function BaseId($id) { $b = $C.species.$id[8]; if ($b) { return $b } else { return $id } }
  function TeamKey($t) { return (ToId $t.who) + '|' + ((@($t.sets | ForEach-Object { BaseId $_.id }) | Sort-Object) -join ',') }
  $known = @{}
  foreach ($t in $keep) { $known[(TeamKey $t)] = $t }
  $add = @(); $spGiven = 0
  # published teams (ot) come after the others: when the same player has the same team, they give it their SP
  $srcOrder = @{ po = 0; vr = 1; lt = 2; wc = 3; ot = 4 }
  foreach ($t in @($TD.teams | Sort-Object { $srcOrder[[string]$_.src] })) {
    $ok = switch ($t.src) {
      'vr' { $t.cut -or $t.share -ge $vrMinShare }
      'po' { $t.d2 -and $t.share -ge $poMinShare -and [int]$t.rank -le $poMaxPlace }
      'wc' { $t.w -ge $wcMinWins -and $t.w -gt $t.l }
      default { $true }   # lt and ot are chosen when they are read
    }
    if (-not $ok) { continue }
    $k = TeamKey $t
    if ($known.ContainsKey($k)) {
      if ($t.src -eq 'ot') {
        $old = $known[$k]
        foreach ($s in @($t.sets)) {
          $os = @($old.sets | Where-Object { (BaseId $_.id) -eq (BaseId $s.id) }) | Select-Object -First 1
          if ($os -and $s.sp) { $os | Add-Member -NotePropertyName 'sp' -NotePropertyValue @($s.sp) -Force; if ($s.nat) { $os | Add-Member -NotePropertyName 'nat' -NotePropertyValue $s.nat -Force } }
        }
        $spGiven++
      }
      continue
    }
    $nt = [pscustomobject][ordered]@{ who = $t.who; rec = $t.rec; ev = $t.ev; rank = $t.rank; date = $t.date; link = $t.link; arch = @($t.arch); src = $t.src; sets = @($t.sets) }
    $known[$k] = $nt
    $add += $nt
  }
  function Count-Src($s) { return @($add | Where-Object { $_.src -eq $s }).Count }
  # order of the top teams: tournaments with standings (official, Victory Road; newest first, then placing),
  # Limitless top cuts, published teams, Pikalytics as it comes, World Cup last (one Bo3 per team: the record says little)
  $byDate = @{ e = { $_.date }; Descending = $true }
  $byRank = @{ e = { if ($null -eq $_.rank) { 999 } else { [int]$_.rank } } }
  $head = @($add | Where-Object { $_.src -eq 'po' -or $_.src -eq 'vr' } | Sort-Object $byDate, $byRank)
  $lt = @($add | Where-Object { $_.src -eq 'lt' } | Sort-Object $byDate, $byRank)
  $ot = @($add | Where-Object { $_.src -eq 'ot' } | Sort-Object $byDate)
  $wc = @($add | Where-Object { $_.src -eq 'wc' } | Sort-Object $byDate)
  $MetaObj.teams = @($head) + @($lt) + @($ot) + @($keep) + @($wc)
  # the page sees a new meta from "updated" (caches, matchups to recompute): the top teams changed now
  $MetaObj.updated = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
  $MetaObj | Add-Member -NotePropertyName 'sources' -NotePropertyValue ([ordered]@{
    pikalytics = $keep.Count; po = (Count-Src 'po'); vr = (Count-Src 'vr'); lt = (Count-Src 'lt'); ot = (Count-Src 'ot'); wc = (Count-Src 'wc')
    sp = $spGiven + (Count-Src 'ot'); tournaments = $TD.updated
  }) -Force
  Write-Json $meta $MetaObj
  "Top team in data/meta.json: $($keep.Count) Pikalytics + $(Count-Src 'po') ufficiali + $(Count-Src 'vr') Victory Road + $(Count-Src 'lt') Limitless + $(Count-Src 'ot') pubblicati + $(Count-Src 'wc') World Cup; SP veri dati a $spGiven team gia presenti"
}
if ($warn.Count) { 'AVVISI:'; $warn | ForEach-Object { "  $_" } }
