# Refreshes everything from the online sources: raw data, data/champions.json, sprites, item sheet,
# then the meta (data/meta.json from the tournament sites), which is checked against the new champions.json,
# and the spreads of the teams published with their SP (data/sets.json).
$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'fetch-data.ps1')
& (Join-Path $PSScriptRoot 'build-data.ps1')
& (Join-Path $PSScriptRoot 'build-sprites.ps1')
& (Join-Path $PSScriptRoot 'build-items.ps1')
& (Join-Path $PSScriptRoot 'update-meta.ps1')
& (Join-Path $PSScriptRoot 'build-sets.ps1')
