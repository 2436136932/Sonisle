#!/usr/bin/env pwsh
# 修改版本号。写入仓库根目录的 version.json，Android 与桌面端都从这里读。
#
# 用法：
#   ./tools/set_version.ps1 -Name 3.9.0 -Code 40
#   ./tools/set_version.ps1 -Name 3.9.0          # 只改名字，code 自动 +1
#   ./tools/set_version.ps1 -Show                # 只打印当前版本
param(
    [string]$Name,
    [int]$Code = 0,
    [switch]$Show
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$file = Join-Path $root 'version.json'

if (-not (Test-Path $file)) { throw "找不到 $file" }
$current = Get-Content $file -Raw | ConvertFrom-Json

if ($Show -or [string]::IsNullOrWhiteSpace($Name)) {
    "versionName = $($current.versionName)"
    "versionCode = $($current.versionCode)"
    return
}

# 严格三段式，发布 tag 依赖这个格式。
if ($Name -notmatch '^\d+\.\d+\.\d+$') {
    throw "版本号必须是 x.y.z（收到 '$Name'）"
}

$nextCode = if ($Code -gt 0) { $Code } else { [int]$current.versionCode + 1 }

$json = [ordered]@{
    versionCode = $nextCode
    versionName = $Name
}
$text = ($json | ConvertTo-Json) -replace "`r`n", "`n"
# 无 BOM 的 UTF-8，Gradle 与 Node 都能直接读。
[IO.File]::WriteAllText($file, $text + "`n", [Text.UTF8Encoding]::new($false))

"已更新: versionName = $Name, versionCode = $nextCode"
