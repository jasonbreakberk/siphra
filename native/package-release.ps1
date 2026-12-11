param(
    [switch]$SkipBuild,
    [switch]$SkipVerify,
    [string]$OutZip = ""
)

# Thin wrapper kept for backwards compatibility.
# The single source of truth for the portable release is scripts/package-portable.ps1.
$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjDir = Split-Path -Parent $ScriptDir
$Packager = Join-Path $ProjDir "scripts\package-portable.ps1"

$fwd = @()
if ($SkipBuild) { $fwd += "-SkipBuild" }
if ($SkipVerify) { $fwd += "-SkipVerify" }
if (-not [string]::IsNullOrWhiteSpace($OutZip)) { $fwd += @("-OutZip", $OutZip) }

& powershell -NoProfile -ExecutionPolicy Bypass -File $Packager @fwd
exit $LASTEXITCODE
