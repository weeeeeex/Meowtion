param(
  [Parameter(Mandatory=$true)][string]$Engine,
  [Parameter(Mandatory=$true)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$EngineSha256,
  [string]$Executable,
  [string]$Uninstaller,
  [string]$Setup,
  [string]$Output
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -Raw -LiteralPath (Join-Path $root 'notebook/package.json') | ConvertFrom-Json).version
if (-not $Executable) { $Executable = Join-Path $root 'notebook/target/release/meowtion-desktop.exe' }
if (-not $Output) { $Output = Join-Path $root "artifacts/Meowtion-$version-windows-x64" }
if (-not $Uninstaller) { $Uninstaller = Join-Path (Split-Path -Parent $Executable) 'meowtion-uninstall.exe' }
if (-not $Setup) { $Setup = Join-Path (Split-Path -Parent $Executable) 'meowtion-setup.exe' }
$Output = [IO.Path]::GetFullPath($Output)
$installer = Join-Path (Split-Path -Parent $Output) "Meowtion-$version-x64.exe"
if (-not (Get-Command python.exe -ErrorAction SilentlyContinue)) { throw 'Python 3.11 or later is required to package the installer.' }
if (-not (Test-Path -LiteralPath $Setup -PathType Leaf)) { throw 'Build meowtion-setup.exe first.' }
if ((Test-Path -LiteralPath $installer) -or (Test-Path -LiteralPath "$Output.zip")) { throw 'Choose a new release folder.' }
if (Test-Path -LiteralPath $Output) { throw 'Output must not already exist. Choose a new empty destination.' }
if ((Get-FileHash -LiteralPath $Engine -Algorithm SHA256).Hash -ne $EngineSha256) { throw 'AI engine hash does not match the value you approved.' }
if (-not (Test-Path -LiteralPath $Executable -PathType Leaf)) { throw 'Build Meowtion first.' }
if (-not (Test-Path -LiteralPath $Uninstaller -PathType Leaf)) { throw 'Build the native uninstaller first.' }
# Explicit package inputs only: never enumerate an installed app or user profile.
New-Item -ItemType Directory -Path $Output | Out-Null
New-Item -ItemType Directory -Path (Join-Path $Output 'tools/opencode'),(Join-Path $Output 'docs') | Out-Null
Copy-Item -LiteralPath $Executable -Destination (Join-Path $Output 'Meowtion.exe')
Copy-Item -LiteralPath $Uninstaller -Destination (Join-Path $Output 'Uninstall Meowtion.exe')
Copy-Item -LiteralPath $Engine -Destination (Join-Path $Output 'tools/opencode/opencode.exe')
foreach ($name in @('LICENSE','NOTICE','README.md','PRIVACY.md','THIRD-PARTY-NOTICES.md')) {
  Copy-Item -LiteralPath (Join-Path $root $name) -Destination $Output
}
Copy-Item -LiteralPath (Join-Path $root 'licenses') -Destination $Output -Recurse
Copy-Item -LiteralPath (Join-Path $root 'docs/provider-setup.json') -Destination (Join-Path $Output 'docs/provider-setup.json')
Copy-Item -LiteralPath (Join-Path $root 'docs/mcp-setup.json') -Destination (Join-Path $Output 'docs/mcp-setup.json')
Copy-Item -LiteralPath (Join-Path $root 'docs/MCP.md') -Destination (Join-Path $Output 'docs/MCP.md')
Copy-Item -LiteralPath (Join-Path $root 'docs/UNINSTALL.md') -Destination (Join-Path $Output 'docs/UNINSTALL.md')
Copy-Item -LiteralPath (Join-Path $root 'docs/release-validation.md') -Destination (Join-Path $Output 'docs/release-validation.md')
$manifest = Get-ChildItem -LiteralPath $Output -Recurse -File | Sort-Object FullName | ForEach-Object {
  [pscustomobject]@{path=$_.FullName.Substring($Output.TrimEnd('\').Length+1).Replace('\','/');bytes=$_.Length;sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()}
}
$manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $Output 'FILES.json') -Encoding UTF8
Compress-Archive -LiteralPath $Output -DestinationPath "$Output.zip" -CompressionLevel Optimal
Get-FileHash -LiteralPath "$Output.zip" -Algorithm SHA256
& python.exe -B (Join-Path $root 'installer/build_exe.py') --stage $Output --setup $Setup --output $installer
if ($LASTEXITCODE) { throw 'EXE assembly or verification failed. Do not distribute this package.' }
