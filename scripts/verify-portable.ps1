param(
    [string]$ZipPath = "",
    [string]$ManifestPath = ""
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjDir = Split-Path -Parent $ScriptDir
$ReleaseDir = Join-Path $ProjDir "release"

if ([string]::IsNullOrWhiteSpace($ZipPath)) {
    $ZipPath = Join-Path $ReleaseDir "Siphra-Portable-win-x64.zip"
}
if ([string]::IsNullOrWhiteSpace($ManifestPath)) {
    $ManifestPath = [System.IO.Path]::ChangeExtension($ZipPath, $null).TrimEnd('.') + ".manifest.json"
}

if (-not (Test-Path $ZipPath)) { throw "Portable zip not found: $ZipPath" }
if (-not (Test-Path $ManifestPath)) { throw "Portable manifest not found: $ManifestPath" }

function Get-StreamSha256([System.IO.Stream]$Stream) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $bytes = $sha.ComputeHash($Stream)
        return ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
    }
    finally {
        $sha.Dispose()
    }
}

function Get-FileSha256([string]$Path) {
    return (Get-FileHash -Path $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

$Manifest = Get-Content -Path $ManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json

# 1. Verify zip file SHA-256 and size
$ActualZipSha256 = Get-FileSha256 $ZipPath
if ($ActualZipSha256 -ne $Manifest.zipSha256) {
    throw "Zip SHA-256 mismatch! Expected $($Manifest.zipSha256), got $ActualZipSha256"
}
$ActualZipBytes = (Get-Item $ZipPath).Length
if ($ActualZipBytes -ne $Manifest.zipBytes) {
    throw "Zip size mismatch! Expected $($Manifest.zipBytes), got $ActualZipBytes"
}

# 2. Verify patched Node 24.x metadata
if (-not $Manifest.nodeVersion -or $Manifest.nodeVersion -notmatch '^v24\.(\d+)\.(\d+)' -or [int]$Matches[1] -lt 12) {
    throw "Manifest nodeVersion is not patched Node 24.x (>= v24.12.0): '$($Manifest.nodeVersion)'"
}

# 3. Inspect every zip entry against manifest and live workspace sources
Add-Type -AssemblyName System.IO.Compression.FileSystem
$Zip = [System.IO.Compression.ZipFile]::OpenRead($ZipPath)
$TempCheckDir = Join-Path ([System.IO.Path]::GetTempPath()) ("siphra-verify-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $TempCheckDir -Force | Out-Null

try {
    $PkgPrefix = ($Manifest.packageRoot + "/")
    $ZipEntriesMap = @{}
    $InternalManifestObj = $null

    foreach ($entry in $Zip.Entries) {
        $normName = $entry.FullName.Replace('\', '/')
        if ($normName.EndsWith('/')) { continue }
        if (-not $normName.StartsWith($PkgPrefix, [System.StringComparison]::Ordinal)) {
            throw "Unexpected zip entry outside packageRoot '$($Manifest.packageRoot)': $normName"
        }

        $relPath = $normName.Substring($PkgPrefix.Length)
        $stream = $entry.Open()
        try {
            if ($relPath -eq "manifest.sha256.json") {
                $reader = New-Object System.IO.StreamReader($stream, [System.Text.UTF8Encoding]::new($false))
                $internalJson = $reader.ReadToEnd()
                $reader.Dispose()
                $InternalManifestObj = $internalJson | ConvertFrom-Json
                continue
            }

            $hash = Get-StreamSha256 $stream
            $ZipEntriesMap[$relPath] = @{
                sha256 = $hash
                bytes  = $entry.Length
            }
        }
        finally {
            $stream.Dispose()
        }
    }

    if ($null -eq $InternalManifestObj) {
        throw "Internal manifest.sha256.json is missing from portable zip!"
    }

    # Check manifest <-> zip entry 1:1 parity
    $ManifestProps = $Manifest.files.PSObject.Properties
    $InternalProps = $InternalManifestObj.files.PSObject.Properties
    if ($ManifestProps.Name.Count -ne $ZipEntriesMap.Count -or $InternalProps.Name.Count -ne $ZipEntriesMap.Count) {
        throw "File count mismatch: zip=$($ZipEntriesMap.Count), releaseManifest=$($ManifestProps.Name.Count), internalManifest=$($InternalProps.Name.Count)"
    }

    foreach ($prop in $ManifestProps) {
        $rel = $prop.Name
        if (-not $ZipEntriesMap.ContainsKey($rel)) {
            throw "File in manifest missing from zip: $rel"
        }
        $zipItem = $ZipEntriesMap[$rel]
        if ($zipItem.sha256 -ne $prop.Value.sha256 -or $zipItem.bytes -ne $prop.Value.bytes) {
            throw "Zip entry hash/size mismatch for '$rel'"
        }
        $internalProp = $InternalManifestObj.files.PSObject.Properties[$rel]
        $internalEntry = if ($internalProp) { $internalProp.Value } else { $null }
        if (-not $internalEntry -or $internalEntry.sha256 -ne $zipItem.sha256) {
            throw "Internal manifest mismatch for '$rel'"
        }
    }

    # 4. Compare live workspace sources 100% against zip entries (zero drift)
    $SourceRoots = @("src", "extensions")
    $ExpectedSourceMap = @{}

    foreach ($dirName in $SourceRoots) {
        $dirPath = Join-Path $ProjDir $dirName
        if (-not (Test-Path $dirPath)) { throw "Missing workspace directory: $dirPath" }
        $prefix = $ProjDir.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
        Get-ChildItem -Path $dirPath -Recurse -File | ForEach-Object {
            $rel = $_.FullName.Substring($prefix.Length).Replace('\', '/')
            $ExpectedSourceMap[$rel] = Get-FileSha256 $_.FullName
        }
    }

    $RootFilesCheck = @(
        "Siphra.exe",
        "Siphra.bat",
        "Siphra-Baslat.bat",
        "Siphra-Silent.vbs",
        "package.json",
        "README.md",
        "LICENSE",
        "CONTRIBUTING.md"
    )
    foreach ($rootFile in $RootFilesCheck) {
        $full = Join-Path $ProjDir $rootFile
        if (-not (Test-Path $full)) { throw "Required workspace root file missing: $rootFile" }
        $ExpectedSourceMap[$rootFile] = Get-FileSha256 $full
    }

    # Siphra v1.0.0 branding gate: required release payload present, zero legacy VoltDM launchers/packages
    $RequiredEntries = @(
        "Siphra.exe", "Siphra.bat", "Siphra-Baslat.bat", "Siphra-Silent.vbs",
        "node/node.exe", "src/server/index.js", "src/ui/index.html",
        "bin/WebView2Loader.dll", "bin/yt-dlp.exe", "bin/ffmpeg.exe",
        "extensions/dist/siphra-chromium.zip", "extensions/dist/siphra-firefox-zen.xpi",
        "extensions/chromium/manifest.json", "extensions/firefox-zen/manifest.json"
    )
    foreach ($req in $RequiredEntries) {
        if (-not $ZipEntriesMap.ContainsKey($req)) { throw "Required release entry missing from portable zip: $req" }
    }
    foreach ($zipRel in $ZipEntriesMap.Keys) {
        $leaf = ($zipRel -split '/')[-1]
        if ($leaf -match '^(?i)voltdm.*\.(exe|bat|vbs|zip|xpi)$') {
            throw "Legacy VoltDM artifact inside Siphra portable zip: $zipRel"
        }
    }
    foreach ($launcher in @("Siphra.bat", "Siphra-Baslat.bat", "Siphra-Silent.vbs")) {
        $txt = [System.IO.File]::ReadAllText((Join-Path $ProjDir $launcher))
        if ($txt -match '(?i)voltdm') { throw "Legacy VoltDM reference inside launcher: $launcher" }
    }

    $BinDir = Join-Path $ProjDir "bin"
    if (Test-Path $BinDir) {
        Get-ChildItem -Path $BinDir -File | Where-Object { $_.Extension -in @(".exe", ".dll") } | ForEach-Object {
            $ExpectedSourceMap["bin/$($_.Name)"] = Get-FileSha256 $_.FullName
        }
    }

    foreach ($kv in $ExpectedSourceMap.GetEnumerator()) {
        if (-not $ZipEntriesMap.ContainsKey($kv.Key)) {
            throw "Workspace file missing from portable zip: $($kv.Key)"
        }
        if ($ZipEntriesMap[$kv.Key].sha256 -ne $kv.Value) {
            throw "Workspace <-> Portable zip SHA-256 mismatch for '$($kv.Key)' (zip=$($ZipEntriesMap[$kv.Key].sha256), src=$($kv.Value))"
        }
    }

    # Ensure no stale files under src/, extensions/, bin/ inside zip that were deleted from workspace
    foreach ($zipRel in $ZipEntriesMap.Keys) {
        if ($zipRel.StartsWith("src/") -or $zipRel.StartsWith("extensions/") -or $zipRel.StartsWith("bin/")) {
            if (-not $ExpectedSourceMap.ContainsKey($zipRel)) {
                throw "Stale file inside portable zip not present in workspace: $zipRel"
            }
        }
    }

    # Verify extensions/shared/content-overlay.js matches chromium and firefox-zen copies 100%
    $SharedOverlay = "extensions/shared/content-overlay.js"
    $ChromeOverlay = "extensions/chromium/content-overlay.js"
    $ZenOverlay = "extensions/firefox-zen/content-overlay.js"
    if ($ZipEntriesMap.ContainsKey($SharedOverlay) -and $ZipEntriesMap.ContainsKey($ChromeOverlay) -and $ZipEntriesMap.ContainsKey($ZenOverlay)) {
        $hShared = $ZipEntriesMap[$SharedOverlay].sha256
        $hChrome = $ZipEntriesMap[$ChromeOverlay].sha256
        $hZen = $ZipEntriesMap[$ZenOverlay].sha256
        if ($hShared -ne $hChrome -or $hShared -ne $hZen) {
            throw "Extension content-overlay.js SHA-256 drift inside portable zip! shared=$hShared chromium=$hChrome firefox-zen=$hZen"
        }
    }

    # 5. Extract bundled node/node.exe and execute -v to prove Node 24.x runtime validity
    $NodeEntry = $Zip.Entries | Where-Object { $_.FullName.Replace('\', '/') -eq ($PkgPrefix + "node/node.exe") } | Select-Object -First 1
    if ($null -eq $NodeEntry) {
        throw "Bundled node/node.exe missing from portable zip!"
    }
    $ExtractedNode = Join-Path $TempCheckDir "node.exe"
    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($NodeEntry, $ExtractedNode, $true)
    & icacls.exe $ExtractedNode /setintegritylevel Medium | Out-Null

    $RuntimeNodeVer = (& $ExtractedNode -v).Trim()
    if ($LASTEXITCODE -ne 0 -or $RuntimeNodeVer -notmatch '^v24\.(\d+)\.(\d+)' -or [int]$Matches[1] -lt 12) {
        throw "Bundled node.exe runtime verification failed! Expected patched Node 24.x (>= v24.12.0), got '$RuntimeNodeVer'"
    }
    if ($RuntimeNodeVer -ne $Manifest.nodeVersion) {
        throw "Bundled node.exe runtime version ($RuntimeNodeVer) != manifest nodeVersion ($($Manifest.nodeVersion))"
    }

    Write-Host "[Siphra Verify] PASS: Zip SHA-256 ($ActualZipSha256), $($ZipEntriesMap.Count) files 100% matched workspace & manifest, Node runtime $RuntimeNodeVer verified."
}
finally {
    $Zip.Dispose()
    Remove-Item -Path $TempCheckDir -Recurse -Force -ErrorAction SilentlyContinue
}
