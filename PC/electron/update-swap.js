// 退出后替换正在运行的便携版外层 exe。
//
// Windows 不允许覆盖运行中的程序，所以下载好的新版本先放到 data/updates/，
// 等本进程退出后再由一个极小的批处理完成覆盖并重新启动便携版 exe。
// 批处理正文保持纯 ASCII，所有路径通过启动参数传入，避免中文路径和特殊字符
// 在不同代码页下被 cmd 误读。
//
// 注意：主进程是 CommonJS，这个文件必须用 module.exports，
// 写成 ESM 会被 require 拒绝加载。
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} = require('node:fs')
const { dirname, join } = require('node:path')

/**
 * 生成纯 ASCII 的替换脚本。
 *
 * 参数依次为：
 *   %1 新 exe 路径（data/updates 下，校验通过）
 *   %2 目标便携 exe 路径（用户目录里的外层 exe）
 *   %3 pending.json 路径
 *   %4 启动替换脚本时的进程 PID
 *   %5 失败日志路径（data/logs/update-error.log）
 *
 * 顺序很关键：
 * 1. 轮询 PID，最多等 30 秒，确认 Electron 进程已经退出；
 * 2. 复制到目标同目录的 .new 文件，失败重试 3 次；
 * 3. 用 .new 替换目标，失败同样重试 3 次；
 * 4. 成功后清理新包与 pending，并重启新版本；
 * 5. 任一步失败都保留新包和 pending、不重启，失败原因写入日志，旧版本继续可用。
 */
function buildSwapScript() {
  return [
    '@echo off',
    'setlocal EnableExtensions DisableDelayedExpansion',
    'chcp 65001 >nul',
    'set "FROM=%~1"',
    'set "TO=%~2"',
    'set "PENDING=%~3"',
    'set "PID=%~4"',
    'set "LOG=%~5"',
    'set "STAGED=%TO%.new"',
    'if not exist "%~dp5" mkdir "%~dp5" >nul 2>nul',
    // 在无控制台的 detached 进程里 tasklist 输出会为空；改用 PowerShell 的
    // WaitForExit(30000) 等待旧进程退出，进程不存在或已退出都直接进入复制阶段。
    'set "PS=%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"',
    '"%PS%" -NoProfile -NonInteractive -Command "$p = Get-Process -Id %PID% -ErrorAction SilentlyContinue; if ($p) { $null = $p.WaitForExit(30000); if (-not $p.HasExited) { exit 1 } }; exit 0"',
    'if errorlevel 1 goto timeout',
    'goto copy',
    ':copy',
    'set "TRY=0"',
    ':copy_loop',
    'set /a TRY+=1',
    'copy /Y "%FROM%" "%STAGED%" >nul 2>nul',
    'if not errorlevel 1 goto move',
    'if %TRY% GEQ 3 goto copy_failed',
    'ping -n 2 127.0.0.1 >nul',
    'goto copy_loop',
    ':move',
    'set "MTRY=0"',
    ':move_loop',
    'set /a MTRY+=1',
    'move /Y "%STAGED%" "%TO%" >nul 2>nul',
    'if not errorlevel 1 goto success',
    'if %MTRY% GEQ 3 goto move_failed',
    'ping -n 2 127.0.0.1 >nul',
    'goto move_loop',
    ':timeout',
    '>>"%LOG%" echo [%DATE% %TIME%] update failed: old process did not exit within 30s',
    'goto fail_no_staged',
    ':copy_failed',
    '>>"%LOG%" echo [%DATE% %TIME%] update failed: copy failed after 3 attempts; old version kept',
    'goto fail_no_staged',
    ':move_failed',
    '>>"%LOG%" echo [%DATE% %TIME%] update failed: replace failed after 3 attempts; old version kept',
    'del "%STAGED%" >nul 2>nul',
    'exit /b 1',
    ':fail_no_staged',
    'del "%STAGED%" >nul 2>nul',
    'exit /b 1',
    ':success',
    'del "%FROM%" >nul 2>nul',
    'del "%PENDING%" >nul 2>nul',
    'del "%LOG%" >nul 2>nul',
    'start "" /D "%~dp2" "%~2"',
    'del "%~f0" >nul 2>nul',
    '',
  ].join('\r\n')
}

/** 读取服务端写下的待替换信息；文件缺失、大小或哈希不符时返回 null。 */
function readPending(dataDir) {
  if (!dataDir) return null
  const pendingFile = join(dataDir, 'updates', 'pending.json')
  if (!existsSync(pendingFile)) return null
  try {
    const pending = JSON.parse(readFileSync(pendingFile, 'utf8').replace(/^\uFEFF/, ''))
    if (!pending || !pending.path || !existsSync(pending.path)) return null
    if (pending.bytes && statSync(pending.path).size !== Number(pending.bytes)) return null
    if (pending.sha256) {
      const digest = createHash('sha256').update(readFileSync(pending.path)).digest('hex')
      if (digest.toLowerCase() !== String(pending.sha256).toLowerCase()) return null
    }
    return { ...pending, pendingFile }
  } catch {
    return null
  }
}

/**
 * 安排退出后替换。返回脚本路径；没有待替换项或失败时返回 null。
 * 调用方负责在 before-quit 里执行。
 */
function scheduleSwap({ dataDir, target, pid, log = () => {} }) {
  const pending = readPending(dataDir)
  if (!pending) {
    log('update: 没有可用的待替换安装包')
    return null
  }
  if (!target || !existsSync(target)) {
    log(`update: 找不到目标 exe（${target || '空'}），跳过替换`)
    return null
  }
  const script = join(dirname(pending.path), 'apply-update.cmd')
  const errorLog = join(dataDir, 'logs', 'update-error.log')
  try {
    mkdirSync(dirname(errorLog), { recursive: true })
    unlinkSync(errorLog)
  } catch {
    /* 失败日志不存在或清理失败都不影响替换 */
  }
  writeFileSync(script, buildSwapScript(), 'ascii')
  log(`update: 已安排退出后替换 ${pending.path} -> ${target}`)
  try {
    const comspec = process.env.ComSpec || 'cmd.exe'
    const child = spawn(
      comspec,
      ['/d', '/s', '/c', 'call', script, pending.path, target, pending.pendingFile, String(pid), errorLog],
      { detached: true, stdio: 'ignore', windowsHide: true }
    )
    child.unref()
  } catch (err) {
    log(`update: 启动替换脚本失败 ${err && err.message}`)
    return null
  }
  return script
}

module.exports = { buildSwapScript, readPending, scheduleSwap }
