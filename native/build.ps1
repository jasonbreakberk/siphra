param(
    # Opt-in: create a Desktop shortcut (Siphra.lnk) pointing at the project-root Siphra.exe.
    [switch]$DesktopShortcut
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjDir = Split-Path -Parent $ScriptDir
$Csproj = Join-Path $ScriptDir "Siphra.Desktop\Siphra.Desktop.csproj"
$OutDir = Join-Path $ScriptDir "out"
$BinDir = Join-Path $ProjDir "bin"
$RootExe = Join-Path $ProjDir "Siphra.exe"

Write-Host "[Siphra Build] Stopping running Siphra.exe if active..."
Stop-Process -Name "Siphra" -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 300

Write-Host "[Siphra Build] Publishing Siphra.exe (net8.0-windows win-x64)..."
if (Test-Path $OutDir) { Remove-Item -Path $OutDir -Recurse -Force -ErrorAction SilentlyContinue }
dotnet publish $Csproj -c Release -r win-x64 --no-restore -o $OutDir
if ($LASTEXITCODE -ne 0) {
    Write-Host "[Siphra Build] Offline restore fallback..."
    $OfflineCache = Join-Path $env:USERPROFILE ".nuget\packages"
    dotnet restore $Csproj --source $OfflineCache
    if ($LASTEXITCODE -ne 0) { throw "dotnet restore failed with exit code $LASTEXITCODE" }
    dotnet publish $Csproj -c Release -r win-x64 --no-restore -o $OutDir
    if ($LASTEXITCODE -ne 0) { throw "dotnet publish failed with exit code $LASTEXITCODE" }
}

$BuiltExe = Join-Path $OutDir "Siphra.exe"
if (-not (Test-Path $BuiltExe)) { throw "Publish output missing Siphra.exe: $BuiltExe" }

if (-not (Test-Path $BinDir)) { New-Item -ItemType Directory -Path $BinDir -Force | Out-Null }
Copy-Item -Path (Join-Path $OutDir "WebView2Loader.dll") -Destination (Join-Path $BinDir "WebView2Loader.dll") -Force
Copy-Item -Path $BuiltExe -Destination $RootExe -Force

if ($DesktopShortcut) {
    $DesktopDir = [Environment]::GetFolderPath("Desktop")
    if ($DesktopDir -and (Test-Path $DesktopDir)) {
        $wsh = New-Object -ComObject WScript.Shell
        $lnk = $wsh.CreateShortcut((Join-Path $DesktopDir "Siphra.lnk"))
        $lnk.TargetPath = $RootExe
        $lnk.WorkingDirectory = $ProjDir
        $lnk.IconLocation = "$RootExe,0"
        $lnk.Description = "Siphra Indirme Yoneticisi"
        $lnk.Save()
        Write-Host "[Siphra Build] Desktop shortcut created: $DesktopDir\Siphra.lnk"
    }
}

# The vault may inherit Low Mandatory Integrity Level (S-1-16-4096).
# Raise binaries to Medium so Downloads writes and yt-dlp temp extraction never fail with EPERM.
Write-Host "[Siphra Build] Applying Medium Mandatory Integrity Level via icacls..."
$Targets = @($RootExe)
if (Test-Path $BinDir) {
    Get-ChildItem -Path $BinDir -File | ForEach-Object { $Targets += $_.FullName }
}
foreach ($Target in ($Targets | Select-Object -Unique)) {
    if (Test-Path $Target) {
        & icacls.exe $Target /setintegritylevel Medium | Out-Null
    }
}

Write-Host "[Siphra Build] Done:"
Get-Item $RootExe | Select-Object FullName, Length, LastWriteTime
