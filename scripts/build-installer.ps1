# Build the HydraLLMStudio executable and the Windows installer.
#
# Usage (from the repository root):
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-installer.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-installer.ps1 -SkipExe
#
# If Inno Setup 6 (ISCC.exe) is installed, this script writes:
#   dist\installer\HydraLLMStudio-Setup-<version>.exe
# Otherwise it writes a portable zip:
#   dist\installer\HydraLLMStudio-<version>-win-x64-portable.zip
# and prints how to install Inno Setup 6.

param(
  [switch]$SkipExe,
  [string]$Version = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not $Version) {
  $pkg = Get-Content -Raw -Path (Join-Path $root "package.json") | ConvertFrom-Json
  $Version = [string]$pkg.version
}
if (-not $Version) { throw "Could not read the version from package.json." }

$dist = Join-Path $root "dist"
$exe = Join-Path $dist "HydraLLMStudio.exe"
$uiIndex = Join-Path $dist "ui\index.html"

if (-not $SkipExe) {
  Write-Host "Building HydraLLMStudio.exe with Bun..."
  & bun (Join-Path $root "scripts\build-exe.ts")
  if ($LASTEXITCODE -ne 0) { throw "scripts\build-exe.ts failed with exit code $LASTEXITCODE." }
}
if (-not (Test-Path $exe)) { throw "Missing $exe. Run without -SkipExe or run: bun run build:exe" }
if (-not (Test-Path $uiIndex)) { throw "Missing $uiIndex. Run without -SkipExe or run: bun run build:exe" }

$installerDir = Join-Path $dist "installer"
New-Item -ItemType Directory -Force -Path $installerDir | Out-Null

$candidates = New-Object System.Collections.Generic.List[string]
if ($env:ISCC_PATH) { $candidates.Add($env:ISCC_PATH) }
foreach ($name in @("ISCC.exe", "iscc.exe", "iscc")) {
  $cmd = Get-Command $name -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) { $candidates.Add($cmd.Source) }
}
$pf86 = [Environment]::GetEnvironmentVariable("ProgramFiles(x86)")
if ($pf86) { $candidates.Add((Join-Path $pf86 "Inno Setup 6\ISCC.exe")) }
if ($env:ProgramFiles) { $candidates.Add((Join-Path $env:ProgramFiles "Inno Setup 6\ISCC.exe")) }
if ($env:LOCALAPPDATA) { $candidates.Add((Join-Path $env:LOCALAPPDATA "Programs\Inno Setup 6\ISCC.exe")) }

$iscc = $null
foreach ($candidate in $candidates) {
  if ($candidate -and (Test-Path -LiteralPath $candidate)) { $iscc = $candidate; break }
}

if ($iscc) {
  $iss = Join-Path $root "installer\windows\HydraLLMStudio.iss"
  Write-Host "Building the Windows installer with Inno Setup: $iscc"
  & $iscc "/DAppVersion=$Version" $iss
  if ($LASTEXITCODE -ne 0) { throw "Inno Setup failed with exit code $LASTEXITCODE." }
  $setup = Join-Path $installerDir "HydraLLMStudio-Setup-$Version.exe"
  if (-not (Test-Path $setup)) { throw "The installer was not created: $setup" }
  Write-Host ""
  Write-Host "Installer ready: $setup"
  exit 0
}

Write-Warning "Inno Setup 6 (ISCC.exe) was not found. Building a portable zip instead."
$stage = Join-Path $env:TEMP ("hydrallmstudio-portable-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $stage | Out-Null
try {
  Copy-Item -LiteralPath $exe -Destination $stage
  Copy-Item -LiteralPath (Join-Path $dist "ui") -Destination (Join-Path $stage "ui") -Recurse
  foreach ($doc in @("README.md", "SETUP.md", "SECURITY.md", "LICENSE")) {
    $docPath = Join-Path $dist $doc
    if (Test-Path -LiteralPath $docPath) { Copy-Item -LiteralPath $docPath -Destination $stage }
  }
  $zip = Join-Path $installerDir "HydraLLMStudio-$Version-win-x64-portable.zip"
  if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
  Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $zip
  Write-Host "Portable zip ready: $zip"
  Write-Host ""
  Write-Host "To build the setup .exe, install Inno Setup 6 and run this script again:"
  Write-Host "  winget install JRSoftware.InnoSetup"
  Write-Host "  https://jrsoftware.org/isdl.php"
} finally {
  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
}
exit 0
