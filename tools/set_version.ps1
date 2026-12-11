# Update the shared version file read by both the Android and desktop builds.
#
# Messages are ASCII on purpose: this file was previously stored as UTF-8
# without BOM containing Chinese text, and PowerShell parsed it as ANSI,
# which broke every string literal in the script.
#
#   .\tools\set_version.ps1 -Name 3.9.0 -Code 40
#   .\tools\set_version.ps1 -Show
[CmdletBinding()]
param(
    [string]$Name,
    [int]$Code = 0,
    [switch]$Show
)

$ErrorActionPreference = 'Stop'
$file = Join-Path (Split-Path -Parent $PSScriptRoot) 'version.json'

if ($Show -or -not $Name) {
    if (Test-Path $file) { Get-Content -Raw $file } else { Write-Error "missing $file" }
    return
}

if ($Name -notmatch '^\d+\.\d+\.\d+$') {
    throw "version must look like 1.2.3, got: $Name"
}
if ($PSBoundParameters.ContainsKey('Code') -and $Code -lt 1) {
    throw "code must be a positive integer"
}

$current = $null
if (Test-Path $file) {
    $current = Get-Content -Raw $file | ConvertFrom-Json
}

$nextCode = $Code
if (-not $PSBoundParameters.ContainsKey('Code')) {
    $nextCode = if ($current) { [int]$current.versionCode + 1 } else { 1 }
}

$json = [ordered]@{ versionCode = $nextCode; versionName = $Name } | ConvertTo-Json
$text = ($json -replace "`r`n", "`n")

# UTF-8 without BOM: both Gradle and Node read it directly.
[IO.File]::WriteAllText($file, $text + "`n", [Text.UTF8Encoding]::new($false))
Write-Output "updated: versionName=$Name versionCode=$nextCode"
