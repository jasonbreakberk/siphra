param(
    [switch]$SkipBuild,
    [switch]$SkipVerify,
    [string]$OutZip = ""
)

# Siphra v1.0.0 portable release packager (single source of truth).
# Produces release/Siphra-Portable-win-x64.zip + release/Siphra-Portable-win-x64.manifest.json

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjDir = Split-Path -Parent $ScriptDir
$NativeDir = Join-Path $ProjDir "native"
$BuildScript = Join-Path $NativeDir "build.ps1"
$BinDir = Join-Path $ProjDir "bin"
$RootExe = Join-Path $ProjDir "Siphra.exe"
$ExtDir = Join-Path $ProjDir "extensions"
$ExtDistDir = Join-Path $ExtDir "dist"
$ReleaseDir = Join-Path $ProjDir "release"
$StagingRoot = Join-Path $ReleaseDir "staging"
$PkgDirName = "Siphra-Portable-win-x64"
$PkgDir = Join-Path $StagingRoot $PkgDirName
$PkgJson = Get-Content -Raw (Join-Path $ProjDir "package.json") | ConvertFrom-Json
$ProductVersion = if ($PkgJson.version) { [string]$PkgJson.version } else { "0.1.0-alpha.1" }

if ([string]::IsNullOrWhiteSpace($OutZip)) {
    $OutZip = Join-Path $ReleaseDir "Siphra-Portable-win-x64.zip"
}
$OutManifest = [System.IO.Path]::ChangeExtension($OutZip, $null).TrimEnd('.') + ".manifest.json"

# Root files shipped in the portable package (Siphra branding only).
$RootFiles = @(
    "Siphra.exe",
    "Siphra.bat",
    "Siphra-Baslat.bat",
    "Siphra-Silent.vbs",
    "package.json",
    "README.md",
    "LICENSE",
    "CONTRIBUTING.md"
)

function Get-LowerSha256([string]$FilePath) {
    return (Get-FileHash -Path $FilePath -Algorithm SHA256).Hash.ToLowerInvariant()
}

# Deterministic extension archive: forward-slash entry names, sorted, fixed timestamp.
function New-ExtensionArchive([string]$SourceDir, [string]$DestFile, [string[]]$ExcludeNames) {
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    if (Test-Path $DestFile) { Remove-Item -Path $DestFile -Force }
    $prefix = (Resolve-Path $SourceDir).Path.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    $fs = [System.IO.File]::Open($DestFile, [System.IO.FileMode]::CreateNew)
    try {
        $zip = New-Object System.IO.Compression.ZipArchive($fs, [System.IO.Compression.ZipArchiveMode]::Create)
        try {
            $files = Get-ChildItem -Path $SourceDir -Recurse -File |
                Where-Object { $ExcludeNames -notcontains $_.Name } |
                Sort-Object { $_.FullName.Substring($prefix.Length).Replace('\', '/') }
            foreach ($f in $files) {
                $rel = $f.FullName.Substring($prefix.Length).Replace('\', '/')
                $entry = $zip.CreateEntry($rel, [System.IO.Compression.CompressionLevel]::Optimal)
                $entry.LastWriteTime = [DateTimeOffset]::new(2026, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
                $es = $entry.Open()
                try {
                    $bytes = [System.IO.File]::ReadAllBytes($f.FullName)
                    $es.Write($bytes, 0, $bytes.Length)
                }
                finally { $es.Dispose() }
            }
        }
        finally { $zip.Dispose() }
    }
    finally { $fs.Dispose() }
}

# 1. Native launcher (Siphra.exe)
if (-not $SkipBuild) {
    Write-Host "[Siphra Package] Building Siphra.exe via native/build.ps1..."
    & powershell -NoProfile -ExecutionPolicy Bypass -File $BuildScript
    if ($LASTEXITCODE -ne 0) { throw "native/build.ps1 failed with exit code $LASTEXITCODE" }
}
if (-not (Test-Path $RootExe)) {
    throw "Siphra.exe not found at $RootExe. Run without -SkipBuild."
}

# 2. Browser extensions (rebuilt from source every time so dist never drifts)
$SharedOverlay = Join-Path $ExtDir "shared\content-overlay.js"
$SharedHash = Get-LowerSha256 $SharedOverlay
foreach ($flavor in @("chromium", "firefox-zen")) {
    $h = Get-LowerSha256 (Join-Path $ExtDir "$flavor\content-overlay.js")
    if ($h -ne $SharedHash) { throw "extensions/$flavor/content-overlay.js drifted from extensions/shared/content-overlay.js" }
}
if (-not (Test-Path $ExtDistDir)) { New-Item -ItemType Directory -Path $ExtDistDir -Force | Out-Null }
Write-Host "[Siphra Package] Packing browser extensions..."
New-ExtensionArchive (Join-Path $ExtDir "chromium") (Join-Path $ExtDistDir "siphra-chromium.zip") @()
New-ExtensionArchive (Join-Path $ExtDir "firefox-zen") (Join-Path $ExtDistDir "siphra-firefox-zen.xpi") @(".amo-upload-uuid")

# 3. Locate and verify Node.js 24.x runtime
$NodeCandidates = @(
    (Join-Path $ProjDir "node\node.exe"),
    "C:\Program Files\nodejs\node.exe",
    "C:\Program Files (x86)\nodejs\node.exe"
)
$CmdNode = Get-Command node.exe -ErrorAction SilentlyContinue
if ($CmdNode -and $CmdNode.Source) { $NodeCandidates += $CmdNode.Source }
$NodeExe = $NodeCandidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $NodeExe) {
    throw "Could not locate node.exe to bundle into portable release."
}

$NodeVersionRaw = (& $NodeExe -v).Trim()
if ($LASTEXITCODE -ne 0 -or $NodeVersionRaw -notmatch '^v24\.(\d+)\.(\d+)' -or [int]$Matches[1] -lt 12) {
    throw "Bundled node.exe must be a patched Node 24.x (>= v24.12.0, found '$NodeVersionRaw' at $NodeExe)."
}
$NodeVersionInfo = (Get-Item $NodeExe).VersionInfo
Write-Host "[Siphra Package] Verified Node.js runtime: $NodeVersionRaw ($NodeExe)"

# 4. Clean staging
Write-Host "[Siphra Package] Preparing clean staging directory: $PkgDir"
if (Test-Path $StagingRoot) { Remove-Item -Path $StagingRoot -Recurse -Force }
New-Item -ItemType Directory -Path $PkgDir -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $PkgDir "node") -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $PkgDir "bin") -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $PkgDir "data") -Force | Out-Null

foreach ($f in $RootFiles) {
    $srcPath = Join-Path $ProjDir $f
    if (-not (Test-Path $srcPath)) { throw "Required root file missing: $f" }
    Copy-Item -Path $srcPath -Destination (Join-Path $PkgDir $f) -Force
}

Copy-Item -Path $NodeExe -Destination (Join-Path $PkgDir "node\node.exe") -Force
Copy-Item -Path (Join-Path $ProjDir "src") -Destination (Join-Path $PkgDir "src") -Recurse -Force
Copy-Item -Path $ExtDir -Destination (Join-Path $PkgDir "extensions") -Recurse -Force

if (Test-Path $BinDir) {
    Get-ChildItem -Path $BinDir -File | Where-Object { $_.Extension -in @(".exe", ".dll") } | ForEach-Object {
        Copy-Item -Path $_.FullName -Destination (Join-Path $PkgDir "bin\$($_.Name)") -Force
    }
}

Get-ChildItem -Path $PkgDir -Recurse -File | Where-Object { $_.Extension -in @(".exe", ".dll") } | ForEach-Object {
    & icacls.exe $_.FullName /setintegritylevel Medium | Out-Null
}

# 5. SHA-256 manifest of every packaged file
$FileEntries = [ordered]@{}
$PkgPrefix = $PkgDir.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
Get-ChildItem -Path $PkgDir -Recurse -File | Sort-Object FullName | ForEach-Object {
    $rel = $_.FullName.Substring($PkgPrefix.Length).Replace('\', '/')
    $FileEntries[$rel] = [ordered]@{
        sha256 = (Get-LowerSha256 $_.FullName)
        bytes  = $_.Length
    }
}

$GeneratedAt = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
$InternalManifest = [ordered]@{
    product         = "Siphra"
    version         = $ProductVersion
    protocolVersion = "1.0"
    generatedAt     = $GeneratedAt
    nodeVersion     = $NodeVersionRaw
    nodeFileVersion = $NodeVersionInfo.FileVersion
    fileCount       = $FileEntries.Count
    files           = $FileEntries
}
$InternalManifestPath = Join-Path $PkgDir "manifest.sha256.json"
[System.IO.File]::WriteAllText($InternalManifestPath, ($InternalManifest | ConvertTo-Json -Depth 5), [System.Text.UTF8Encoding]::new($false))

# 6. Zip
if (-not (Test-Path $ReleaseDir)) { New-Item -ItemType Directory -Path $ReleaseDir -Force | Out-Null }
if (Test-Path $OutZip) { Remove-Item -Path $OutZip -Force }
Write-Host "[Siphra Package] Creating archive: $OutZip"
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($StagingRoot, $OutZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)

# 7. External release manifest
$ZipInfo = Get-Item $OutZip
$ZipSha256 = Get-LowerSha256 $OutZip
$ReleaseManifest = [ordered]@{
    product         = "Siphra"
    version         = $ProductVersion
    protocolVersion = "1.0"
    packageRoot     = $PkgDirName
    zipFileName     = $ZipInfo.Name
    zipBytes        = $ZipInfo.Length
    zipSha256       = $ZipSha256
    generatedAt     = $GeneratedAt
    nodeVersion     = $NodeVersionRaw
    nodeFileVersion = $NodeVersionInfo.FileVersion
    nodeExeSha256   = $FileEntries["node/node.exe"].sha256
    siphraExeSha256 = $FileEntries["Siphra.exe"].sha256
    manifestSha256  = (Get-LowerSha256 $InternalManifestPath)
    fileCount       = $FileEntries.Count
    files           = $FileEntries
}
[System.IO.File]::WriteAllText($OutManifest, ($ReleaseManifest | ConvertTo-Json -Depth 5), [System.Text.UTF8Encoding]::new($false))

Remove-Item -Path $StagingRoot -Recurse -Force -ErrorAction SilentlyContinue

$SizeMB = [Math]::Round($ZipInfo.Length / 1MB, 2)
Write-Host "[Siphra Package] Ready: $($ZipInfo.FullName) ($SizeMB MB, sha256=$ZipSha256)"
Write-Host "[Siphra Package] Manifest: $OutManifest (files=$($FileEntries.Count), node=$NodeVersionRaw)"

if (-not $SkipVerify) {
    $VerifyScript = Join-Path $ScriptDir "verify-portable.ps1"
    & powershell -NoProfile -ExecutionPolicy Bypass -File $VerifyScript -ZipPath $OutZip -ManifestPath $OutManifest
    if ($LASTEXITCODE -ne 0) {
        throw "Portable package verification failed with exit code $LASTEXITCODE"
    }
}
