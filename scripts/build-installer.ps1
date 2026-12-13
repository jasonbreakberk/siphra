param(
  [string]$Version = ""
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$PkgJson = Get-Content (Join-Path $ProjectRoot "package.json") -Raw | ConvertFrom-Json
if ([string]::IsNullOrWhiteSpace($Version)) {
  $Version = [string]$PkgJson.version
}

$PortableZip = Join-Path $ProjectRoot "release\Siphra-Portable-win-x64.zip"
if (-not (Test-Path $PortableZip)) {
  throw "Portable ZIP missing ($PortableZip). Run 'npm run package' first."
}

$IsccCandidates = @(
  (Join-Path $env:LOCALAPPDATA "Programs\Inno Setup 6\ISCC.exe"),
  "C:\Program Files (x86)\Inno Setup 6\ISCC.exe",
  "C:\Program Files\Inno Setup 6\ISCC.exe"
)
$Iscc = $IsccCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $Iscc) {
  throw "Inno Setup 6 (ISCC.exe) not found. Install via: winget install JRSoftware.InnoSetup"
}

$TempExtract = Join-Path $env:TEMP ("siphra-installer-src-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $TempExtract -Force | Out-Null
try {
  Write-Host "[Siphra Installer] Extracting verified portable archive..."
  Expand-Archive -Path $PortableZip -DestinationPath $TempExtract -Force
  $InnerDir = Join-Path $TempExtract "Siphra-Portable-win-x64"
  $SourceDir = if (Test-Path (Join-Path $InnerDir "Siphra.exe")) { $InnerDir } else { $TempExtract }
  if (-not (Test-Path (Join-Path $SourceDir "Siphra.exe"))) {
    throw "Siphra.exe not found inside extracted portable archive."
  }

  $IssPath = Join-Path $PSScriptRoot "siphra-installer.iss"
  Write-Host "[Siphra Installer] Building Siphra-Setup-win-x64.exe (v$Version) via $Iscc..."
  & $Iscc "/DAppVersion=$Version" "/DSourceDir=$SourceDir" $IssPath
  if ($LASTEXITCODE -ne 0) {
    throw "ISCC failed with exit code $LASTEXITCODE"
  }
} finally {
  Remove-Item -Path $TempExtract -Recurse -Force -ErrorAction SilentlyContinue
}

$OutExe = Join-Path $ProjectRoot "release\Siphra-Setup-win-x64.exe"
if (-not (Test-Path $OutExe)) {
  throw "Expected installer not found at $OutExe"
}

$SizeMB = [math]::Round((Get-Item $OutExe).Length / 1MB, 2)
$Hash = (Get-FileHash $OutExe -Algorithm SHA256).Hash.ToLowerInvariant()
Write-Host "[Siphra Installer] Ready: $OutExe ($SizeMB MB, sha256=$Hash)"
