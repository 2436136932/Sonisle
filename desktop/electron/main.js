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
const https = require('node:https')
const path = require('node:path')
const {
  QQ_GATEWAY,
  platformLoginOptions,
  cookieJarFromElectron,
  cookieHeader,
  loginCookiesReady,
  extractQqAuthCode,
  buildQqExchangePayload,
  parseQqLoginResponse,
  parseSetCookie,
} = require('./platform-login.js')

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
let currentServerPort = 0
let platformLoginWindow = null
const touchEmulationReady = new WeakSet()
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

/**
 * 调本机内置服务的 JSON 接口。
 *
 * 登录 Cookie 只从主进程直接写入内置服务，不经过渲染页，也不写日志。
 */
function postLocalJson(pathname, payload) {
  return new Promise((resolve, reject) => {
    if (!currentServerPort) {
      reject(new Error('内置服务尚未就绪'))
      return
    }
    const body = Buffer.from(JSON.stringify(payload || {}), 'utf8')
    const req = http.request(
      {
        host: '127.0.0.1',
        port: currentServerPort,
        path: pathname,
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'Content-Length': body.length,
          'X-Sonisle-Token': apiToken,
        },
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          let parsed = null
          try {
            parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          } catch {
            /* 下面统一报错 */
          }
          if (res.statusCode >= 400 || !parsed) {
            reject(
              new Error(
                (parsed && (parsed.error || parsed.message)) ||
                  `内置服务返回 HTTP ${res.statusCode}`
              )
            )
            return
          }
          resolve(parsed)
        })
      }
    )
    req.setTimeout(20000, () => req.destroy(new Error('内置服务响应超时')))
    req.on('error', reject)
    req.end(body)
  })
}

function exchangeQqLoginCode(code, cookie) {
  return new Promise((resolve) => {
    const body = buildQqExchangePayload(code)
    const req = https.request(
      QQ_GATEWAY,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          Referer: 'https://y.qq.com/',
          Origin: 'https://y.qq.com',
          Cookie: cookie || '',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
            '(KHTML, like Gecko) Chrome/130.0.6723.191 Safari/537.36',
        },
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          const setCookies = res.headers['set-cookie'] || []
          resolve({ statusCode: res.statusCode || 0, text, setCookies })
        })
      }
    )
    req.setTimeout(20000, () => req.destroy(new Error('QQ 票据换取超时')))
    req.on('error', (err) => {
      writeLog(`qq code exchange failed: ${err && err.message ? err.message : err}`)
      resolve({ statusCode: 0, text: '', setCookies: [] })
    })
    req.end(body)
  })
}

async function applyQqSetCookies(ses, lines) {
  for (const line of lines || []) {
    const details = parseSetCookie(line, 'y.qq.com')
    if (!details) continue
    try {
      await ses.cookies.set(details)
    } catch (err) {
      writeLog(`qq set-cookie apply failed: ${err && err.message ? err.message : err}`)
    }
  }
}

/**
 * 给登录窗口开启触摸模拟。
 *
 * 网易云手机 H5 的滑块/拼图人机验证只监听 touchstart / touchmove / touchend；
 * Electron 窗口默认只产生鼠标事件，所以按住拖动没有反应。通过 DevTools
 * 协议在鼠标输入时同步生成触摸事件，同时保留正常鼠标点击。
 */
async function enableTouchEmulation(contents) {
  if (contents.isDestroyed() || touchEmulationReady.has(contents)) return
  try {
    if (!contents.debugger.isAttached()) contents.debugger.attach('1.3')
    await contents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', {
      enabled: true,
      maxTouchPoints: 1,
    })
    await contents.debugger.sendCommand('Emulation.setEmitTouchEventsForMouse', {
      enabled: true,
      configuration: 'desktop',
    })
    touchEmulationReady.add(contents)
    writeLog('platform login: touch emulation enabled')
  } catch (err) {
    writeLog(`platform login: touch emulation failed: ${err && err.message ? err.message : err}`)
  }
}

/**
 * 在独立登录窗口中打开平台官方登录页。
 *
 * 网易云：手机 H5（官方页面自己处理扫码 / 手机号验证码 / 密码），默认手机 UA。
 * QQ 音乐：QQ 互联 OAuth，登录后拦截回调 code，换票并把响应 Cookie 写回 session。
 * 登录窗口使用独立内存分区，每次打开前清空，成功后自动关闭并导入主服务。
 */
async function openPlatformLogin(platform) {
  let options
  try {
    options = platformLoginOptions(platform, process.versions.chrome)
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) }
  }

  const partition = `sonisle-login-${platform}`
  const ses = session.fromPartition(partition)
  try {
    await ses.clearStorageData()
    await ses.clearCache()
  } catch (err) {
    writeLog(`platform login clear storage failed: ${err && err.message ? err.message : err}`)
  }
  try {
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  } catch {
    /* 老版本 Electron 没有这个钩子也不影响登录 */
  }

  const win = new BrowserWindow({
    parent: mainWindow || undefined,
    modal: Boolean(mainWindow),
    show: false,
    width: options.width,
    height: options.height,
    minWidth: options.minWidth,
    minHeight: options.minHeight,
    backgroundColor: '#ffffff',
    title: options.title,
    autoHideMenuBar: true,
    webPreferences: {
      partition,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  })
  platformLoginWindow = win
  try {
    win.removeMenu()
  } catch {
    /* 无菜单时忽略 */
  }
  win.webContents.setUserAgent(options.userAgent)
  writeLog(`platform login open: platform=${platform}`)

  return new Promise((resolve) => {
    let finished = false
    let finalizing = false
    let codeHandled = false
    let pollTimer = null
    let timeoutTimer = null

    const cleanup = () => {
      if (pollTimer) clearInterval(pollTimer)
      if (timeoutTimer) clearTimeout(timeoutTimer)
      pollTimer = null
      timeoutTimer = null
      if (platformLoginWindow === win) platformLoginWindow = null
    }
    const finish = (result) => {
      if (finished) return
      finished = true
      cleanup()
      const error = result && result.error ? `: ${String(result.error).slice(0, 160)}` : ''
      writeLog(`platform login finish: platform=${platform} ok=${Boolean(result && result.ok)}${error}`)
      resolve(result)
      if (!win.isDestroyed()) {
        try {
          win.close()
        } catch {
          /* ignore */
        }
      }
    }

    const finalize = async (jar) => {
      if (finalizing || finished) return
      finalizing = true
      try {
        const result = await postLocalJson(options.importPath, {
          cookie: cookieHeader(jar),
          replace: true,
        })
        if (result && result.ok) {
          finish({ ok: true, profile: result.profile || null })
        } else {
          finish({
            ok: false,
            error: (result && (result.error || result.message)) || '登录 Cookie 校验失败',
          })
        }
      } catch (err) {
        finish({ ok: false, error: String((err && err.message) || err) })
      }
    }

    const checkCookies = async () => {
      if (finished || finalizing) return
      let cookies = []
      try {
        cookies = await ses.cookies.get({})
      } catch {
        return
      }
      const jar = cookieJarFromElectron(cookies)
      if (loginCookiesReady(platform, jar)) await finalize(jar)
    }

    const handleQqCode = async (rawUrl) => {
      if (platform !== 'qq' || finished || codeHandled) return
      const code = extractQqAuthCode(rawUrl)
      if (!code) return
      codeHandled = true
      writeLog('platform login qq auth code captured')
      let authJar = {}
      try {
        authJar = cookieJarFromElectron(await ses.cookies.get({}))
      } catch {
        /* 继续用空 Cookie 尝试，失败会走页面自身换票兜底 */
      }
      authJar.login_type = '1'
      const exchanged = await exchangeQqLoginCode(code, cookieHeader(authJar))
      const parsed = parseQqLoginResponse(exchanged.text, exchanged.statusCode)
      if (parsed.ok) {
        await applyQqSetCookies(ses, exchanged.setCookies)
        const merged = Object.assign({}, authJar, parsed.cookies)
        if (loginCookiesReady('qq', merged)) {
          await finalize(merged)
          return
        }
      }
      writeLog(
        `platform login qq exchange failed: status=${exchanged.statusCode} ` +
          `code=${parsed.code} message=${parsed.error || 'unknown'}`
      )
      // 别抢在官方回调页自己的换票脚本之前关闭窗口：等 2.5 秒让页面
      // 把可能已下发的 Cookie 落盘，再检查一次。
      setTimeout(async () => {
        if (finished || finalizing) return
        await checkCookies()
        if (!finished && !finalizing) {
          finish({
            ok: false,
            error:
              'QQ 登录凭据换取失败' +
              (parsed.code ? `（${parsed.code}）` : '') +
              '，请重试',
          })
        }
      }, 2500)
      return
    }

    const watchWebContents = (contents) => {
      contents.setUserAgent(options.userAgent)
      // 必须等导航真正开始、renderer target 可用后再开触摸模拟；
      // 在 loadURL 之前 await debugger 命令会一直等不到 target，窗口不会显示。
      contents.on('did-start-navigation', (_event, _url, _isInPlace, isMainFrame) => {
        if (platform === 'netease' && isMainFrame) enableTouchEmulation(contents)
      })
      contents.on('will-navigate', (event, url) => {
        try {
          const protocol = new URL(url).protocol
          if (protocol !== 'http:' && protocol !== 'https:' && protocol !== 'about:') {
            event.preventDefault()
            return
          }
        } catch {
          return
        }
        if (platform === 'qq') handleQqCode(url)
      })
      contents.on('will-redirect', (_event, url) => {
        if (platform === 'qq') handleQqCode(url)
      })
      contents.on('did-navigate', (_event, url) => {
        if (platform === 'qq') handleQqCode(url)
      })
      contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
        if (isMainFrame && platform === 'qq') handleQqCode(url)
      })
      contents.on('did-finish-load', () => {
        if (platform === 'netease') enableTouchEmulation(contents)
        if (platform === 'qq') handleQqCode(contents.getURL())
      })
    }

    watchWebContents(win.webContents)
    win.webContents.setWindowOpenHandler(({ url }) => {
      try {
        const protocol = new URL(url).protocol
        if (protocol !== 'http:' && protocol !== 'https:') return { action: 'deny' }
      } catch {
        return { action: 'deny' }
      }
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          parent: win,
          modal: false,
          autoHideMenuBar: true,
          width: Math.min(640, options.width),
          height: Math.min(760, options.height),
          title: options.title,
          webPreferences: {
            session: ses,
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
          },
        },
      }
    })
    win.webContents.on('did-create-window', (child) => {
      try {
        child.removeMenu()
      } catch {
        /* ignore */
      }
      watchWebContents(child.webContents)
    })
    win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
      if (!finished && isMainFrame && errorCode !== -3) {
        writeLog(`platform login load failed: code=${errorCode} desc=${errorDescription}`)
      }
    })
    win.once('ready-to-show', () => {
      if (!finished && !win.isDestroyed()) win.show()
    })
    win.on('closed', () => {
      if (!finished) {
        finished = true
        cleanup()
        writeLog(`platform login cancelled: platform=${platform}`)
        resolve({ ok: false, error: '已取消登录' })
      }
    })

    pollTimer = setInterval(checkCookies, 1200)
    timeoutTimer = setTimeout(() => {
      finish({ ok: false, error: '登录超时，请重试' })
    }, 10 * 60 * 1000)
    win.loadURL(options.url).catch((err) => {
      if (!finished) {
        finish({
          ok: false,
          error: `打开官方登录页失败：${(err && err.message) || err}`,
        })
      }
    })
  })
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
  ipcMain.handle('platform-login', async (_event, platform) => {
    if (platform !== 'netease' && platform !== 'qq') {
      return { ok: false, error: '不支持的登录平台' }
    }
    if (platformLoginWindow && !platformLoginWindow.isDestroyed()) {
      platformLoginWindow.focus()
      return { ok: false, error: '请先在已打开的登录窗口中完成登录' }
    }
    return openPlatformLogin(platform)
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
      currentServerPort = port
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
