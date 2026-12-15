// 桌面端本地接口的启动令牌、同源策略与设置落盘。
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:net'

const here = dirname(fileURLToPath(import.meta.url))
const webDir = join(here, '..')
const token = 'test-launch-token'

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
}

async function startServer(port, dataDir) {
  const child = spawn(process.execPath, [join(webDir, 'server.js')], {
    cwd: webDir,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: dataDir,
      APP_VERSION: '9.9.9',
      SONISLE_API_TOKEN: token,
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  })
  const base = `http://127.0.0.1:${port}`
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(base + '/api/health', { headers: { 'X-Sonisle-Token': token } })
      if (res.ok) return { child, base }
    } catch {
      /* server still starting */
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  child.kill()
  throw new Error('server did not start')
}

function stopServer(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null) return resolve()
    child.once('exit', resolve)
    child.kill()
  })
}

test('本地接口要求启动令牌，且不返回通配 CORS', async () => {
  const port = await freePort()
  const dataDir = mkdtempSync(join(tmpdir(), 'sonisle-auth-'))
  const { child, base } = await startServer(port, dataDir)
  try {
    const noToken = await fetch(base + '/api/health')
    assert.equal(noToken.status, 401)
    const withToken = await fetch(base + '/api/health', { headers: { 'X-Sonisle-Token': token } })
    assert.equal(withToken.status, 200)
    assert.equal(withToken.headers.get('access-control-allow-origin'), null)
    const crossOrigin = await fetch(base + '/api/settings', {
      headers: { 'X-Sonisle-Token': token, Origin: 'http://evil.example' },
    })
    assert.equal(crossOrigin.status, 403)
  } finally {
    await stopServer(child)
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('界面偏好写入 settings.json，服务重启后仍能读回', async () => {
  const port = await freePort()
  const dataDir = mkdtempSync(join(tmpdir(), 'sonisle-ui-prefs-'))
  let running = await startServer(port, dataDir)
  const ui = {
    quality: 'lossless',
    volume: 0.35,
    repeat: 'one',
    shuffle: true,
    likesTab: 'qq',
    skipUpdate: '9.9.9',
    lyricOffsets: { 'netease:123': -500 },
  }
  try {
    const save = await fetch(running.base + '/api/settings', {
      method: 'POST',
      headers: { 'X-Sonisle-Token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ cacheLimit: 800, autoSkip: true, ui }),
    })
    assert.equal(save.status, 200)
    const disk = JSON.parse(readFileSync(join(dataDir, 'settings.json'), 'utf8'))
    assert.deepEqual(disk.ui, ui)

    await stopServer(running.child)
    running = await startServer(port, dataDir)
    const got = await fetch(running.base + '/api/settings', {
      headers: { 'X-Sonisle-Token': token },
    })
    const body = await got.json()
    assert.deepEqual(body.ui, ui)
    assert.equal(body.cacheLimit, 800)
  } finally {
    await stopServer(running.child)
    rmSync(dataDir, { recursive: true, force: true })
  }
})
