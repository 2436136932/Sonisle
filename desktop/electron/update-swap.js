// 退出后替换正在运行的 exe。
//
// Windows 不允许覆盖运行中的程序，所以下载好的新版本先放到 updates/，
// 等本进程退出后再由一个极小的批处理完成覆盖并重新启动。
// 单独放在这里是为了能对生成的脚本做测试——真正去覆盖运行中的 exe 无法在测试里做。
//
// 注意：主进程是 CommonJS，这个文件必须用 module.exports，
// 写成 ESM 会被 require 拒绝加载。
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const { existsSync, readFileSync, statSync, writeFileSync } = require('node:fs')
const { dirname, join } = require('node:path')

/**
 * 生成替换脚本。
 *
 * 顺序很关键：
 * 1. 轮询自己的 PID，直到进程真的消失（否则 copy 会因文件被占用失败）
 * 2. 覆盖目标 exe
 * 3. 清理新文件与 pending.json
 * 4. 重新启动新版本
 * 5. 删除脚本自身
 */
function buildSwapScript({ pid, from, to, pendingFile }) {
  const staged = to + '.new'
  return [
    '@echo off',
    'chcp 65001 >nul',
    ':wait',
    `tasklist /FI "PID eq ${pid}" 2>nul | find "${pid}" >nul`,
    'if not errorlevel 1 (',
    '  timeout /t 1 /nobreak >nul',
    '  goto wait',
    ')',
    // 先复制到同目录的新文件，再替换目标；复制失败时旧 exe 仍然完整。
    `copy /Y "${from}" "${staged}" >nul`,
    'if errorlevel 1 goto failed',
    `move /Y "${staged}" "${to}" >nul`,
    'if errorlevel 1 goto failed',
    `del "${from}" >nul 2>nul`,
    `if exist "${pendingFile}" del "${pendingFile}" >nul 2>nul`,
    `start "" "${to}"`,
    'goto cleanup',
    ':failed',
    `del "${staged}" >nul 2>nul`,
    `start "" "${to}"`,
    ':cleanup',
    'del "%~f0" >nul 2>nul',
    '',
  ].join('\r\n')
}

/** 读取服务端写下的待替换信息。不存在或无效时返回 null。 */
function readPending(dataDir) {
  if (!dataDir) return null
  const pendingFile = join(dataDir, 'updates', 'pending.json')
  if (!existsSync(pendingFile)) return null
  try {
    // 同样去掉 BOM，避免外部工具写出的 JSON 解析失败。
    const pending = JSON.parse(readFileSync(pendingFile, 'utf8').replace(/^\uFEFF/, ''))
    if (!pending || !pending.path || !existsSync(pending.path)) return null
    // 下载时记录的哈希与大小；有记录就再核对一次，防止文件在等待退出期间损坏。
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
  if (!pending) return null
  if (!target) {
    log('update: 找不到目标 exe，跳过替换')
    return null
  }
  const script = join(dirname(pending.path), 'apply-update.cmd')
  const body = buildSwapScript({
    pid,
    from: pending.path,
    to: target,
    pendingFile: pending.pendingFile,
  })
  writeFileSync(script, body, 'utf8')
  log(`update: 已安排退出后替换 ${pending.path} -> ${target}`)
  try {
    const child = spawn(script, [], { detached: true, stdio: 'ignore', windowsHide: true })
    child.unref()
  } catch (err) {
    log(`update: 启动替换脚本失败 ${err && err.message}`)
    return null
  }
  return script
}

module.exports = { buildSwapScript, readPending, scheduleSwap }
