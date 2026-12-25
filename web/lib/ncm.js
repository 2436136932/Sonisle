'use strict';
/**
 * NetEase Cloud Music request layer.
 *
 * Mirrors the Android client (ncmapi/src/main/java/com/rcmiku/ncmapi/api):
 *   - ApiClient.kt  -> route table, weapi/eapi/plain transports, cookie header
 *   - NeteaseCrypto.kt -> AES-128-CBC (weapi), AES-128-ECB (eapi), RSA NoPadding
 *   - NeteaseClientConfig.kt -> UA / app version / cookie overrides
 */

const crypto = require('crypto');
const https = require('https');
const fs = require('fs');
const path = require('path');

const WEB_DOMAIN = 'https://music.163.com';
const API_DOMAIN = 'https://interface.music.163.com';
const CLIENT_LOG_DOMAIN = 'https://clientlog.music.163.com';

const APP_VERSION = '9.4.32.251222163637';
const USER_AGENT =
  'Mozilla/5.0 (Linux; Android 10; Mi A3 Build/QQ3A.200705.002; wv) ' +
  'AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 ' +
  'Chrome/143.0.7499.34 Mobile Safari/537.36 NeteaseMusic/' + APP_VERSION;

const COOKIE_OVERRIDES = {
  os: 'android',
  appver: APP_VERSION,
  channel: 'xiaomi',
  versioncode: '6006066',
  resolution: '2268x1080',
};

/* ------------------------------------------------------------------ */
/* crypto                                                              */
/* ------------------------------------------------------------------ */

const PRESET_KEY = Buffer.from('0CoJUm6Qyw8W8jud', 'utf8');
const EAPI_KEY = Buffer.from('e82ckenh8dichen8', 'utf8');
const IV = Buffer.from('0102030405060708', 'utf8');
const BASE62 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const PUB_DER =
  'MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDgtQn2JZ34ZC28NWYpAUd98iZ37BUrX/aKzmFbt7clFSs6sXqHauqKWqdtLkF2KexO40H1YTX8z2lSgBBOAxLsvaklV8k4cBFK9snQXE9/DDaFt6Rr7iVZMldczhC0JNgTz+SHXT6CBHuX3e9SdB1Ua44oncaTWz7OBGLbCiK45wIDAQAB';
const PUBLIC_KEY =
  '-----BEGIN PUBLIC KEY-----\n' +
  PUB_DER.match(/.{1,64}/g).join('\n') +
  '\n-----END PUBLIC KEY-----';

function aes(input, key, mode, iv) {
  const cipher =
    mode === 'cbc'
      ? crypto.createCipheriv('aes-128-cbc', key, iv)
      : crypto.createCipheriv('aes-128-ecb', key, null);
  return Buffer.concat([cipher.update(input), cipher.final()]);
}

function weapi(json) {
  const secret = Array.from({ length: 16 }, () =>
    BASE62[crypto.randomInt(BASE62.length)]
  ).join('');
  const first = aes(Buffer.from(json, 'utf8'), PRESET_KEY, 'cbc', IV).toString('base64');
  const params = aes(Buffer.from(first, 'utf8'), Buffer.from(secret, 'utf8'), 'cbc', IV).toString(
    'base64'
  );
  const padded = Buffer.concat([
    Buffer.alloc(128 - Buffer.byteLength(secret)),
    Buffer.from(secret, 'utf8').reverse(),
  ]);
  const encSecKey = crypto
    .publicEncrypt({ key: PUBLIC_KEY, padding: crypto.constants.RSA_NO_PADDING }, padded)
    .toString('hex');
  return { params, encSecKey };
}

function eapi(uri, json) {
  const digest = crypto
    .createHash('md5')
    .update('nobody' + uri + 'use' + json + 'md5forencrypt', 'utf8')
    .digest('hex');
  const plain = `${uri}-36cd479b6b5-${json}-36cd479b6b5-${digest}`;
  return { params: aes(Buffer.from(plain, 'utf8'), EAPI_KEY, 'ecb').toString('hex').toUpperCase() };
}

/* ------------------------------------------------------------------ */
/* cookie jar                                                          */
/* ------------------------------------------------------------------ */

class CookieStore {
  constructor(file) {
    this.file = file;
    this.map = {};
    this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') this.map = parsed;
    } catch {
      this.map = {};
    }
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.map, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error('[cookie] save failed:', e.message);
    }
  }

  get(key) {
    return this.map[key];
  }

  set(key, value) {
    if (value === undefined || value === null || value === '') delete this.map[key];
    else this.map[key] = String(value);
    this.save();
  }

  clear() {
    this.map = {};
    this.save();
  }

  has(key) {
    return Object.prototype.hasOwnProperty.call(this.map, key);
  }

  mergeFromSetCookie(setCookie) {
    if (!setCookie) return false;
    const list = Array.isArray(setCookie) ? setCookie : [setCookie];
    let changed = false;
    for (const line of list) {
      const pair = String(line).split(';')[0];
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const key = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!key || /^(expires|path|domain|max-age|samesite|secure|httponly)$/i.test(key)) continue;
      if (value === '' || value === 'deleted') {
        if (this.map[key] !== undefined) {
          delete this.map[key];
          changed = true;
        }
      } else if (this.map[key] !== value) {
        this.map[key] = value;
        changed = true;
      }
    }
    if (changed) this.save();
    return changed;
  }

  importRaw(raw) {
    // 支持三种粘贴形式：
    //   1) MUSIC_U=xxx; __csrf=yyy
    //   2) 从 DevTools Network 复制的整行 "Cookie: MUSIC_U=xxx; ..."
    //   3) 多行粘贴
    let text = String(raw || '').trim();
    text = text.replace(/^cookie\s*:\s*/i, '');
    const parts = text.split(/[;\n\r]+/);
    let count = 0;
    for (const part of parts) {
      const eq = part.indexOf('=');
      if (eq <= 0) continue;
      const key = part.slice(0, eq).trim();
      const value = part.slice(eq + 1).trim();
      if (!key || !value) continue;
      if (/^(path|expires|domain|max-age|samesite|secure|httponly)$/i.test(key)) continue;
      this.map[key] = value;
      count += 1;
    }
    if (count) this.save();
    return count;
  }

  header() {
    return Object.entries(this.map)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  isLoggedIn() {
    return Boolean(this.map.MUSIC_U);
  }

  csrf() {
    return this.map.__csrf || '';
  }
}

/* ------------------------------------------------------------------ */
/* low level http                                                      */
/* ------------------------------------------------------------------ */

function readProxyConfig() {
  if (process.env.NCM_PROXY) return process.env.NCM_PROXY.trim();
  try {
    const file = path.join(path.dirname(__dirname), 'data', 'proxy.txt');
    const text = fs.readFileSync(file, 'utf8').trim();
    if (text && !text.startsWith('#')) return text;
  } catch {
    /* no file */
  }
  return '';
}

const PROXY = readProxyConfig();

function proxyAuth(p) {
  if (!p.username) return {};
  const token = Buffer.from(`${decodeURIComponent(p.username)}:${decodeURIComponent(p.password || '')}`).toString('base64');
  return { 'Proxy-Authorization': 'Basic ' + token };
}

function proxyRequest(url, { method = 'POST', headers = {}, body = null, timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const proxy = new URL(PROXY);
    const isHttpsTarget = url.protocol === 'https:';
    const targetPort = url.port || (isHttpsTarget ? 443 : 80);

    if (!isHttpsTarget) {
      // 明文目标：直接让代理转发绝对 URL
      const req = http.request(
        {
          host: proxy.hostname,
          port: Number(proxy.port) || 80,
          method,
          path: url.href,
          headers: Object.assign({}, headers, proxyAuth(proxy)),
          timeout,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () =>
            resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks) })
          );
        }
      );
      req.on('timeout', () => req.destroy(new Error('request timeout')));
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
      return;
    }

    const connectReq = http.request({
      host: proxy.hostname,
      port: Number(proxy.port) || 80,
      method: 'CONNECT',
      path: `${url.hostname}:${targetPort}`,
      headers: Object.assign({ Host: `${url.hostname}:${targetPort}` }, proxyAuth(proxy)),
      timeout,
    });
    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error('proxy CONNECT failed: ' + res.statusCode));
        return;
      }
      const req = https.request(
        {
          host: url.hostname,
          servername: url.hostname,
          path: url.pathname + url.search,
          method,
          headers,
          timeout,
          createConnection: () => socket,
        },
        (r) => {
          const chunks = [];
          r.on('data', (c) => chunks.push(c));
          r.on('end', () =>
            resolve({ status: r.statusCode || 0, headers: r.headers, body: Buffer.concat(chunks) })
          );
        }
      );
      req.on('timeout', () => req.destroy(new Error('request timeout')));
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
    connectReq.on('timeout', () => connectReq.destroy(new Error('proxy timeout')));
    connectReq.on('error', reject);
    connectReq.end();
  });
}

function httpRequest(url, opts = {}) {
  if (PROXY) return proxyRequest(url, opts);
  const { method = 'POST', headers = {}, body = null, timeout = 15000 } = opts;
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(url);
    } catch (e) {
      return reject(e);
    }
    const req = https.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === 'http:' ? 80 : 443),
        path: target.pathname + target.search,
        method,
        headers: Object.assign(
          {
            'User-Agent': USER_AGENT,
            Accept: 'application/json',
            'Accept-Encoding': 'identity',
            Connection: 'keep-alive',
          },
          headers
        ),
        timeout,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          resolve({ status: res.statusCode || 0, headers: res.headers, body: buf });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('request timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

/* ------------------------------------------------------------------ */
/* routes (mirrors ApiClient.route)                                    */
/* ------------------------------------------------------------------ */

const WEAPI = 'weapi';
const EAPI = 'eapi';
const PLAIN = 'plain';

function need(params, key) {
  const v = params[key];
  if (v === undefined || v === null || v === '') throw new Error(`missing ${key}`);
  return v;
}

function num(params, key, fallback) {
  const v = params[key];
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function buildRoute(p, params) {
  switch (p) {
    case '/album':
      return { uri: `/api/v1/album/${need(params, 'id')}`, enc: WEAPI, data: {} };
    case '/album/new':
      return {
        uri: '/api/album/new',
        enc: WEAPI,
        data: { limit: num(params, 'limit', 30), offset: 0, total: true, area: params.area || 'ALL' },
      };
    case '/album/sub':
      return {
        uri: `/api/album/${String(params.t) === '1' ? 'sub' : 'unsub'}`,
        enc: WEAPI,
        data: { id: need(params, 'id') },
      };
    case '/album/sublist':
      return {
        uri: '/api/album/sublist',
        enc: WEAPI,
        data: { limit: num(params, 'limit', 25), offset: num(params, 'offset', 0), total: true },
      };
    case '/artist/album':
      return {
        uri: `/api/artist/albums/${need(params, 'id')}`,
        enc: WEAPI,
        data: { limit: num(params, 'limit', 30), offset: num(params, 'offset', 0), total: true },
      };
    case '/artist/detail':
      return { uri: '/api/artist/head/info/get', enc: EAPI, data: { id: need(params, 'id') } };
    case '/artist/top/song':
      return { uri: '/api/artist/top/song', enc: WEAPI, data: { id: need(params, 'id') } };
    case '/cloudsearch':
      return {
        uri: '/api/cloudsearch/pc',
        enc: EAPI,
        data: {
          s: need(params, 'keywords'),
          type: num(params, 'type', 1),
          limit: num(params, 'limit', 30),
          offset: num(params, 'offset', 0),
          total: true,
        },
      };
    case '/dj/detail':
      return { uri: '/api/djradio/v2/get', enc: WEAPI, data: { id: need(params, 'rid') } };
    case '/dj/program':
      return {
        uri: '/api/dj/program/byradio',
        enc: WEAPI,
        data: {
          radioId: need(params, 'rid'),
          limit: num(params, 'limit', 30),
          offset: num(params, 'offset', 0),
          asc: false,
        },
      };
    case '/likelist':
      return { uri: '/api/song/like/get', enc: EAPI, data: { uid: need(params, 'uid') } };
    case '/lyric':
      return {
        uri: '/api/song/lyric',
        enc: EAPI,
        data: { id: need(params, 'id'), tv: -1, lv: -1, rv: -1, kv: -1, _nmclfl: 1 },
      };
    case '/personalized':
      return {
        uri: '/api/personalized/playlist',
        enc: WEAPI,
        data: { limit: num(params, 'limit', 30), total: true, n: 1000 },
      };
    case '/playlist/detail':
      return {
        uri: '/api/v6/playlist/detail',
        enc: EAPI,
        data: { id: need(params, 'id'), n: 100000, s: 8 },
      };
    case '/playlist/subscribe':
      return {
        uri: `/api/playlist/${String(params.t) === '1' ? 'subscribe' : 'unsubscribe'}`,
        enc: EAPI,
        data: { id: need(params, 'id') },
      };
    case '/playlist/track/add':
    case '/playlist/track/delete': {
      const ids = String(params.tracks || params.ids || '')
        .split(',')
        .filter(Boolean);
      const tracks = JSON.stringify(ids.map((id) => ({ type: 3, id })));
      return {
        uri: `/api/playlist/track/${p.endsWith('add') ? 'add' : 'delete'}`,
        enc: WEAPI,
        data: { id: need(params, 'pid') || need(params, 'id'), tracks },
      };
    }
    case '/recommend/songs':
      return { uri: '/api/v3/discovery/recommend/songs', enc: WEAPI, data: {} };
    case '/search/suggest':
      return { uri: '/api/search/suggest/web', enc: WEAPI, data: { s: need(params, 'keywords') } };
    case '/song/like':
      return {
        uri: '/api/song/like',
        enc: EAPI,
        data: { trackId: need(params, 'id'), userid: need(params, 'uid'), like: need(params, 'like') },
      };
    case '/song/url/v1':
      return {
        uri: '/api/song/enhance/player/url/v1',
        enc: EAPI,
        data: {
          ids: `[${need(params, 'id')}]`,
          level: params.level || 'standard',
          encodeType: 'flac',
        },
      };
    case '/toplist':
      return { uri: '/api/toplist', enc: EAPI, data: {} };
    case '/user/account':
      return { uri: '/api/nuser/account/get', enc: WEAPI, data: {} };
    case '/user/cloud':
      return {
        uri: '/api/v1/cloud/get',
        enc: WEAPI,
        data: { limit: num(params, 'limit', 30), offset: num(params, 'offset', 0) },
      };
    case '/user/playlist':
      return {
        uri: '/api/user/playlist',
        enc: WEAPI,
        data: {
          uid: need(params, 'uid'),
          limit: num(params, 'limit', 30),
          offset: num(params, 'offset', 0),
          includeVideo: true,
        },
      };
    case '/user/record':
      return {
        uri: '/api/v1/play/record',
        enc: WEAPI,
        data: { uid: need(params, 'uid'), type: num(params, 'type', 0) },
      };
    case '/v3/song/detail':
      return { uri: '/api/v3/song/detail', enc: PLAIN, data: { c: need(params, 'c') } };
    /* login */
    case '/login/qr/key':
      return { uri: '/api/login/qrcode/unikey', enc: WEAPI, data: { type: 1 } };
    case '/login/qr/check':
      return {
        uri: '/api/login/qrcode/client/login',
        enc: WEAPI,
        data: { key: need(params, 'key'), type: 1 },
      };
    case '/login/status':
      return { uri: '/api/w/nuser/account/get', enc: WEAPI, data: {} };
    case '/sms/captcha/sent':
      return {
        uri: '/api/sms/captcha/sent',
        enc: params.via === 'eapi' ? EAPI : WEAPI,
        data: { cellphone: need(params, 'phone'), ctcode: params.countrycode || '86' },
      };
    case '/sms/captcha/verify':
      return {
        uri: '/api/sms/captcha/verify',
        enc: params.via === 'eapi' ? EAPI : WEAPI,
        data: {
          cellphone: need(params, 'phone'),
          captcha: need(params, 'captcha'),
          ctcode: params.countrycode || '86',
        },
      };
    case '/login/cellphone': {
      const data = {
        phone: need(params, 'phone'),
        countrycode: params.countrycode || '86',
        rememberLogin: 'true',
      };
      if (params.captcha) data.captcha = params.captcha;
      else if (params.md5_password) data.password = params.md5_password;
      else throw new Error('captcha 或 password 必填');
      return { uri: '/api/login/cellphone', enc: params.via === 'eapi' ? EAPI : WEAPI, data };
    }
    default:
      throw new Error(`unsupported route ${p}`);
  }
}

/* ------------------------------------------------------------------ */
/* transport                                                           */
/* ------------------------------------------------------------------ */

function createClient({ dataDir }) {
  fs.mkdirSync(dataDir, { recursive: true });
  if (PROXY) {
    console.log('[ncm] outbound proxy enabled:', PROXY.replace(/\/\/[^@]*@/, '//***@'));
  }
  const store = new CookieStore(path.join(dataDir, 'cookie.json'));
  const deviceFile = path.join(dataDir, 'device.json');

  let deviceId;
  try {
    deviceId = JSON.parse(fs.readFileSync(deviceFile, 'utf8')).deviceId;
  } catch {
    deviceId = null;
  }
  if (!deviceId) {
    deviceId = crypto.randomBytes(16).toString('hex');
    try {
      fs.writeFileSync(deviceFile, JSON.stringify({ deviceId }), { mode: 0o600 });
    } catch (e) {
      console.error('[device] persist failed:', e.message);
    }
  }

  function cookieMap(os) {
    const map = Object.assign({}, COOKIE_OVERRIDES, store.map, { deviceId });
    if (os) map.os = os;
    return map;
  }

  function header(os) {
    const cookie = cookieMap(os);
    const h = {};
    for (const key of [
      'osver',
      'deviceId',
      'os',
      'appver',
      'versioncode',
      'mobilename',
      'resolution',
      'channel',
    ]) {
      if (cookie[key]) h[key] = cookie[key];
    }
    h.buildver = String(Math.floor(Date.now() / 1000));
    h.requestId = `${Date.now()}_${crypto.randomInt(10000)}`;
    h.__csrf = store.csrf();
    if (cookie.MUSIC_U) h.MUSIC_U = cookie.MUSIC_U;
    return h;
  }

  async function send(route, { os = null, domain = null } = {}) {
    const cookie = cookieMap(os);
    const csrf = store.csrf();
    const data = Object.assign({}, route.data);
    if (route.enc === EAPI) data.header = header(os);
    else data.csrf_token = csrf;

    const json = JSON.stringify(data);
    let fields;
    if (route.enc === WEAPI) fields = weapi(json);
    else if (route.enc === EAPI) fields = eapi(route.uri, json);
    else fields = { c: String(data.c || '') };

    let url;
    if (route.enc === WEAPI) url = (domain || WEB_DOMAIN) + '/weapi/' + route.uri.replace(/^\/api\//, '');
    else if (route.enc === EAPI) url = (domain || API_DOMAIN) + '/eapi/' + route.uri.replace(/^\/api\//, '');
    else url = (domain || WEB_DOMAIN) + route.uri;

    const headers = {
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: Object.entries(cookie)
        .map(([k, v]) => `${k}=${v}`)
        .join('; '),
    };
    if (os === 'osx') {
      headers['User-Agent'] =
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
    }
    if (route.enc === WEAPI) headers.Referer = WEB_DOMAIN;

    const body = Object.entries(fields)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');

    const res = await httpRequest(url, { method: 'POST', headers, body });
    store.mergeFromSetCookie(res.headers['set-cookie']);
    const text = res.body.toString('utf8');
    if (res.status < 200 || res.status >= 300) {
      const err = new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
      err.status = res.status;
      throw err;
    }
    return text;
  }

  /**
   * 听歌上报（与 Android ApiClient.scrobble 同协议）：
   * 先发 startplay，再发 play，两条都必须是 200 才算成功。
   */
  async function scrobble(params) {
    const id = need(params, 'id');
    const sourceId = params.sourceid || id;
    const common = {
      id,
      type: 'song',
      mainsite: '1',
      mainsiteWeb: '1',
      content: `id=${sourceId}`,
    };
    const entries = [
      { action: 'startplay', json: common },
      {
        action: 'play',
        json: {
          ...common,
          download: 0,
          end: 'playend',
          sourceId,
          time: Math.max(1, Number(params.time) || 1),
          wifi: 0,
          source: 'list',
        },
      },
    ];
    for (const entry of entries) {
      const logs = JSON.stringify([entry]);
      const text = await send(
        { uri: '/api/feedback/weblog', enc: EAPI, data: { logs } },
        { os: 'osx', domain: CLIENT_LOG_DOMAIN }
      );
      const body = JSON.parse(text);
      if (body.code !== 200) throw new Error('Scrobble rejected: ' + text.slice(0, 300));
    }
    return JSON.stringify({ code: 200 });
  }

  async function request(p, params = {}) {
    if (p === '/scrobble/v1') return scrobble(params);
    const route = buildRoute(p, params);
    if (p !== '/playlist/subscribe') return send(route);
    // desktop endpoint first, web fallback (same as ApiClient.requestNetease)
    let first;
    try {
      first = await send(route);
      const code = safeCode(first);
      if (code === 200) return first;
    } catch {
      /* fall through */
    }
    return send({ uri: route.uri, enc: WEAPI, data: route.data });
  }

  function safeCode(text) {
    try {
      return JSON.parse(text).code;
    } catch {
      return undefined;
    }
  }

  /**
   * 预热会话：先访问一次首页，拿到 NMTID / _ntes_nuid / __csrf 等 Cookie。
   * 全新设备指纹 + 机房 IP 是网易云风控最敏感的组合，预热能降低一部分风险评分。
   */
  async function warmup() {
    try {
      const res = await httpRequest(WEB_DOMAIN + '/', {
        method: 'GET',
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
        timeout: 12000,
      });
      store.mergeFromSetCookie(res.headers['set-cookie']);
      return true;
    } catch {
      return false;
    }
  }

  return { request, store, deviceId, warmup };
}

module.exports = {
  createClient,
  USER_AGENT,
  APP_VERSION,
  WEB_DOMAIN,
  API_DOMAIN,
  CLIENT_LOG_DOMAIN,
  httpRequest,
};
