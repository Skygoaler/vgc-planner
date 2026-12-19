# Downloads the raw Showdown data used by build-data.ps1 (Champions mod + global dex/moves).
param([string]$cache = (Join-Path $PSScriptRoot '.cache\psdata'))
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
New-Item -ItemType Directory -Force $cache | Out-Null

$gh = 'https://raw.githubusercontent.com/smogon/pokemon-showdown/master/data'
$play = 'https://play.pokemonshowdown.com/data'
$files = [ordered]@{}
foreach ($f in 'learnsets.ts', 'formats-data.ts', 'items.ts', 'moves.ts', 'abilities.ts', 'scripts.ts') { $files["ch-$f"] = "$gh/mods/champions/$f" }
$files['items.ts'] = "$gh/items.ts"
$files['pokedex.json'] = "$play/pokedex.json"
$files['moves.json'] = "$play/moves.json"

foreach ($name in $files.Keys) {
  $dest = Join-Path $cache $name
  Invoke-WebRequest -UseBasicParsing -Uri $files[$name] -OutFile $dest -TimeoutSec 60
  "{0,-20} {1,8} bytes" -f $name, (Get-Item $dest).Length
}
