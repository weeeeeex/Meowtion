param([switch]$Offline)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path -Parent $PSScriptRoot
$frontend = Join-Path $root 'notebook'
foreach ($tool in @('node.exe','pnpm.cmd','cargo.exe')) {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "Install $tool before building. This script never installs tools." }
}
Push-Location $frontend
try {
  $install = @('install','--frozen-lockfile','--ignore-scripts')
  if ($Offline) { $install += '--offline' }
  & pnpm.cmd @install
  if ($LASTEXITCODE) { throw 'Dependency installation failed.' }
  & pnpm.cmd run check
  if ($LASTEXITCODE) { throw 'TypeScript checks failed.' }
  & pnpm.cmd run build
  if ($LASTEXITCODE) { throw 'Frontend build failed.' }
  & node.exe --test qa/thinkingAgent.mjs qa/notebookRegression.mjs qa/pageIcons.mjs qa/importReleaseFixes.mjs
  if ($LASTEXITCODE) { throw 'Notebook or chat tests failed.' }
  $originalFlags = $env:RUSTFLAGS
  $cargoHome = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $env:USERPROFILE '.cargo' }
  $rustupHome = if ($env:RUSTUP_HOME) { $env:RUSTUP_HOME } else { Join-Path $env:USERPROFILE '.rustup' }
  $env:RUSTFLAGS = "$originalFlags --remap-path-prefix=$root=/meowtion --remap-path-prefix=$cargoHome=/cargo --remap-path-prefix=$rustupHome=/rust --remap-path-prefix=$env:USERPROFILE=/user"
  try {
    $arguments = @('--locked'); if ($Offline) { $arguments += '--offline' }
    & cargo.exe test @arguments
    if ($LASTEXITCODE) { throw 'Rust tests failed.' }
    & cargo.exe build --release @arguments
    if ($LASTEXITCODE) { throw 'Release build failed.' }
  } finally { $env:RUSTFLAGS = $originalFlags }
  Write-Host 'Build complete. Package only with scripts/package.ps1; never copy a working profile.'
} finally { Pop-Location }
