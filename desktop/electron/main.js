// Sonisle 便携版主进程。
//
// 结构：本进程负责窗口与生命周期，网页与接口层由 desktop/web 里的
// server.js 提供，用 ELECTRON_RUN_AS_NODE 起在子进程里，
// 这样不必额外打包一份 Node。
const { app, BrowserWindow, dialog, shell, ipcMain, session } = require('electron')
const { spawn } = require('node:child_process')
const { scheduleSwap } = require('./update-swap.js')
const crypto = require('node:crypto')
const net = require('node:net')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')

const isPackaged = app.isPackaged
// 每次启动生成一个随机令牌，只交给本窗口的 preload 与内置服务。
// 本机其他网页拿不到它，不能借 CORS 读写账号数据。
const apiToken = crypto.randomBytes(24).toString('hex')

// 取到的上游网页所在目录。打包后放在 resources/web。
const webDir = isPackaged
  ? path.join(process.resourcesPath, 'web')
  : path.join(__dirname, '..', 'web')

/**
 * 便携版的数据目录。
 *
 * portable 目标会把程序解到临时目录再运行，此时 process.execPath 指向 temp，
 * 用它算目录会让数据每次散落在不同临时路径。electron-builder 会把
 * PORTABLE_EXECUTABLE_DIR 设为用户实际存放 exe 的目录，优先用它。
 */
function resolveDataDir() {
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR
  const candidates = []
  if (portableDir) candidates.push(path.join(portableDir, 'data'))
  // 开发运行（未打包）时用仓库内的目录，避免污染用户的 AppData。
  if (!isPackaged) candidates.push(path.join(__dirname, '..', '.devdata'))
  candidates.push(path.join(app.getPath('userData')))

  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true })
      // 真正写一次，确认目录可写（放在 Program Files 时会被拒）。
      const probe = path.join(dir, '.write-probe')
      fs.writeFileSync(probe, 'ok')
      fs.unlinkSync(probe)
      return dir
    } catch {
      // 换下一个候选
    }
  }
  // 全部失败时退回临时目录，至少能启动。
  const fallback = path.join(app.getPath('temp'), 'Sonisle')
  fs.mkdirSync(fallback, { recursive: true })
  return fallback
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
}

function waitForHealth(port, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  return new Promise((resolve, reject) => {
    const tick = () => {
      const req = http.get(
        {
          host: '127.0.0.1',
          port,
          path: '/api/health',
          timeout: 2000,
          headers: { 'X-Sonisle-Token': apiToken },
        },
        (res) => {
          res.resume()
          if (res.statusCode && res.statusCode < 500) return resolve()
          retry()
        }
      )
      req.on('timeout', () => { req.destroy(); retry() })
      req.on('error', retry)
    }
    const retry = () => {
      if (Date.now() > deadline) return reject(new Error('内置服务启动超时'))
      setTimeout(tick, 300)
    }
    tick()
  })
}

let serverProcess = null
let mainWindow = null
let quitting = false
let logStream = null
let logDir = null
// 退出时要用它定位待替换的更新文件。
let lastDataDir = null

const LOG_MAX_BYTES = 4 * 1024 * 1024

/**
 * 诊断日志落盘。
 *
 * 闪退或播放失败时用户只能口述现象，日志是唯一可核对的证据。
 * 超过上限时截断，避免长期运行把磁盘写满。
 */
function initLogging(dataDir) {
  try {
    logDir = path.join(dataDir, 'logs')
    fs.mkdirSync(logDir, { recursive: true })
    const file = path.join(logDir, 'sonisle-desktop.log')
    if (fs.existsSync(file) && fs.statSync(file).size > LOG_MAX_BYTES) {
      fs.renameSync(file, file + '.old')
    }
    logStream = fs.createWriteStream(file, { flags: 'a' })
    writeLog('=== session start ===')
    writeLog(`version=${app.getVersion()} packaged=${isPackaged}`)
    writeLog(`dataDir=${dataDir}`)
    writeLog(`exe=${process.execPath}`)
    writeLog(`portableDir=${process.env.PORTABLE_EXECUTABLE_DIR || '(none)'}`)
  } catch {
    logStream = null
  }
}

function writeLog(line) {
  if (!logStream) return
  try {
    logStream.write(`${new Date().toISOString()} ${line}\n`)
  } catch {
    /* 日志失败不能影响主流程 */
  }
}

function registerIpc() {
  ipcMain.handle('open-log-folder', async () => {
    if (!logDir) return { ok: false, error: '日志目录不可用' }
    const err = await shell.openPath(logDir)
    return err ? { ok: false, error: err } : { ok: true, path: logDir }
  })
  ipcMain.handle('app-version', () => app.getVersion())
  ipcMain.handle('api-token', () => apiToken)
  ipcMain.handle('restart-for-update', () => {
    if (!lastDataDir) return { ok: false, error: '数据目录不可用' }
    // 让 IPC 先返回，再走正常退出流程：before-quit 会安排替换脚本。
    setTimeout(() => app.quit(), 80)
    return { ok: true }
  })

  ipcMain.handle('open-data-folder', async () => {
    if (!lastDataDir) return { ok: false, error: '数据目录不可用' }
    const err = await shell.openPath(lastDataDir)
    return err ? { ok: false, error: err } : { ok: true, path: lastDataDir }
  })

  ipcMain.handle('clear-browser-cache', async () => {
    // 清 Chromium 的磁盘缓存（封面图、页面资源）。登录态在 cookie/storage 里，
    // clearCache 不会动它们，因此不会把用户登出。
    try {
      await session.defaultSession.clearCache()
      writeLog('browser cache cleared')
      return { ok: true }
    } catch (err) {
      writeLog(`clear cache failed: ${err && err.message}`)
      return { ok: false, error: String((err && err.message) || err) }
    }
  })
}

/**
 * 退出时替换正在运行的 exe。
 *
 * Windows 不允许覆盖运行中的程序，所以下载好的新版本先放在 updates/，
 * 这里起一个极小的批处理，等本进程退出后再覆盖并重新启动。
 */
let updateScheduled = false
function scheduleUpdateOnExit() {
  // before-quit 可能被多次触发（例如重复点击重启按钮）；只安排一次替换。
  if (updateScheduled) return
  updateScheduled = true
  try {
    // 真正要替换的是用户目录里的外层便携 exe，而不是 Sonisle-app 里的 Electron 主体。
    const target = resolveLauncherTarget()
    writeLog(`update: launcher target=${target}`)
    scheduleSwap({
      dataDir: lastDataDir,
      target,
      pid: process.pid,
      log: writeLog,
    })
  } catch (err) {
    writeLog(`update schedule failed: ${err && err.message}`)
  }
}

/**
 * 找到用户目录里的外层便携版 exe。
 *
 * 新引导器会通过 SONISLE_LAUNCHER_FILE 精确传入；从 3.9.5 及更早版本升级时
 * 还没有这个变量，只能按“与当前应用版本同名的 Sonisle-x.y.z.exe”优先匹配，
 * 再退回目录里唯一的 exe，避免把下载的便携包覆盖进 Sonisle-app。
 */
function resolveLauncherTarget() {
  const explicit = process.env.SONISLE_LAUNCHER_FILE
  if (explicit && fs.existsSync(explicit)) return explicit
  const root = process.env.PORTABLE_EXECUTABLE_DIR
  if (root) {
    try {
      const exes = fs
        .readdirSync(root)
        .filter((name) => /\.exe$/i.test(name))
        .map((name) => ({ name, path: path.join(root, name) }))
        .filter((entry) => {
          try {
            return fs.statSync(entry.path).isFile()
          } catch {
            return false
          }
        })
      const exact = exes.find(
        (entry) => entry.name.toLowerCase() === `sonisle-${app.getVersion()}.exe`.toLowerCase()
      )
      if (exact) return exact.path
      const tagged = exes.find((entry) => /^sonisle.*\.exe$/i.test(entry.name))
      if (tagged) return tagged.path
      if (exes.length === 1) return exes[0].path
    } catch {
      /* 目录不可读时退回旧逻辑 */
    }
  }
  return process.env.PORTABLE_EXECUTABLE_FILE || process.execPath
}

function startServer(port, dataDir) {
  const serverEntry = path.join(webDir, 'server.js')
  if (!fs.existsSync(serverEntry)) {
    throw new Error(`找不到内置服务: ${serverEntry}`)
  }
  serverProcess = spawn(process.execPath, [serverEntry], {
    cwd: webDir,
    env: {
      ...process.env,
      // 让 Electron 以纯 Node 身份运行这个脚本，复用自带运行时。
      ELECTRON_RUN_AS_NODE: '1',
      PORT: String(port),
      HOST: '127.0.0.1',
      SONISLE_API_TOKEN: apiToken,
      // 桌面内置服务允许显示并调用“下载桌面安装包 / 重启替换”。
      SONISLE_MODE: 'desktop',
      DATA_DIR: dataDir,
      // 让界面与 /api/health 报出的版本与手机端一致。
      APP_VERSION: app.getVersion(),
      NODE_ENV: 'production',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  serverProcess.stdout.on('data', (d) => {
    const text = String(d).trimEnd()
    process.stdout.write(`[server] ${text}\n`)
    writeLog(`[server] ${text}`)
  })
  serverProcess.stderr.on('data', (d) => {
    const text = String(d).trimEnd()
    process.stderr.write(`[server] ${text}\n`)
    writeLog(`[server:err] ${text}`)
  })
  serverProcess.on('exit', (code) => {
    serverProcess = null
    if (quitting) return
    dialog.showErrorBox('Sonisle 内置服务已退出', `退出码: ${code}`)
    app.quit()
  })
}

function stopServer() {
  if (!serverProcess) return
  try {
    serverProcess.kill()
  } catch {
    // 已退出
  }
  serverProcess = null
}

async function createWindow(port, dataDir) {
  const appBase = `http://127.0.0.1:${port}`
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#141821',
    title: 'Sonisle',
    autoHideMenuBar: true,
    webPreferences: {
      // 页面只与本地服务通信，不需要任何 Node 能力。
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      // 只通过 preload 暴露打开日志目录与取版本两个能力。
      preload: path.join(__dirname, 'preload.js'),
    },
  })

  mainWindow.on('closed', () => { mainWindow = null })

  // 渲染进程的报错同样要落盘，否则前端异常在日志里看不到。
  // Electron 各版本的事件参数形态不同（旧版是多个位置参数，新版是 details 对象），
  // 两种都兼容，避免升级后日志悄悄失效。
  mainWindow.webContents.on('console-message', (...args) => {
    const details = args[1]
    if (details && typeof details === 'object') {
      if ((details.level ?? 0) >= 2) {
        writeLog(
          `[renderer:${details.level}] ${details.message} (${details.sourceId}:${details.lineNumber})`
        )
      }
      return
    }
    const [, level, message, line, sourceId] = args
    if (typeof level === 'number' && level >= 2) {
      writeLog(`[renderer:${level}] ${message} (${sourceId}:${line})`)
    }
  })
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    writeLog(`[renderer gone] reason=${details.reason} exitCode=${details.exitCode}`)
  })

  // 外链一律交给系统浏览器，不在应用内开新窗口；只放行 http/https。
  const openExternalSafe = (rawUrl) => {
    try {
      const parsed = new URL(rawUrl)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return
      shell.openExternal(parsed.toString())
    } catch {
      /* 非法地址直接忽略 */
    }
  }
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafe(url)
    return { action: 'deny' }
  })

  // 页面只能留在自己的本地 origin；普通链接跳转也交给系统浏览器。
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (targetUrl === appBase || targetUrl.startsWith(appBase + '/') || targetUrl.startsWith(appBase + '#')) {
      return
    }
    event.preventDefault()
    openExternalSafe(targetUrl)
  })

  await mainWindow.loadURL(`${appBase}/`)
  mainWindow.webContents.on('did-fail-load', () => {
    dialog.showErrorBox('页面加载失败', `无法连接内置服务（端口 ${port}）`)
  })

  console.log(`[main] 数据目录: ${dataDir}`)
  return mainWindow
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  // 已在运行：让已有窗口获焦即可，不再开第二个服务。
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    try {
      const dataDir = resolveDataDir()
      lastDataDir = dataDir
      initLogging(dataDir)
      registerIpc()
      const port = await findFreePort()
      startServer(port, dataDir)
      await waitForHealth(port)
      await createWindow(port, dataDir)
    } catch (err) {
      dialog.showErrorBox('Sonisle 启动失败', String(err && err.message ? err.message : err))
      app.quit()
    }
  })

  app.on('before-quit', () => {
    quitting = true
    // 退出前安排替换已下载的新版本，避免覆盖正在运行的 exe。
    scheduleUpdateOnExit()
    writeLog('=== session end ===')
    stopServer()
  })
  app.on('window-all-closed', () => { app.quit() })
  app.on('will-quit', stopServer)
}
