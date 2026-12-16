// 退出后替换便携版外层 exe 的脚本生成。
//
// 真正覆盖运行中的程序不适合在普通单测里做，所以这里验证脚本内容：
// 纯 ASCII、CRLF、路径经参数传入、30 秒超时、复制/替换各重试 3 次、
// 失败保留新包且不重启。真实替换已用带中文、空格、括号的路径单独验证过。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { buildSwapScript, readPending } = require('../electron/update-swap.js')

test('脚本正文只包含 ASCII 字符并使用 CRLF', () => {
  const s = buildSwapScript()
  assert.ok([...s].every((ch) => ch.charCodeAt(0) < 128), '批处理正文必须是纯 ASCII')
  assert.ok(s.includes('\r\n'), '必须使用 Windows 换行')
  assert.equal(s.replace(/\r\n/g, '').includes('\n'), false, '不能出现单独的 LF')
})

test('路径通过 %1..%5 参数传入，不写进脚本正文', () => {
  const s = buildSwapScript()
  for (const marker of ['%~1', '%~2', '%~3', '%~4', '%~5']) {
    assert.ok(s.includes(marker), `缺少参数 ${marker}`)
  }
  assert.equal(s.includes('C:\\'), false)
})

test('脚本先等待旧进程退出再进入复制阶段，最多等 30 秒', () => {
  const s = buildSwapScript()
  const waitIdx = s.indexOf('WaitForExit(30000)')
  const copyIdx = s.indexOf(':copy\r\n')
  assert.ok(waitIdx >= 0 && copyIdx > waitIdx, '复制必须出现在等待之后')
  assert.ok(s.includes('Get-Process -Id %PID%'), '必须用传入的 PID 等待旧进程退出')
  assert.ok(s.includes('if errorlevel 1 goto timeout'), '等待超时需要跳转到超时分支')
})

test('复制与替换各重试 3 次，并先写 .new 再替换', () => {
  const s = buildSwapScript()
  const copy = s.indexOf('copy /Y "%FROM%" "%STAGED%"')
  const move = s.indexOf('move /Y "%STAGED%" "%TO%"')
  assert.ok(copy >= 0 && move > s.indexOf(':move'), '必须先复制到临时文件再替换')
  assert.ok(s.includes('if %TRY% GEQ 3 goto copy_failed'), '复制失败重试 3 次')
  assert.ok(s.includes('if %MTRY% GEQ 3 goto move_failed'), '替换失败重试 3 次')
})

test('成功后清理新包与 pending 并重启；失败时不重启', () => {
  const s = buildSwapScript()
  const success = s.slice(s.indexOf(':success'))
  assert.ok(success.includes('del "%FROM%"'))
  assert.ok(success.includes('del "%PENDING%"'))
  assert.ok(success.includes('start "" /D "%~dp2" "%~2"'))
  const failurePart = s.slice(s.indexOf(':timeout'), s.indexOf(':success'))
  assert.equal(failurePart.includes('start '), false, '失败分支不能重启程序')
  assert.ok(failurePart.includes('>>"%LOG%" echo'), '失败信息写入日志')
  assert.equal(failurePart.includes('del "%FROM%"'), false, '失败时保留新安装包')
  assert.equal(failurePart.includes('del "%PENDING%"'), false, '失败时保留 pending 记录')
})

test('脚本最后删除自身', () => {
  const s = buildSwapScript()
  const selfDel = s.lastIndexOf('del "%~f0"')
  assert.ok(selfDel > s.indexOf('start ""'), '自删除必须是最后一步')
})

test('pending.json 缺失、损坏或哈希不符时视为无更新', () => {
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
    writeFileSync(
      join(updates, 'pending.json'),
      JSON.stringify({ path: real, version: '9.9.9', sha256: digest, bytes: 1 }),
      'utf8'
    )
    assert.ok(readPending(dir), '哈希和大小都对时接受')
    writeFileSync(
      join(updates, 'pending.json'),
      JSON.stringify({ path: real, version: '9.9.9', sha256: '0'.repeat(64), bytes: 1 }),
      'utf8'
    )
    assert.equal(readPending(dir), null, '哈希不符时拒绝替换')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
