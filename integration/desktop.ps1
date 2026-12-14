param(
  [Parameter(Mandatory)][string]$Package,
  [string]$Desktop = (Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness')
)

$ErrorActionPreference = 'Stop'
$packagePath = (Resolve-Path -LiteralPath $Package).Path
$cli = (Resolve-Path -LiteralPath (Join-Path $Desktop 'resources\runtime\cli\bin\dsh.cmd')).Path
$electron = (Resolve-Path -LiteralPath (Join-Path $Desktop 'DeepSeek Harness.exe')).Path
$hostRoot = Join-Path $Desktop 'resources\app.asar\dsh'
$scriptPath = Join-Path $PSScriptRoot 'host.js'
$saved = @{}
foreach ($key in @('DSH_HOME', 'npm_config_cache', 'pnpm_config_cache_dir', 'pnpm_config_store_dir', 'ELECTRON_RUN_AS_NODE')) {
  $saved[$key] = [Environment]::GetEnvironmentVariable($key)
}
$tempRoot = (Resolve-Path -LiteralPath ([System.IO.Path]::GetTempPath())).Path.TrimEnd('\')
$testName = 'infocus-activation-' + [guid]::NewGuid().ToString('N')
$root = Join-Path $tempRoot $testName
New-Item -ItemType Directory -Path $root | Out-Null
try {
  $env:DSH_HOME = Join-Path $root 'home'
  $env:npm_config_cache = Join-Path $root 'cache'
  $env:pnpm_config_cache_dir = Join-Path $root 'pnpm-cache'
  $env:pnpm_config_store_dir = Join-Path $root 'store'
  $profileDir = Join-Path $env:DSH_HOME 'profiles\desktop'
  $manifest = Join-Path $profileDir 'package.json'
  $plugin = Join-Path $profileDir 'node_modules\dsh-infocus'
  $env:ELECTRON_RUN_AS_NODE = '1'
  & $electron --expose-internals (Join-Path $PSScriptRoot 'init-profile.js') $hostRoot | Out-Host
  if ($LASTEXITCODE -ne 0) { throw 'Temporary profile initialization failed.' }
  & $cli plugin --profile desktop add $packagePath --offline | Out-Host
  if ($LASTEXITCODE -ne 0) { throw 'The Desktop CLI did not install the package.' }
  $installed = Get-Content -LiteralPath $manifest -Raw -Encoding UTF8 | ConvertFrom-Json
  if (-not $installed.dependencies.'dsh-infocus' -or $installed.dsh.profile.bundles -notcontains 'dsh-infocus') {
    throw 'The temporary profile did not activate the bundle.'
  }
  & $electron --expose-internals $scriptPath $hostRoot $profileDir | Out-Host
  if ($LASTEXITCODE -ne 0) { throw 'Desktop integration test failed.' }
  & $cli plugin --profile desktop remove dsh-infocus | Out-Host
  if ($LASTEXITCODE -ne 0) { throw 'The Desktop CLI did not remove the package.' }
  $removed = Get-Content -LiteralPath $manifest -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($removed.dependencies.'dsh-infocus' -or $removed.dsh.profile.bundles -contains 'dsh-infocus' -or (Test-Path -LiteralPath $plugin)) {
    throw 'The temporary profile still contains the plugin.'
  }
  Write-Output 'Temporary Desktop installation, bundle resolution, host execution and removal passed.'
} finally {
  foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key], 'Process') }
  $resolved = (Resolve-Path -LiteralPath $root).Path
  if ((Split-Path -Parent $resolved) -ne $tempRoot -or (Split-Path -Leaf $resolved) -ne $testName -or (Get-Item -LiteralPath $resolved).LinkType) {
    throw 'Refusing to remove a directory outside the test root.'
  }
  Remove-Item -LiteralPath $resolved -Recurse -Force
}
