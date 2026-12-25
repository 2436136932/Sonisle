'use strict';
/**
 * 云服务器端“官方登录窗口”：
 *
 * 与桌面端 (desktop/electron/platform-login.js + main.js) 保持一致：
 *   - 网易云：打开官方手机 H5 登录页（https://music.163.com/m/login），支持扫码 / 手机号 / 密码；
 *   - QQ 音乐：打开 QQ 互联 OAuth（QQConnectLogin.LoginServer/QQLogin 协议），扫码或 QQ 账号登录。
 *
 * 桌面端用 Electron 的 BrowserWindow 承载登录页并读取 Cookie；云服务器没有桌面壳，
 * 这里用独立的无头 Chrome 承载同一个官方页面，通过 CDP 把画面以 JPEG 帧推给前端，
 * 前端把点击 / 拖动（触摸）/ 键盘输入转发回来；登录成功后读取 Cookie 并交给服务端导入。
 * 该模块只存在于云服务器的 /opt/sonisle-web 部署中，不修改 PC/Android 仓库代码。
 */

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');

const CHROME_BIN = process.env.CHROME_BIN || '/opt/google/chrome/google-chrome';
const QQ_REDIRECT_URI =
  'https://y.qq.com/portal/wx_redirect.html?login_type=1&surl=https%3A%2F%2Fy.qq.com%2F';
const QQ_OAUTH_URL =
  'https://graph.qq.com/oauth2.0/authorize' +
  '?response_type=code' +
  '&client_id=100497308' +
  '&redirect_uri=' +
  encodeURIComponent(QQ_REDIRECT_URI) +
  '&state=state' +
  '&display=pc' +
  '&scope=get_user_info%2Cget_app_friends';
const QQ_GATEWAY = 'https://u.y.qq.com/cgi-bin/musicu.fcg';

const PLATFORM_CONFIG = {
  netease: {
    title: '网易云音乐 · 官方登录',
    url: 'https://music.163.com/m/login',
    width: 650,
    height: 820,
    mobile: true,
  },
  qq: {
    title: 'QQ 音乐 · 官方登录',
    url: QQ_OAUTH_URL,
    width: 1024,
    height: 780,
    mobile: false,
  },
};

const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240805.005) ' +
  'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.6723.191 Mobile Safari/537.36';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/130.0.6723.191 Safari/537.36';

const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const DISCONNECT_GRACE_MS = 90 * 1000;

let active = null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = require('node:net').createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function cookieHeader(jar) {
  return Object.entries(jar || {})
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
}

/** 把 CDP getAllCookies 返回的 Cookie 按平台过滤为键值表。 */
function cookieJarFor(cookies, platform) {
  const jar = {};
  const list = (cookies || [])
    .filter((c) => {
      if (!c || !c.name || c.value === undefined || c.value === null || c.value === '') return false;
      const domain = String(c.domain || '').replace(/^\./, '').toLowerCase();
      if (platform === 'netease') {
        return domain === '163.com' || domain.endsWith('.163.com') ||
          domain === 'music.163.com' || domain.endsWith('.music.163.com');
      }
      if (platform === 'qq') return domain === 'qq.com' || domain.endsWith('.qq.com');
      return false;
    })
    .sort(
      (a, b) =>
        String(a.domain || '').length - String(b.domain || '').length ||
        String(a.path || '/').length - String(b.path || '/').length
    );
  for (const c of list) jar[c.name] = String(c.value);
  return jar;
}

function loginCookiesReady(platform, jar) {
  const cookies = jar || {};
  if (platform === 'netease') return Boolean(String(cookies.MUSIC_U || '').trim());
  if (platform === 'qq') {
    const uin = String(cookies.uin || cookies.wxuin || '').trim();
    const key = String(
      cookies.qm_keyst || cookies.qqmusic_key || cookies.qqmusic_key_1 || ''
    ).trim();
    return Boolean(uin && uin !== '0' && key);
  }
  return false;
}

function extractQqAuthCode(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    return null;
  }
  if (!/(^|\.)y\.qq\.com$/i.test(parsed.hostname)) return null;
  const code = parsed.searchParams.get('code');
  return code && code.trim() ? code.trim() : null;
}

function buildQqExchangePayload(code) {
  return JSON.stringify({
    comm: {
      cv: 13020508,
      v: 13020508,
      ct: '11',
      tmeAppID: 'qqmusic',
      format: 'json',
      inCharset: 'utf-8',
      outCharset: 'utf-8',
      uid: '0',
      tmeLoginType: '2',
    },
    'QQConnectLogin.LoginServer': {
      module: 'QQConnectLogin.LoginServer',
      method: 'QQLogin',
      param: { code: String(code || '') },
    },
  });
}

function qqCookiesFromLoginData(data) {
  if (!data || typeof data !== 'object') return null;
  const musickey = String(data.musickey || '').trim();
  const uin = String(data.str_musicid || data.strMusicId || data.musicid || '').trim();
  if (!musickey || !uin || uin === '0') return null;
  const cookies = {
    login_type: '1',
    tmeLoginType: '2',
    uin,
    qqmusic_uin: uin,
    qm_keyst: musickey,
    qqmusic_key: musickey,
  };
  const copy = (name, value) => {
    if (value === undefined || value === null) return;
    const text = String(value).trim();
    if (text && text !== '0') cookies[name] = text;
  };
  copy('psrf_qqopenid', data.openid);
  copy('psrf_qqunionid', data.unionid);
  copy('psrf_qqaccess_token', data.access_token);
  copy('psrf_qqrefresh_token', data.refresh_token);
  copy('psrf_qqrefresh_key', data.refresh_key);
  copy('psrf_access_token_expiresAt', data.expired_at || data.expiredAt);
  copy('psrf_musickey_createtime', data.musickeyCreateTime);
  copy('euin', data.encryptUin);
  return cookies;
}

function parseQqLoginResponse(bodyText, statusCode = 200) {
  if (statusCode < 200 || statusCode >= 300) {
    return { ok: false, code: statusCode, error: `HTTP ${statusCode}`, cookies: null };
  }
  try {
    const json = JSON.parse(bodyText);
    const result = json && json['QQConnectLogin.LoginServer'];
    if (!result) return { ok: false, code: -1, error: 'missing QQConnectLogin.LoginServer', cookies: null };
    if (String(result.code) !== '0') {
      const data = result.data || {};
      return {
        ok: false,
        code: result.code,
        error: String(result.msg || result.message || data.errMsg || data.errtip || 'QQLogin rejected'),
        cookies: null,
      };
    }
    const cookies = qqCookiesFromLoginData(result.data);
    if (!cookies) return { ok: false, code: -1, error: 'missing musickey or uin', cookies: null };
    return { ok: true, code: 0, error: '', cookies };
  } catch {
    return { ok: false, code: -1, error: 'invalid JSON', cookies: null };
  }
}

function exchangeQqLoginCode(code, cookie) {
  return new Promise((resolve) => {
    const body = buildQqExchangePayload(code);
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
          'User-Agent': DESKTOP_UA,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode || 0,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.setTimeout(20000, () => req.destroy(new Error('QQ 票据换取超时')));
    req.on('error', (err) => resolve({ statusCode: 0, text: '', error: err.message }));
    req.end(body);
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.seq = 0;
    this.pending = new Map();
    this.handlers = new Map();
    this.closed = false;
    this.ready = new Promise((resolve, reject) => {
      let ws;
      try {
        ws = new WebSocket(wsUrl);
      } catch (e) {
        reject(e);
        return;
      }
      this.ws = ws;
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', (ev) => reject(new Error('CDP WebSocket error')));
      ws.addEventListener('close', () => {
        this.closed = true;
        for (const { reject: rj } of this.pending.values()) rj(new Error('CDP closed'));
        this.pending.clear();
      });
      ws.addEventListener('message', (ev) => this._onMessage(ev.data));
    });
  }

  _onMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8'));
    } catch {
      return;
    }
    if (msg.id && this.pending.has(msg.id)) {
      const { resolve, reject } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
      return;
    }
    if (msg.method && this.handlers.has(msg.method)) {
      for (const fn of this.handlers.get(msg.method)) {
        try {
          fn(msg.params || {});
        } catch {
          /* ignore listener errors */
        }
      }
    }
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }

  send(method, params = {}) {
    if (this.closed) return Promise.reject(new Error('CDP closed'));
    const id = ++this.seq;
    const ws = this.ws;
    try {
      ws.send(JSON.stringify({ id, method, params }));
    } catch (e) {
      return Promise.reject(e);
    }
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
  }

  close() {
    this.closed = true;
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

class BrowserLoginSession {
  constructor(platform, opts) {
    const config = PLATFORM_CONFIG[platform];
    this.platform = platform;
    this.config = config;
    this.width = config.width;
    this.height = config.height;
    this.mobile = config.mobile;
    this.userAgent = config.mobile ? MOBILE_UA : DESKTOP_UA;
    this.url = config.url;
    this.importCookie = opts.importCookie;

    this.sid = crypto.randomBytes(12).toString('hex');
    this.token = crypto.randomBytes(24).toString('hex');
    this.baseDir = path.join(os.tmpdir(), `sonisle-login-${this.sid}`);
    this.port = 0;
    this.chrome = null;
    this.cdp = null;
    this.targetId = null;
    this.seenTargets = new Set();
    this.clients = new Set(); // SSE responses
    this.frame = null; // { jpeg, w, h }
    this.status = '正在启动官方登录页…';
    this.finished = false;
    this.finalizing = false;
    this.codeHandled = false;
    this.touchDown = false;
    this.mouseDown = false;
    this.inputQueue = Promise.resolve();
    this.timers = {};
    this.noClientTimer = null;
    this.lastCookieCheck = 0;
    this.graceClose = null;
  }

  broadcast(message) {
    const line = `data: ${JSON.stringify(message)}\n\n`;
    for (const res of Array.from(this.clients)) {
      try {
        res.write(line);
      } catch {
        this.clients.delete(res);
      }
    }
  }

  setStatus(text) {
    this.status = text;
    this.broadcast({ type: 'status', message: text });
  }

  async start() {
    fs.mkdirSync(this.baseDir, { recursive: true });
    this.port = await freePort();
    const args = [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--hide-scrollbars',
      '--mute-audio',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-sync',
      '--metrics-recording-only',
      `--window-size=${this.width},${this.height}`,
      `--remote-debugging-port=${this.port}`,
      `--user-data-dir=${this.baseDir}`,
      'about:blank',
    ];
    this.chrome = spawn(CHROME_BIN, args, { stdio: ['ignore', 'ignore', 'ignore'], detached: true });
    this.chrome.on('exit', () => {
      if (!this.finished) {
        this.finish({ ok: false, error: '登录浏览器意外退出，请重试' });
      }
    });

    let page = null;
    for (let i = 0; i < 80 && !page; i += 1) {
      try {
        const list = await this.jsonList();
        page = list.find((t) => t.type === 'page') || null;
      } catch {
        /* Chrome still starting */
      }
      if (!page) await sleep(250);
    }
    if (!page) throw new Error('登录浏览器启动失败');
    await this.attachTarget(page);

    await this.cdp.send('Page.navigate', { url: this.url });
    this.setStatus('请在官方登录页完成登录，成功后会自动同步账号');

    this.timers.cookie = setInterval(() => this.checkCookies().catch(() => {}), 1000);
    this.timers.targets = setInterval(() => this.scanTargets().catch(() => {}), 800);
    this.timers.timeout = setTimeout(() => {
      this.finish({ ok: false, error: '登录超时，请重试' });
    }, LOGIN_TIMEOUT_MS);
  }

  async jsonList() {
    const res = await fetch(`http://127.0.0.1:${this.port}/json/list`);
    if (!res.ok) throw new Error('Chrome devtools not ready');
    return res.json();
  }

  async attachTarget(target) {
    const wsUrl = target.webSocketDebuggerUrl;
    if (!wsUrl) return;
    if (this.cdp) {
      try {
        this.cdp.close();
      } catch {
        /* ignore */
      }
    }
    this.targetId = target.id;
    this.seenTargets.add(target.id);
    const cdp = new CdpClient(wsUrl);
    this.cdp = cdp;
    await cdp.ready;
    cdp.on('Page.screencastFrame', (params) => {
      try {
        cdp.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {});
      } catch {
        /* ignore */
      }
      this.frame = {
        jpeg: params.data,
        w: (params.metadata && params.metadata.deviceWidth) || this.width,
        h: (params.metadata && params.metadata.deviceHeight) || this.height,
      };
      this.broadcast({ type: 'frame', jpeg: params.data });
    });
    cdp.on('Network.requestWillBeSent', (params) => {
      if (params && params.request && params.request.url) this.onUrl(params.request.url);
    });
    cdp.on('Page.frameNavigated', (params) => {
      if (params && params.frame && !params.frame.parentId) this.onUrl(params.frame.url);
    });
    cdp.on('Page.javascriptDialogOpening', () => {
      // 自动接受 alert/confirm，避免弹窗卡住登录
      cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
    });

    await cdp.send('Page.enable');
    await cdp.send('Network.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setUserAgentOverride', {
      userAgent: this.userAgent,
      acceptLanguage: 'zh-CN,zh;q=0.9',
      platform: this.mobile ? 'Android' : 'Win32',
    });
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: this.width,
      height: this.height,
      deviceScaleFactor: 1,
      mobile: this.mobile,
      screenWidth: this.width,
      screenHeight: this.height,
    });
    if (this.mobile) {
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 }).catch(() => {});
    }
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 78,
      maxWidth: this.width,
      maxHeight: this.height,
      everyNthFrame: 1,
    });
  }

  async scanTargets() {
    if (this.finished || !this.port) return;
    let list;
    try {
      list = await this.jsonList();
    } catch {
      return;
    }
    const pages = list.filter((t) => t.type === 'page' && /^https?:/i.test(t.url || ''));
    if (!pages.length) return;
    // 当前窗口可能已经关闭（例如登录完成/跳转）；回到仍然存在的第一个页面
    if (!pages.some((t) => t.id === this.targetId)) {
      await this.attachTarget(pages[0]);
      return;
    }
    // 新打开的窗口（例如 QQ 密码登录弹窗）：只切到没见过的页面，避免在两个页面之间来回跳
    const other = pages.find((t) => !this.seenTargets.has(t.id));
    if (other) await this.attachTarget(other);
  }

  onUrl(rawUrl) {
    if (!rawUrl || this.finished) return;
    if (this.platform === 'qq') {
      const code = extractQqAuthCode(rawUrl);
      if (code) this.handleQqCode(code).catch(() => {});
    }
  }

  async getCookies() {
    if (!this.cdp) return [];
    try {
      const result = await this.cdp.send('Network.getAllCookies');
      return result.cookies || [];
    } catch {
      return [];
    }
  }

  async checkCookies() {
    if (this.finished || this.finalizing) return;
    const cookies = await this.getCookies();
    const jar = cookieJarFor(cookies, this.platform);
    if (loginCookiesReady(this.platform, jar)) {
      await this.finalize(jar);
    }
  }

  async handleQqCode(code) {
    if (this.platform !== 'qq' || this.finished || this.finalizing || this.codeHandled) return;
    this.codeHandled = true;
    this.setStatus('已获取 QQ 授权，正在换取音乐票据…');
    const cookies = await this.getCookies();
    const authJar = cookieJarFor(cookies, 'qq');
    authJar.login_type = '1';
    const exchanged = await exchangeQqLoginCode(code, cookieHeader(authJar));
    const parsed = parseQqLoginResponse(exchanged.text, exchanged.statusCode);
    if (parsed.ok) {
      const merged = Object.assign({}, authJar, parsed.cookies);
      if (loginCookiesReady('qq', merged)) {
        await this.finalize(merged);
        return;
      }
    }
    // 别抢在官方回调页自己的换票脚本之前关闭：等 2.5 秒再检查一次 Cookie
    setTimeout(async () => {
      if (this.finished || this.finalizing) return;
      await this.checkCookies().catch(() => {});
      if (!this.finished && !this.finalizing) {
        this.finish({
          ok: false,
          error:
            'QQ 登录凭据换取失败' +
            (parsed.code ? `（${parsed.code}）` : '') +
            '，请重试',
        });
      }
    }, 2500);
  }

  async finalize(jar) {
    if (this.finalizing || this.finished) return;
    this.finalizing = true;
    this.setStatus('登录成功，正在同步账号…');
    try {
      const result = await this.importCookie(this.platform, cookieHeader(jar));
      if (result && result.ok) {
        this.setStatus('登录成功');
        this.finish({ ok: true, profile: result.profile || null });
      } else {
        this.finish({ ok: false, error: (result && result.error) || '登录凭据校验失败' });
      }
    } catch (err) {
      this.finish({ ok: false, error: String((err && err.message) || err) });
    }
  }

  finish(result) {
    if (this.finished) return;
    this.finished = true;
    for (const key of Object.keys(this.timers)) {
      clearInterval(this.timers[key]);
      clearTimeout(this.timers[key]);
      delete this.timers[key];
    }
    if (this.noClientTimer) {
      clearTimeout(this.noClientTimer);
      this.noClientTimer = null;
    }
    this.broadcast({ type: 'done', ...result });
    setTimeout(() => this.cleanup(), 400);
  }

  cleanup() {
    try {
      if (this.cdp) {
        this.cdp.close();
        this.cdp = null;
      }
    } catch {
      /* ignore */
    }
    for (const res of Array.from(this.clients)) {
      try {
        res.end();
      } catch {
        /* ignore */
      }
    }
    this.clients.clear();
    if (this.chrome && this.chrome.pid) {
      // Chrome 会派生子进程；按进程组杀，避免只杀主进程后残留 zygote / renderer。
      try {
        process.kill(-this.chrome.pid, 'SIGKILL');
      } catch {
        /* ignore */
      }
      try {
        this.chrome.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }
    const dir = this.baseDir;
    const removeDir = () => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    };
    removeDir();
    const retry = setTimeout(removeDir, 1500);
    if (retry.unref) retry.unref();
    if (active === this) active = null;
  }

  subscribe(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    this.clients.add(res);
    if (this.noClientTimer) {
      clearTimeout(this.noClientTimer);
      this.noClientTimer = null;
    }
    if (this.frame) {
      res.write(`data: ${JSON.stringify({ type: 'frame', jpeg: this.frame.jpeg })}\n\n`);
    }
    res.write(`data: ${JSON.stringify({ type: 'status', message: this.status })}\n\n`);
    if (this.finished) {
      // finish() 已经广播过 done；若连接建立得太晚，先前的 done 不会补发。
      // 这里让前端看到连接关闭后通过状态接口处理，或者立刻补发一个 done。
    }
    const heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        /* ignore */
      }
    }, 15000);
    const onClose = () => {
      clearInterval(heartbeat);
      this.clients.delete(res);
      if (!this.finished && this.clients.size === 0) {
        this.noClientTimer = setTimeout(() => {
          if (!this.finished && this.clients.size === 0) {
            this.finish({ ok: false, error: '已取消登录' });
          }
        }, DISCONNECT_GRACE_MS);
      }
    };
    req.on('close', onClose);
    req.on('error', onClose);
  }

  async input(body) {
    if (this.finished || !this.cdp) return { ok: false, error: '登录会话已结束' };
    const cdp = this.cdp;
    const clamp = (v, max) => Math.max(0, Math.min(max, Number(v) || 0));
    const x = clamp(body.x, this.width);
    const y = clamp(body.y, this.height);
    const type = String(body.type || '');
    if (type === 'pointer') {
      const action = String(body.action || '');
      if (this.mobile) {
        if (action === 'down') {
          this.touchDown = true;
          await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchStart',
            touchPoints: [{ x, y, id: 1 }],
          });
        } else if (action === 'move' && this.touchDown) {
          await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchMove',
            touchPoints: [{ x, y, id: 1 }],
          });
        } else if ((action === 'up' || action === 'cancel') && this.touchDown) {
          this.touchDown = false;
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        }
      } else {
        if (action === 'down') {
          this.mouseDown = true;
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
          await cdp.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x,
            y,
            button: 'left',
            buttons: 1,
            clickCount: 1,
          });
        } else if (action === 'move' && this.mouseDown) {
          await cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x,
            y,
            button: 'left',
            buttons: 1,
          });
        } else if ((action === 'up' || action === 'cancel') && this.mouseDown) {
          this.mouseDown = false;
          await cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x,
            y,
            button: 'left',
            buttons: 0,
            clickCount: 1,
          });
        }
      }
      return { ok: true };
    }
    if (type === 'wheel') {
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x,
        y,
        deltaX: Number(body.deltaX) || 0,
        deltaY: Number(body.deltaY) || 0,
      });
      return { ok: true };
    }
    if (type === 'text') {
      const text = String(body.text || '');
      if (text) await cdp.send('Input.insertText', { text });
      return { ok: true };
    }
    if (type === 'key') {
      const key = String(body.key || '');
      if (key === 'Enter') {
        await cdp.send('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: 'Enter',
          code: 'Enter',
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
          text: '\r',
        });
        await cdp.send('Input.dispatchKeyEvent', {
          type: 'keyUp',
          key: 'Enter',
          code: 'Enter',
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
        });
      } else if (key === 'Backspace') {
        await cdp.send('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: 'Backspace',
          code: 'Backspace',
          windowsVirtualKeyCode: 8,
          nativeVirtualKeyCode: 8,
        });
        await cdp.send('Input.dispatchKeyEvent', {
          type: 'keyUp',
          key: 'Backspace',
          code: 'Backspace',
          windowsVirtualKeyCode: 8,
          nativeVirtualKeyCode: 8,
        });
      } else if (key === 'Tab') {
        await cdp.send('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: 'Tab',
          code: 'Tab',
          windowsVirtualKeyCode: 9,
          nativeVirtualKeyCode: 9,
        });
        await cdp.send('Input.dispatchKeyEvent', {
          type: 'keyUp',
          key: 'Tab',
          code: 'Tab',
          windowsVirtualKeyCode: 9,
          nativeVirtualKeyCode: 9,
        });
      }
      return { ok: true };
    }
    return { ok: false, error: '未知输入类型' };
  }
}

function available() {
  try {
    fs.accessSync(CHROME_BIN, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function start(platform, importCookie) {
  if (!PLATFORM_CONFIG[platform]) return { ok: false, error: '不支持的登录平台' };
  if (!available()) return { ok: false, error: '云服务器登录浏览器不可用，请检查 Chrome 安装' };
  if (active && !active.finished) {
    active.finish({ ok: false, error: '已取消登录' });
    // 等旧会话释放浏览器进程，避免资源占用
    await sleep(300);
  }
  const session = new BrowserLoginSession(platform, { importCookie });
  active = session;
  try {
    await session.start();
  } catch (err) {
    session.finish({ ok: false, error: String((err && err.message) || err) });
    return { ok: false, error: String((err && err.message) || err) };
  }
  return {
    ok: true,
    sid: session.sid,
    token: session.token,
    platform,
    width: session.width,
    height: session.height,
    title: session.config.title,
  };
}

function getActive(sid, token) {
  if (!active || active.finished) return null;
  if (active.sid !== sid || active.token !== token) return null;
  return active;
}

function subscribe(sid, token, req, res) {
  const session = getActive(sid, token);
  if (!session) {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: '登录会话不存在或已结束' }));
    return;
  }
  session.subscribe(req, res);
}

function input(sid, token, body) {
  const session = getActive(sid, token);
  if (!session) return Promise.resolve({ ok: false, error: '登录会话不存在或已结束' });
  return session.input(body).catch((err) => ({ ok: false, error: String((err && err.message) || err) }));
}

function cancel(sid, token) {
  const session = getActive(sid, token);
  if (session) session.finish({ ok: false, error: '已取消登录' });
  return { ok: true };
}

function shutdown() {
  if (active && !active.finished) active.finish({ ok: false, error: '服务重启，登录已中断' });
}

module.exports = {
  available,
  start,
  subscribe,
  input,
  cancel,
  shutdown,
  // 纯函数导出便于测试
  PLATFORM_CONFIG,
  QQ_OAUTH_URL,
  cookieJarFor,
  loginCookiesReady,
  extractQqAuthCode,
  parseQqLoginResponse,
  buildQqExchangePayload,
};
