// 退出后替换 exe 的脚本生成。
//
// 真正覆盖运行中的程序无法在测试里做，所以这里验证生成的脚本内容：
// 顺序错了（先 copy 再等进程退出）会导致覆盖失败，是最容易出问题的地方。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

// 被测模块是 CommonJS（主进程要用 require 加载它），这里按 CJS 引入。
const require = createRequire(import.meta.url)
const { buildSwapScript, readPending } = require('../electron/update-swap.js')

test('脚本先等待进程退出再覆盖', () => {
  const s = buildSwapScript({ pid: 1234, from: 'C:\\a\\new.exe', to: 'C:\\b\\old.exe', pendingFile: 'C:\\b\\pending.json' })
  const waitIdx = s.indexOf(':wait')
  const copyIdx = s.indexOf('copy /Y')
  assert.ok(waitIdx >= 0 && copyIdx > waitIdx, 'copy 必须出现在等待之后')
  assert.ok(s.includes('PID eq 1234'), '必须用真实 PID 判断是否退出')
  assert.ok(s.includes('goto wait'), '未退出时要回到等待')
})

test('脚本覆盖后清理并重启新版本', () => {
  const s = buildSwapScript({ pid: 7, from: 'C:\\x\\n.exe', to: 'C:\\y\\o.exe', pendingFile: 'C:\\y\\p.json' })
  const copy = s.indexOf('copy /Y "C:\\x\\n.exe" "C:\\y\\o.exe.new"')
  const move = s.indexOf('move /Y "C:\\y\\o.exe.new" "C:\\y\\o.exe"')
  const delNew = s.indexOf('del "C:\\x\\n.exe"')
  const delPending = s.indexOf('if exist "C:\\y\\p.json" del')
  const start = s.indexOf('start "" "C:\\y\\o.exe"')
  assert.ok(copy >= 0 && move > copy && delNew > move && delPending > delNew && start > delPending,
    '顺序必须是 复制到临时文件→替换→清理→重启')
})

test('路径含空格时仍被引号包住', () => {
  const s = buildSwapScript({
    pid: 1,
    from: 'C:\\Program Files\\Sonisle\\new.exe',
    to: 'C:\\Program Files\\Sonisle\\Sonisle.exe',
    pendingFile: 'C:\\Program Files\\Sonisle\\pending.json',
  })
  assert.ok(s.includes('"C:\\Program Files\\Sonisle\\new.exe"'))
  assert.ok(s.includes('"C:\\Program Files\\Sonisle\\Sonisle.exe"'))
})

test('脚本自删除放在最后', () => {
  const s = buildSwapScript({ pid: 5, from: 'a', to: 'b', pendingFile: 'c' })
  const selfDel = s.lastIndexOf('del "%~f0"')
  assert.ok(selfDel > s.indexOf('start ""'), '自删除必须是最后一步，否则后续命令不会执行')
})

test('pending.json 缺失或无效时视为无更新', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sonisle-pending-'))
  try {
    assert.equal(readPending(dir), null, '没有 pending.json 时返回 null')

    const updates = join(dir, 'updates')
    mkdirSync(updates, { recursive: true })
    writeFileSync(join(updates, 'pending.json'), '{bad json', 'utf8')
    assert.equal(readPending(dir), null, '内容损坏时返回 null')

    writeFileSync(join(updates, 'pending.json'), JSON.stringify({ path: join(dir, 'missing.exe') }), 'utf8')
    assert.equal(readPending(dir), null, '指向的文件不存在时返回 null')

    const real = join(dir, 'real.exe')
    writeFileSync(real, 'x')
    writeFileSync(join(updates, 'pending.json'), JSON.stringify({ path: real, version: '9.9.9' }), 'utf8')
    const got = readPending(dir)
    assert.ok(got && got.path === real && got.version === '9.9.9')

    const digest = createHash('sha256').update('x').digest('hex')
    writeFileSync(join(updates, 'pending.json'), JSON.stringify({ path: real, version: '9.9.9', sha256: digest, bytes: 1 }), 'utf8')
    assert.ok(readPending(dir), '哈希和大小都对时接受')
    writeFileSync(join(updates, 'pending.json'), JSON.stringify({ path: real, version: '9.9.9', sha256: '0'.repeat(64), bytes: 1 }), 'utf8')
    assert.equal(readPending(dir), null, '哈希不符时拒绝替换')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
