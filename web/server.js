'use strict';
/**
 * Sonisle Web — a browser front end for the Sonisle NetEase client.
 *
 * Serves:
 *   /                 static single page app (public/)
 *   /api/*            JSON endpoints backed by the NetEase weapi/eapi layer
 *   /api/stream       audio proxy with Range support
 *   /api/img          cover art proxy
 */

const http = require('http');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { URL } = require('url');
const { createClient, httpRequest, USER_AGENT } = require('./lib/ncm');
const { SessionStore } = require('./lib/session');
const { strictScore, looseScore } = require('./lib/match');
const qq = require('./lib/platforms/qq');
const bili = require('./lib/platforms/bilibili');
const browserLogin = require('./lib/browser-login');

const PORT = Number(process.env.PORT || 8091);
const HOST = process.env.HOST || '0.0.0.0';
// 桌面端会为每次启动生成一个随机令牌。设置后所有 /api 请求都要带令牌，
// 避免本机其他网页读写账号数据。独立部署的网页服务可以不设置，保持原有用法。
const API_TOKEN = String(process.env.SONISLE_API_TOKEN || '');
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
// 桌面端打包可通过 APP_VERSION 传入与手机端一致的版本号
const VERSION = process.env.APP_VERSION || '1.2.0';

// 部署模式：
// - desktop：Electron 内置服务，可以显示“下载更新包 / 重启替换”。
// - web：独立网页服务，不下载桌面安装包，只展示发布页信息。
// 未显式设置时：带桌面令牌的进程按 desktop，其余按 web。
const RUN_MODE = String(process.env.SONISLE_MODE || (API_TOKEN || process.env.SONISLE_DESKTOP === '1' ? 'desktop' : 'web')).toLowerCase();
const IS_DESKTOP = RUN_MODE === 'desktop';
const UPDATE_UI_FLAGS = {
  mode: RUN_MODE,
  desktopOnly: !IS_DESKTOP,
  showDownload: IS_DESKTOP,
  downloadAvailable: IS_DESKTOP,
};

// 更新检查指向手机端同一个仓库：同一个 Release 里既有 apk 也有 exe。
const UPDATE_REPO = process.env.UPDATE_REPO || '2436136932/Sonisle';

/** 比较 x.y.z，返回 1 / 0 / -1。非三段式一律视为不可比较。 */
function cmpVersion(a, b) {
  const pa = String(a).split('.').map((x) => parseInt(x, 10));
  const pb = String(b).split('.').map((x) => parseInt(x, 10));
  if (pa.length !== 3 || pb.length !== 3 || pa.some(Number.isNaN) || pb.some(Number.isNaN)) {
    return 0;
  }
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

const client = createClient({ dataDir: DATA_DIR });
const sessions = new SessionStore(path.join(DATA_DIR, 'sessions.json'));

function tokenMatches(candidate) {
  if (!API_TOKEN || typeof candidate !== 'string') return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(API_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function isLoopbackOrigin(origin) {
  if (!origin) return true; // 同源 GET 通常不带 Origin
  try {
    const parsed = new URL(origin);
    return (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
      Number(parsed.port || 80) === PORT
    );
  } catch {
    return false;
  }
}

function requestIsAuthorized(req, url) {
  if (!API_TOKEN) return true;
  const header = req.headers['x-sonisle-token'];
  const queryToken = url && (
    url.pathname === '/api/stream' ||
    url.pathname === '/api/img' ||
    url.pathname === '/api/download'
  )
    ? url.searchParams.get('token')
    : null;
  return tokenMatches(header) || tokenMatches(queryToken);
}

/* 出口 IP：风控提示里告诉用户"网易云看到的是哪个 IP" */
let egressIp = '';
async function detectEgress() {
  const candidates = [
    'http://100.100.100.200/latest/meta-data/public-ipv4',
    'https://api.ipify.org',
    'https://ifconfig.me/ip',
  ];
  for (const url of candidates) {
    try {
      const res = await httpRequest(url, {
        method: 'GET',
        timeout: 6000,
        headers: { Accept: 'text/plain' },
      });
      const text = res.body.toString('utf8').trim();
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(text)) {
        egressIp = text;
        return;
      }
    } catch {
      /* try next */
    }
  }
}
detectEgress();
setInterval(detectEgress, 30 * 60 * 1000).unref();

/* ------------------------------------------------------------------ */
/* tiny helpers                                                        */
/* ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, text) {
  const body = Buffer.from(String(text), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
  });
  res.end(body);
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function q(params, key, fallback) {
  const v = params.get(key);
  return v === null || v === '' ? fallback : v;
}

function int(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

async function ncm(p, params) {
  const text = await client.request(p, params || {});
  const json = parseJson(text);
  if (!json) throw new Error('unexpected response: ' + text.slice(0, 200));
  return json;
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJsonBody(req, limit = 64 * 1024) {
  const raw = await readBody(req, limit);
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

/* ------------------------------------------------------------------ */
/* response cache (read only, account independent)                     */
/* ------------------------------------------------------------------ */

const cache = new Map();

/* ------------------------------------------------------------------ */
/* user settings                                                       */
/* ------------------------------------------------------------------ */

const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const PLAYBACK_FILE = path.join(DATA_DIR, 'playback.json');
// 与安卓端对应的两个可调项：缓存条目上限、无法播放时是否自动跳过。
const DEFAULT_UI_SETTINGS = {
  quality: 'exhigh',
  volume: 0.8,
  repeat: 'off',
  shuffle: false,
  likesTab: 'netease',
  libraryTab: 'netease',
  skipUpdate: '',
  // key = 平台:歌曲 id，单位毫秒；随 settings.json 跟着便携目录迁移。
  lyricOffsets: {},
};
const DEFAULT_SETTINGS = {
  cacheLimit: 400,
  autoSkip: false,
  ui: DEFAULT_UI_SETTINGS,
};
const CACHE_LIMIT_CHOICES = [100, 200, 400, 800, 1600];
const QUALITY_CHOICES = ['standard', 'higher', 'exhigh', 'lossless', 'hires'];
const REPEAT_CHOICES = ['off', 'all', 'one'];
const LIKES_TAB_CHOICES = ['netease', 'qq', 'bilibili'];
const LIBRARY_TAB_CHOICES = ['netease', 'qq', 'bilibili'];

/**
 * 界面偏好以前存在 Electron 的 localStorage 里，但页面每次启动用随机端口，
 * localStorage 按 origin 隔离，导致重启后设置丢失。
 * 现在存到 data/settings.json：既持久，也随整个便携目录迁移。
 */
function mergeUiSettings(raw, base) {
  const previous = base || DEFAULT_UI_SETTINGS;
  const next = {
    quality: QUALITY_CHOICES.includes(previous.quality) ? previous.quality : DEFAULT_UI_SETTINGS.quality,
    volume: Number.isFinite(Number(previous.volume))
      ? Math.min(1, Math.max(0, Number(previous.volume)))
      : DEFAULT_UI_SETTINGS.volume,
    repeat: REPEAT_CHOICES.includes(previous.repeat) ? previous.repeat : DEFAULT_UI_SETTINGS.repeat,
    shuffle: Boolean(previous.shuffle),
    likesTab: LIKES_TAB_CHOICES.includes(previous.likesTab)
      ? previous.likesTab
      : DEFAULT_UI_SETTINGS.likesTab,
    libraryTab: LIBRARY_TAB_CHOICES.includes(previous.libraryTab)
      ? previous.libraryTab
      : DEFAULT_UI_SETTINGS.libraryTab,
    skipUpdate: typeof previous.skipUpdate === 'string' ? previous.skipUpdate.slice(0, 64) : '',
    lyricOffsets: previous.lyricOffsets && typeof previous.lyricOffsets === 'object'
      ? { ...previous.lyricOffsets }
      : {},
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return next;

  if (QUALITY_CHOICES.includes(raw.quality)) next.quality = raw.quality;
  if (raw.volume !== undefined && Number.isFinite(Number(raw.volume))) {
    next.volume = Math.min(1, Math.max(0, Number(raw.volume)));
  }
  if (REPEAT_CHOICES.includes(raw.repeat)) next.repeat = raw.repeat;
  if (typeof raw.shuffle === 'boolean') next.shuffle = raw.shuffle;
  if (LIKES_TAB_CHOICES.includes(raw.likesTab)) next.likesTab = raw.likesTab;
  if (LIBRARY_TAB_CHOICES.includes(raw.libraryTab)) next.libraryTab = raw.libraryTab;
  if (typeof raw.skipUpdate === 'string') next.skipUpdate = raw.skipUpdate.slice(0, 64);
  if (raw.lyricOffsets && typeof raw.lyricOffsets === 'object' && !Array.isArray(raw.lyricOffsets)) {
    const offsets = {};
    for (const [key, value] of Object.entries(raw.lyricOffsets).slice(0, 2000)) {
      const ms = Number(value);
      if (!key || !Number.isFinite(ms)) continue;
      offsets[String(key).slice(0, 120)] = Math.round(Math.min(10000, Math.max(-10000, ms)));
    }
    next.lyricOffsets = offsets;
  }
  return next;
}

let settings = { ...DEFAULT_SETTINGS, ui: mergeUiSettings({}, DEFAULT_UI_SETTINGS) };

function loadSettings() {
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      // 去掉可能的 BOM，外部工具写出的 JSON 常带它。
      const raw = fs.readFileSync(SETTINGS_FILE, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      settings = { ...DEFAULT_SETTINGS, ...parsed };
      settings.ui = mergeUiSettings(parsed.ui, DEFAULT_UI_SETTINGS);
    }
  } catch {
    settings = { ...DEFAULT_SETTINGS, ui: mergeUiSettings({}, DEFAULT_UI_SETTINGS) };
  }
  if (!CACHE_LIMIT_CHOICES.includes(settings.cacheLimit)) {
    settings.cacheLimit = DEFAULT_SETTINGS.cacheLimit;
  }
  settings.autoSkip = Boolean(settings.autoSkip);
  return settings;
}

function saveSettings(next) {
  const merged = { ...settings, ...(next || {}) };
  settings = {
    cacheLimit: CACHE_LIMIT_CHOICES.includes(merged.cacheLimit)
      ? merged.cacheLimit
      : settings.cacheLimit,
    autoSkip: Boolean(merged.autoSkip),
    ui: mergeUiSettings(merged.ui, settings.ui),
  };
  try {
    fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
    const tmp = SETTINGS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, SETTINGS_FILE);
  } catch {
    /* 写盘失败不影响本次会话内生效 */
  }
  // 上限调小之后，已有缓存要立刻裁掉，否则设置看起来没生效。
  trimCache();
  return settings;
}

/** 按当前上限裁掉最旧的条目。 */
function trimCache() {
  while (cache.size > settings.cacheLimit) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  while (streamCache.size > settings.cacheLimit) {
    const oldest = streamCache.keys().next().value;
    if (oldest === undefined) break;
    streamCache.delete(oldest);
  }
}

// 注意：这里不能加载设置。trimCache 会同时裁 streamCache，
// 而 streamCache 在下方才声明，此刻调用会撞上 TDZ。加载放在它之后。

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (hit.expires < Date.now()) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(key, value, ttlMs) {
  // 上限来自用户设置，不再是写死的常量。
  while (cache.size >= settings.cacheLimit) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  cache.set(key, { value, expires: Date.now() + ttlMs });
}

/**
 * 让某个键的缓存失效。
 *
 * 写操作（加歌、取消收藏）之后必须调用，否则界面还显示旧数据，
 * 用户会以为操作没生效。
 */
function cacheClear(key) {
  cache.delete(key);
}

/** 缓存现状，供设置页显示。只报告内存里的两处缓存，不含磁盘。 */
function cacheStats() {
  return {
    responses: cache.size,
    streams: streamCache.size,
  };
}

/* ------------------------------------------------------------------ */
/* song normalisation                                                  */
/* ------------------------------------------------------------------ */

function pickArtist(song) {
  if (Array.isArray(song.ar) && song.ar.length) return song.ar.map((a) => a.name).join(' / ');
  if (Array.isArray(song.artists) && song.artists.length)
    return song.artists.map((a) => a.name).join(' / ');
  if (song.artist) return song.artist;
  return '';
}

function normaliseSong(song) {
  if (!song || typeof song !== 'object') return null;
  const al = song.al || song.album || {};
  const dt = song.dt || song.duration || 0;
  const privilege = song.privilege || {};
  return {
    platform: 'netease',
    id: song.id,
    name: song.name || song.title || '',
    artists: pickArtist(song),
    artistIds: (song.ar || song.artists || []).map((a) => a.id).filter(Boolean),
    album: al.name || '',
    albumId: al.id || 0,
    cover: al.picUrl || al.img1v1Url || song.picUrl || '',
    duration: dt,
    fee: song.fee,
    privilegeFee: privilege.fee,
    st: privilege.st,
    pl: privilege.pl,
    dl: privilege.dl,
    mv: song.mv || 0,
    alias: Array.isArray(song.alia) ? song.alia[0] || '' : '',
    noCopyrightRcmd: privilege.st < 0 ? true : false,
  };
}

function normaliseSongs(list) {
  if (!Array.isArray(list)) return [];
  return list.map(normaliseSong).filter(Boolean);
}

/** 换源后平台自身没有歌词（B 站视频大多没有字幕）时，按原曲名去网易云借一份。 */
async function borrowLyricFromNetease(name, artists) {
  const keyword = [String(name || '').trim(), String(artists || '').trim()]
    .filter(Boolean)
    .join(' ')
    .trim();
  if (!keyword) return null;
  const search = await ncm('/cloudsearch', { keywords: keyword, type: 1, limit: 5, offset: 0 });
  const hits = normaliseSongs((search.result || {}).songs);
  for (const hit of hits) {
    if (!hit.id) continue;
    try {
      const json = await ncm('/lyric', { id: hit.id });
      const lrc = (json.lrc && json.lrc.lyric) || '';
      if (lrc.trim()) {
        return {
          lrc,
          tlyric: (json.tlyric && json.tlyric.lyric) || '',
        };
      }
    } catch {
      /* 当前候选取词失败就继续找下一首 */
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* audio stream resolution                                             */
/* ------------------------------------------------------------------ */

const streamCache = new Map();

function cacheStream(key, value) {
  streamCache.set(key, { value, expires: Date.now() + 5 * 60 * 1000 });
  while (streamCache.size > settings.cacheLimit) {
    const oldest = streamCache.keys().next().value;
    if (oldest === undefined) break;
    streamCache.delete(oldest);
  }
}

// 设置必须在两处缓存都声明之后再加载：trimCache 会同时裁剪它们。
loadSettings();

async function resolveNeteaseStream(id, level) {
  const json = await ncm('/song/url/v1', { id, level });
  const item = Array.isArray(json.data) ? json.data[0] : null;
  if (!item) throw new Error('empty url response');
  return {
    platform: 'netease',
    url: item.url || '',
    br: item.br || 0,
    size: item.size || 0,
    type: item.type || '',
    level: item.level || level,
    encodeType: item.encodeType || '',
    fee: item.fee,
    code: item.code,
    time: item.time || 0,
    trial: Boolean(item.freeTrialInfo),
    freeTrialInfo: item.freeTrialInfo || null,
    mimeType: item.type === 'flac' ? 'audio/flac' : 'audio/mpeg',
  };
}

/**
 * 统一取播放地址。track: { platform, id, name, artists, extra }
 */
async function resolvePlayback(track, level) {
  const platform = track.platform || 'netease';
  const key = `${platform}:${track.id}:${level}`;
  const hit = streamCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  let info;
  if (platform === 'netease') {
    info = await resolveNeteaseStream(track.id, level);
  } else if (platform === 'qq') {
    info = await qq.playUrl(track, level, sessions.get('qq'));
  } else if (platform === 'bilibili') {
    info = await bili.playUrl(track, level, sessions.get('bilibili'));
  } else {
    throw new Error('unsupported platform ' + platform);
  }
  if (info && info.url) cacheStream(key, info);
  return info;
}

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function proxyAudio(req, res, target, fallbackType, referer, extraHeaders) {
  const url = new URL(target);
  const mod = url.protocol === 'http:' ? http : https;
  const useBrowserUa = Boolean(referer && !referer.includes('music.163.com'));
  const headers = Object.assign(
    {
      'User-Agent': useBrowserUa ? BROWSER_UA : USER_AGENT,
      Accept: '*/*',
      'Accept-Encoding': 'identity',
      Referer: referer || 'https://music.163.com/',
    },
    extraHeaders || {}
  );
  if (useBrowserUa) headers.Origin = referer.replace(/\/$/, '');
  if (req.headers.range) headers.Range = req.headers.range;

  const upstream = mod.request(
    {
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || (url.protocol === 'http:' ? 80 : 443),
      path: url.pathname + url.search,
      method: 'GET',
      headers,
      timeout: 30000,
    },
    (up) => {
      const upstreamType = String(up.headers['content-type'] || '');
      const contentType = upstreamType.startsWith('audio/')
        ? upstreamType
        : fallbackType || upstreamType || 'audio/mpeg';
        const outHeaders = {
          'Content-Type': contentType,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
        };
      for (const k of ['content-length', 'content-range', 'etag', 'last-modified']) {
        if (up.headers[k]) outHeaders[k] = up.headers[k];
      }
      if (extraHeaders && extraHeaders['Content-Disposition']) {
        outHeaders['Content-Disposition'] = extraHeaders['Content-Disposition'];
      }
      res.writeHead(up.statusCode || 200, outHeaders);
      up.pipe(res);
    }
  );
  upstream.on('timeout', () => upstream.destroy(new Error('upstream timeout')));
  upstream.on('error', (e) => {
    if (!res.headersSent) sendJson(res, 502, { ok: false, error: 'stream upstream failed: ' + e.message });
    else res.destroy();
  });
  req.on('close', () => upstream.destroy());
  upstream.end();
}

function proxyImage(req, res, target) {
  const url = new URL(target);
  const mod = url.protocol === 'http:' ? http : https;
  const host = url.hostname.toLowerCase();
  const referer = host.includes('hdslb') || host.includes('bilibili')
    ? 'https://www.bilibili.com/'
    : host.includes('gtimg') || host.includes('qq.com')
    ? 'https://y.qq.com/'
    : 'https://music.163.com/';
  const upstream = mod.request(
    {
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || (url.protocol === 'http:' ? 80 : 443),
      path: url.pathname + url.search,
      method: 'GET',
      headers: { 'User-Agent': USER_AGENT, Referer: referer, 'Accept-Encoding': 'identity' },
      timeout: 15000,
    },
    (up) => {
      if (up.statusCode !== 200) {
        res.writeHead(302, { Location: target, 'Cache-Control': 'no-store' });
        up.resume();
        res.end();
        return;
      }
      const outHeaders = {
        'Content-Type': up.headers['content-type'] || 'image/jpeg',
        'Cache-Control': 'public, max-age=86400',
      };
      if (up.headers['content-length']) outHeaders['Content-Length'] = up.headers['content-length'];
      res.writeHead(200, outHeaders);
      up.pipe(res);
    }
  );
  upstream.on('timeout', () => upstream.destroy(new Error('image timeout')));
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(404).end();
    else res.destroy();
  });
  upstream.end();
}

/* ------------------------------------------------------------------ */
/* QR login                                                            */
/* ------------------------------------------------------------------ */

let qrEncoder = null;
function getQrEncoder() {
  if (qrEncoder === false) return null;
  if (qrEncoder) return qrEncoder;
  try {
    qrEncoder = require('qrcode');
    return qrEncoder;
  } catch (e) {
    console.error('[qr] qrcode module unavailable:', e.message);
    qrEncoder = false;
    return null;
  }
}

async function qrSvg(text) {
  const enc = getQrEncoder();
  if (!enc) return '';
  try {
    return await enc.toString(text, {
      type: 'svg',
      margin: 0,
      width: 260,
      errorCorrectionLevel: 'M',
      color: { dark: '#0b0d12', light: '#ffffff' },
    });
  } catch (e) {
    console.error('[qr] render failed:', e.message);
    return '';
  }
}

/* ------------------------------------------------------------------ */
/* api router                                                          */
/* ------------------------------------------------------------------ */

function maskPhone(phone) {
  return String(phone || '').replace(/^(\d{3})\d+(\d{2})$/, '$1****$2');
}

/** 有限并发地执行异步任务，避免一次性打爆平台接口。 */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(Math.max(limit, 1), items.length) }, async () => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

/** 发短信验证码：先走 eapi（安卓客户端形态），失败再退回 weapi。 */
async function sendSmsCode(phone, countrycode, masked) {
  await client.warmup();
  const attempts = [];
  for (const via of ['eapi', 'weapi']) {
    try {
      const json = await ncm('/sms/captcha/sent', { phone, countrycode, via });
      attempts.push({ via, code: json.code, message: json.message || '' });
      console.log(`[sms] send via=${via} phone=${masked} code=${json.code} msg=${json.message || ''}`);
      if (json.code === 200) {
        return { ok: true, code: 200, message: '验证码已发送', via, attempts };
      }
    } catch (e) {
      attempts.push({ via, error: e.message });
    }
  }
  const last = attempts[attempts.length - 1] || {};
  return {
    ok: false,
    code: last.code,
    message: last.message || last.error || '发送失败',
    attempts,
  };
}

/**
 * 手机号登录（验证码或密码）。
 * 关键点：先走 eapi——那是安卓客户端用的通道，机房里发 weapi 请求
 * 会被网易云当成"浏览器 + 机房 IP"，正是最容易触发安全风险画像的组合。
 */
async function cellphoneLogin({ phone, countrycode, captcha, md5_password, kind }) {
  await client.warmup();
  const base = { phone, countrycode };
  if (captcha) base.captcha = captcha;
  if (md5_password) base.md5_password = md5_password;

  const attempts = [];
  let lastJson = null;
  for (const via of ['eapi', 'weapi']) {
    try {
      const json = await ncm('/login/cellphone', Object.assign({ via }, base));
      lastJson = json;
      attempts.push({ via, code: json.code, message: json.message || '' });
      console.log(
        `[sms] login(${kind}) via=${via} phone=${maskPhone(phone)} code=${json.code} msg=${json.message || ''}`
      );
      if (json.code === 200) break;
    } catch (e) {
      attempts.push({ via, error: e.message });
    }
  }

  const json = lastJson || {};
  const account = json.code === 200 ? await ncm('/user/account', {}).catch(() => ({})) : {};
  const profile = account.profile || null;
  const ok = json.code === 200 && Boolean(profile);
  const message = ok ? '登录成功' : json.message || '登录失败';
  return {
    ok,
    code: json.code,
    message,
    risk: /风险|环境|验证|频繁/.test(message),
    via: attempts.length ? attempts[attempts.length - 1].via : '',
    attempts,
    raw: { code: json.code, message: json.message || '', data: json.data || null },
    profile: profile
      ? { userId: profile.userId, nickname: profile.nickname, avatar: profile.avatarUrl }
      : null,
  };
}

/** 已下载待替换状态；即使 Release 接口暂时不可达也要能提示。 */
function readUpdatePendingStatus() {
  const pendingFile = path.join(DATA_DIR, 'updates', 'pending.json');
  let pendingReady = false;
  let pendingInfo = null;
  let replaceError = '';
  try {
    if (fs.existsSync(pendingFile)) {
      // 去掉可能的 BOM：外部工具写出的 JSON 常带它，JSON.parse 会直接报错。
      const raw = fs.readFileSync(pendingFile, 'utf8').replace(/^\uFEFF/, '');
      const pd = JSON.parse(raw);
      pendingReady = Boolean(
        pd &&
        pd.path &&
        fs.existsSync(pd.path) &&
        (!pd.bytes || fs.statSync(pd.path).size === Number(pd.bytes))
      );
      if (pendingReady) {
        pendingInfo = {
          version: String(pd.version || ''),
          name: String(pd.name || path.basename(pd.path)),
          bytes: Number(pd.bytes || 0),
        };
        // 退出后的替换失败时，脚本会把原因写进 update-error.log 并保留 pending.json。
        // 只有错误日志比 pending.json 更新，才把它当成这一次替换的失败原因。
        const logFile = path.join(DATA_DIR, 'logs', 'update-error.log');
        if (fs.existsSync(logFile) &&
            fs.statSync(logFile).mtimeMs >= fs.statSync(pendingFile).mtimeMs) {
          const lines = fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/).filter(Boolean);
          replaceError = (lines[lines.length - 1] || '').slice(0, 300);
        }
      }
    }
  } catch {
    pendingReady = false;
    pendingInfo = null;
    replaceError = '';
  }
  return { pendingReady, pending: pendingInfo, replaceError };
}

/**
 * 云服务器官方登录窗口拿到的 Cookie 导入到现有存储。
 * 与桌面端一致：新账号整包替换旧 Cookie，避免上一个账号的字段混入。
 */
async function importBrowserLoginCookie(platform, rawCookie) {
  if (platform === 'netease') {
    client.store.clear();
    const count = client.store.importRaw(rawCookie);
    if (!count) return { ok: false, error: '未获取到网易云登录 Cookie' };
    if (!client.store.has('MUSIC_U')) {
      client.store.clear();
      return { ok: false, error: '未获取到 MUSIC_U，请重新登录' };
    }
    if (!client.store.csrf()) {
      client.store.set('__csrf', crypto.randomBytes(16).toString('hex'));
    }
    const account = await ncm('/user/account', {}).catch(() => ({}));
    const profile = account.profile || null;
    if (!profile) {
      client.store.clear();
      return { ok: false, error: 'MUSIC_U 校验失败，请重试' };
    }
    return {
      ok: true,
      profile: {
        userId: profile.userId,
        nickname: profile.nickname,
        avatar: profile.avatarUrl,
      },
    };
  }
  if (platform === 'qq') {
    sessions.clear('qq');
    const count = sessions.importRaw('qq', rawCookie);
    if (!count) return { ok: false, error: '未获取到 QQ 登录 Cookie' };
    const acct = qq.account(sessions.get('qq'));
    if (!acct.loggedIn) {
      sessions.clear('qq');
      return { ok: false, error: 'QQ 登录票据不完整，请重试' };
    }
    return { ok: true, profile: acct };
  }
  return { ok: false, error: '不支持的登录平台' };
}

async function handleApi(req, res, url) {
  const route = url.pathname.replace(/^\/api/, '');
  const p = url.searchParams;
  const method = req.method || 'GET';

  switch (route) {
    case '/health': {
      return sendJson(res, 200, {
        ok: true,
        app: 'sonisle-web',
        version: VERSION,
        mode: RUN_MODE,
        loggedIn: client.store.isLoggedIn(),
        egressIp,
        uptime: Math.round(process.uptime()),
        time: new Date().toISOString(),
      });
    }

    case '/config': {
      const { pendingReady } = readUpdatePendingStatus();
      return sendJson(res, 200, {
        ok: true,
        app: 'sonisle-web',
        version: VERSION,
        mode: RUN_MODE,
        desktop: IS_DESKTOP,
        browserLogin: browserLogin.available(),
        update: {
          ...UPDATE_UI_FLAGS,
          restartAvailable: IS_DESKTOP && pendingReady,
        },
      });
    }

    case '/update': {
      // 与手机端同一个 Release：只认 .exe 资产，APK 由 Android 端自己挑。
      try {
        const rel = await fetch('https://api.github.com/repos/' + UPDATE_REPO + '/releases/latest', {
          headers: {
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'Sonisle-Desktop',
          },
        });
        if (!rel.ok) throw new Error('HTTP ' + rel.status);
        const release = await rel.json();
        const assets = release.assets || [];
        const asset = assets.find((a) => a.state === 'uploaded' && /\.exe$/i.test(a.name));
        const latest = String(release.tag_name || '').replace(/^v/, '');
        // 两件事分开说：是否有更新版本，以及能不能直接下载桌面安装包。
        const newer = cmpVersion(latest, VERSION) > 0;

        // 已下载但还没替换的情况要单独说：应用被强杀时 before-quit 不执行，
        // 替换会一直悬着，此时报「已是最新」等于骗人。
        const { pendingReady, pending: pendingInfo, replaceError } = readUpdatePendingStatus();

        return sendJson(res, 200, {
          ok: true,
          current: VERSION,
          latest,
          outdated: newer,
          hasUpdate: !!(asset && newer),
          pendingReady: IS_DESKTOP ? pendingReady : false,
          pending: pendingInfo,
          replaceError,
          notes: release.body || '',
          pageUrl: release.html_url || '',
          asset: asset ? { name: asset.name, size: asset.size, url: asset.browser_download_url } : null,
          ...UPDATE_UI_FLAGS,
          restartAvailable: IS_DESKTOP && pendingReady,
        });
      } catch (err) {
        // 网络失败不能当成「已是最新」，如实报告检查失败。
        // 但本地已有待替换的更新包时，仍要把“待重启/上次失败”状态交给界面。
        const pendingStatus = readUpdatePendingStatus();
        const pendingReady = IS_DESKTOP && pendingStatus.pendingReady;
        return sendJson(res, 200, {
          ok: false,
          current: VERSION,
          error: String((err && err.message) || err),
          ...pendingStatus,
          pendingReady,
          ...UPDATE_UI_FLAGS,
          restartAvailable: IS_DESKTOP && pendingReady,
        });
      }
    }

    case '/update/download': {
      // 下载到 DATA_DIR 旁边的 updates/，便携版里就是 exe 同目录。
      if (!IS_DESKTOP) {
        return sendJson(res, 403, {
          ok: false,
          error: '桌面安装包下载只在桌面端可用',
          mode: RUN_MODE,
          desktopOnly: true,
        });
      }
      try {
        const rel = await fetch('https://api.github.com/repos/' + UPDATE_REPO + '/releases/latest', {
          headers: {
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'Sonisle-Desktop',
          },
        });
        if (!rel.ok) throw new Error('HTTP ' + rel.status);
        const release = await rel.json();
        const assets = release.assets || [];
        const asset = assets.find((a) => a.state === 'uploaded' && /\.exe$/i.test(a.name));
        if (!asset) throw new Error('该版本没有 exe 资产');
        const shaAsset = assets.find(
          (a) =>
            a.state === 'uploaded' &&
            new RegExp('^' + asset.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.sha256$', 'i').test(a.name)
        );
        if (!shaAsset) throw new Error('该版本缺少 .sha256 校验文件，已停止更新');
        const shaRes = await fetch(shaAsset.browser_download_url, {
          headers: { 'User-Agent': 'Sonisle-Desktop' },
        });
        if (!shaRes.ok) throw new Error('校验文件下载失败 HTTP ' + shaRes.status);
        const expected = (String(await shaRes.text()).trim().split(/\s+/)[0] || '').toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(expected)) throw new Error('校验文件格式异常');

        // 放在 data 里而不是 data 旁边：便携版的数据目录本来就跟着 exe 走，
        // 集中在一处便于整体迁移，也让主进程按同一约定找到待替换文件。
        const dir = path.join(DATA_DIR, 'updates');
        await fs.promises.mkdir(dir, { recursive: true });
        const target = path.join(dir, asset.name);
        const part = target + '.part';

        const bin = await fetch(asset.browser_download_url, { headers: { 'User-Agent': 'Sonisle-Desktop' } });
        if (!bin.ok || !bin.body) throw new Error('下载失败 HTTP ' + bin.status);
        let digest;
        let size;
        try {
          // 流式落盘，不再把 100MB+ 的安装包整个放进内存。
          const hash = crypto.createHash('sha256');
          const hasher = new Transform({
            transform(chunk, _encoding, callback) {
              hash.update(chunk);
              callback(null, chunk);
            },
          });
          await pipeline(
            Readable.fromWeb(bin.body),
            hasher,
            fs.createWriteStream(part),
            { signal: AbortSignal.timeout(15 * 60 * 1000) }
          );
          digest = hash.digest('hex');
          size = (await fs.promises.stat(part)).size;
          if (asset.size && size !== Number(asset.size)) {
            throw new Error(`安装包大小不符（期望 ${asset.size}，实际 ${size}）`);
          }
          if (digest !== expected) throw new Error('安装包 SHA-256 校验失败');
          await fs.promises.rename(part, target);
        } catch (err) {
          await fs.promises.rm(part, { force: true }).catch(() => {});
          throw err;
        }

        // 记下待替换信息，桌面端在退出时据此覆盖正在运行的 exe。
        // Windows 不允许覆盖运行中的程序，只能等进程结束。
        const pendingFile = path.join(dir, 'pending.json');
        await fs.promises.writeFile(
          pendingFile + '.tmp',
          JSON.stringify(
            {
              path: target,
              name: asset.name,
              version: String(release.tag_name || '').replace(/^v/, ''),
              sha256: digest,
              bytes: size,
            },
            null,
            2
          ),
          'utf8'
        );
        await fs.promises.rename(pendingFile + '.tmp', pendingFile);

        // 新包已经就绪：清掉旧版本残留、失败日志和上一轮 pending 相关中间文件。
        try {
          const entries = await fs.promises.readdir(dir);
          for (const entry of entries) {
            if (entry === asset.name || entry === 'pending.json') continue;
            await fs.promises.rm(path.join(dir, entry), { recursive: true, force: true }).catch(() => {});
          }
          await fs.promises.rm(path.join(DATA_DIR, 'logs', 'update-error.log'), { force: true }).catch(() => {});
        } catch {
          /* 清理失败不影响本次更新 */
        }

        return sendJson(res, 200, {
          ok: true,
          path: target,
          name: asset.name,
          bytes: size,
          sha256: digest,
          version: String(release.tag_name || '').replace(/^v/, ''),
        });
      } catch (err) {
        return sendJson(res, 200, { ok: false, error: String((err && err.message) || err) });
      }
    }

    case '/search': {
      const keywords = q(p, 'keywords', '').trim();
      if (!keywords) return sendJson(res, 400, { ok: false, error: 'keywords required' });
      const type = int(q(p, 'type', '1'), 1);
      const limit = Math.min(int(q(p, 'limit', '30'), 30), 100);
      const offset = int(q(p, 'offset', '0'), 0);
      const platform = q(p, 'platform', 'netease');

      if (platform === 'qq') {
        const songs = await qq.search(keywords, { limit, offset, session: sessions.get('qq') });
        return sendJson(res, 200, {
          ok: true, platform, type: 1, offset, limit, songs,
          counts: { songs: songs.length },
          hasMore: songs.length >= limit,
        });
      }
      if (platform === 'bilibili') {
        const songs = await bili.search(keywords, { limit, offset });
        return sendJson(res, 200, {
          ok: true, platform, type: 1, offset, limit, songs,
          counts: { songs: songs.length },
          hasMore: songs.length > 0,
        });
      }
      if (platform === 'all') {
        const [ne, qqList] = await Promise.all([
          ncm('/cloudsearch', { keywords, type: 1, limit, offset }).catch(() => ({})),
          qq.search(keywords, { limit, offset, session: sessions.get('qq') }).catch(() => []),
        ]);
        // B 站并发时容易被限流（返回空），单独发并在空结果时重试一次
        let biliList = await bili.search(keywords, { limit, offset }).catch(() => []);
        if (!biliList.length && offset > 0) {
          await new Promise((r) => setTimeout(r, 600));
          biliList = await bili.search(keywords, { limit, offset }).catch(() => []);
        }
        const neResult = ne.result || {};
        const neSongs = normaliseSongs(neResult.songs);
        const neTotal = Number(neResult.songCount || 0);
        return sendJson(res, 200, {
          ok: true,
          platform: 'all',
          type: 1,
          offset,
          limit,
          groups: { netease: neSongs, qq: qqList, bilibili: biliList },
          songs: neSongs.concat(qqList, biliList),
          hasMore: {
            netease: neTotal ? offset + neSongs.length < neTotal : neSongs.length >= limit,
            qq: qqList.length >= limit,
            bilibili: biliList.length > 0,
          },
          totals: { netease: neTotal },
        });
      }

      const key = `search:${type}:${limit}:${offset}:${keywords}`;
      const cached = cacheGet(key);
      if (cached) return sendJson(res, 200, cached);
      const json = await ncm('/cloudsearch', { keywords, type, limit, offset });
      const result = json.result || {};
      const payload = {
        ok: true,
        platform: 'netease',
        type,
        more:
          Boolean(result.hasMore) ||
          (Number(result.songCount || 0) > 0 && offset + (result.songs || []).length < Number(result.songCount)),
        counts: {
          songs: result.songCount || 0,
          albums: result.albumCount || 0,
          artists: result.artistCount || 0,
          playlists: result.playlistCount || 0,
          users: result.userprofileCount || 0,
          radios: result.djRadiosCount || 0,
        },
        songs: normaliseSongs(result.songs),
        albums: (result.albums || []).map((a) => ({
          id: a.id,
          name: a.name,
          cover: a.picUrl,
          artists: (a.artists || []).map((x) => x.name).join(' / '),
          size: a.size,
          publishTime: a.publishTime,
        })),
        artists: (result.artists || []).map((a) => ({
          id: a.id,
          name: a.name,
          cover: a.picUrl || a.img1v1Url,
          albumSize: a.albumSize,
          fans: a.fansCount,
        })),
        playlists: (result.playlists || []).map((pl) => ({
          id: pl.id,
          name: pl.name,
          cover: pl.coverImgUrl || pl.picUrl,
          playCount: pl.playCount,
          trackCount: pl.trackCount,
          creator: pl.creator ? pl.creator.nickname : '',
        })),
        // type=1009 的搜索结果是「声音/电台」，安卓端就是从这里进入电台页的。
        // 没有这段，桌面端的电台页就没有任何入口。
        radios: (result.voices || result.djRadios || []).map((v) => ({
          id: v.id,
          name: v.name,
          cover: v.coverUrl || v.picUrl || (v.coverImgUrl || ''),
          creator: v.dj ? v.dj.nickname : v.creator || '',
          programCount: v.programCount || 0,
          subCount: v.subCount || 0,
        })),
      };
      cacheSet(key, payload, 60 * 1000);
      return sendJson(res, 200, payload);
    }

    case '/search/suggest': {
      const keywords = q(p, 'keywords', '').trim();
      if (!keywords) return sendJson(res, 200, { ok: true, items: [] });
      const json = await ncm('/search/suggest', { keywords });
      const result = json.result || {};
      const items = []
        .concat(result.songs || [], result.albums || [], result.artists || [], result.playlists || [])
        .map((x) => x.name)
        .filter(Boolean);
      return sendJson(res, 200, { ok: true, items: Array.from(new Set(items)).slice(0, 12) });
    }

    case '/song/url': {
      const id = q(p, 'id', '');
      if (!id) return sendJson(res, 400, { ok: false, error: 'id required' });
      const level = q(p, 'level', 'standard');
      const track = {
        platform: q(p, 'platform', 'netease'),
        id,
        name: q(p, 'name', ''),
        artists: q(p, 'artists', ''),
        extra: { mediaMid: q(p, 'mediaMid', '') },
      };
      const info = await resolvePlayback(track, level);
      if (!info || !info.url) {
        console.log(
          `[play] ${track.platform}:${track.id} no-url code=${info && info.code} reason=${(info && (info.reason || info.error)) || ''}`
        );
      }
      return sendJson(res, 200, Object.assign({ ok: Boolean(info && info.url) }, info));
    }

    case '/song/detail': {
      const ids = String(q(p, 'ids', ''))
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 200);
      if (!ids.length) return sendJson(res, 400, { ok: false, error: 'ids required' });
      const c = JSON.stringify(ids.map((id) => ({ id })));
      const json = await ncm('/v3/song/detail', { c });
      return sendJson(res, 200, { ok: true, songs: normaliseSongs(json.songs) });
    }

    case '/lyric': {
      const id = q(p, 'id', '');
      if (!id) return sendJson(res, 400, { ok: false, error: 'id required' });
      const platform = q(p, 'platform', 'netease');
      if (platform !== 'netease') {
        const track = { platform, id, extra: { mediaMid: q(p, 'mediaMid', '') } };
        const fallbackName = q(p, 'fallbackName', '').trim();
        const fallbackArtists = q(p, 'fallbackArtists', '').trim();
        let error = '该曲目没有歌词';
        try {
          const data =
            platform === 'qq'
              ? await qq.lyric(track)
              : await bili.lyric(track, sessions.get('bilibili'));
          const lrc = (data && data.lrc) || '';
          if (lrc.trim()) {
            return sendJson(res, 200, { ok: true, lrc, tlyric: (data && data.tlyric) || '' });
          }
        } catch (e) {
          error = e.message || error;
        }
        if (fallbackName) {
          try {
            const borrowed = await borrowLyricFromNetease(fallbackName, fallbackArtists);
            if (borrowed) {
              return sendJson(res, 200, {
                ok: true,
                lrc: borrowed.lrc,
                tlyric: borrowed.tlyric || '',
                borrowed: true,
                source: 'netease',
              });
            }
          } catch {
            /* 借词失败时仍返回原平台的原因 */
          }
        }
        return sendJson(res, 200, { ok: false, lrc: '', tlyric: '', error });
      }
      const key = `lyric:${id}`;
      const cached = cacheGet(key);
      if (cached) return sendJson(res, 200, cached);
      const json = await ncm('/lyric', { id });
      const payload = {
        ok: true,
        lrc: (json.lrc && json.lrc.lyric) || '',
        tlyric: (json.tlyric && json.tlyric.lyric) || '',
        romalrc: (json.romalrc && json.romalrc.lyric) || '',
        yrc: (json.yrc && json.yrc.lyric) || '',
      };
      cacheSet(key, payload, 10 * 60 * 1000);
      return sendJson(res, 200, payload);
    }

    case '/playlist/track/add': {
      // 与安卓端 /playlist/track/add 一致：把歌曲加入自己的歌单。
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'POST only' });
      if (!client.store.isLoggedIn()) return sendJson(res, 401, { ok: false, error: '未登录' });
      const body = await readJsonBody(req);
      const pid = body && body.pid ? String(body.pid) : '';
      const tracks = (body && body.tracks ? String(body.tracks) : '')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
      if (!pid || !tracks.length) {
        return sendJson(res, 400, { ok: false, error: 'pid 与 tracks 必填' });
      }
      // 同一首歌可能已在歌单里，接口会照常返回成功，不额外判断。
      const json = await ncm('/playlist/track/add', { pid, tracks: tracks.join(',') });
      const code = typeof json.code === 'number' ? json.code : 200;
      if (code !== 200) {
        return sendJson(res, 200, {
          ok: false,
          error: '加入歌单失败',
          code,
          message: json.message || json.msg || '',
        });
      }
      // 歌单详情有缓存，写入后必须失效，否则界面仍显示旧条数。
      cacheClear('playlist:' + pid);
      return sendJson(res, 200, { ok: true, count: Array.isArray(json.trackIds) ? json.trackIds.length : tracks.length });
    }

    case '/playlist': {
      const id = q(p, 'id', '');
      if (!id) return sendJson(res, 400, { ok: false, error: 'id required' });
      const key = `playlist:${id}`;
      const cached = cacheGet(key);
      if (cached) return sendJson(res, 200, cached);
      const json = await ncm('/playlist/detail', { id });
      const pl = json.playlist || {};
      const payload = {
        ok: true,
        playlist: {
          id: pl.id,
          name: pl.name,
          cover: pl.coverImgUrl,
          description: pl.description || '',
          creator: pl.creator ? pl.creator.nickname : '',
          creatorId: pl.creator ? pl.creator.userId : 0,
          creatorAvatar: pl.creator ? pl.creator.avatarUrl : '',
          trackCount: pl.trackCount || 0,
          playCount: pl.playCount || 0,
          subscribedCount: pl.subscribedCount || 0,
          shareCount: pl.shareCount || 0,
          updateTime: pl.updateTime || 0,
          subscribed: Boolean(pl.subscribed),
          tracks: normaliseSongs(pl.tracks),
        },
      };
      cacheSet(key, payload, 3 * 60 * 1000);
      return sendJson(res, 200, payload);
    }

    case '/toplists': {
      const cached = cacheGet('toplists');
      if (cached) return sendJson(res, 200, cached);
      const json = await ncm('/toplist', {});
      const payload = {
        ok: true,
        list: (json.list || []).map((t) => ({
          id: t.id,
          name: t.name,
          cover: t.coverImgUrl,
          updateFrequency: t.updateFrequency,
          trackCount: t.trackCount,
          description: t.description || '',
        })),
      };
      cacheSet('toplists', payload, 10 * 60 * 1000);
      return sendJson(res, 200, payload);
    }

    case '/personalized': {
      const limit = Math.min(int(q(p, 'limit', '12'), 12), 60);
      const key = `personalized:${limit}`;
      const cached = cacheGet(key);
      if (cached) return sendJson(res, 200, cached);
      const json = await ncm('/personalized', { limit });
      const payload = {
        ok: true,
        list: (json.result || []).map((x) => ({
          id: x.id,
          name: x.name,
          cover: x.picUrl,
          playCount: x.playCount,
          type: x.type,
        })),
      };
      cacheSet(key, payload, 10 * 60 * 1000);
      return sendJson(res, 200, payload);
    }

    case '/daily': {
      const json = await ncm('/recommend/songs', {});
      const data = json.data || {};
      return sendJson(res, 200, {
        ok: true,
        songs: normaliseSongs(data.dailySongs),
        reasons: (data.recommendReasons || []).map((r) => r.reason),
        code: json.code,
      });
    }

    case '/album/new': {
      const limit = Math.min(int(q(p, 'limit', '12'), 12), 50);
      const key = `albumnew:${limit}`;
      const cached = cacheGet(key);
      if (cached) return sendJson(res, 200, cached);
      const json = await ncm('/album/new', { limit });
      const payload = {
        ok: true,
        albums: (json.albums || []).map((a) => ({
          id: a.id,
          name: a.name,
          cover: a.picUrl,
          artist: a.artist ? a.artist.name : '',
          publishTime: a.publishTime,
          size: a.size,
        })),
      };
      cacheSet(key, payload, 30 * 60 * 1000);
      return sendJson(res, 200, payload);
    }

    case '/settings': {
      if (method === 'POST') {
        const body = await readJsonBody(req);
        const patch = {};
        if (body && body.cacheLimit !== undefined) patch.cacheLimit = Number(body.cacheLimit);
        if (body && body.autoSkip !== undefined) patch.autoSkip = body.autoSkip;
        if (body && body.ui !== undefined) patch.ui = body.ui;
        const next = saveSettings(patch);
        return sendJson(res, 200, { ok: true, ...next, ...cacheStats() });
      }
      return sendJson(res, 200, {
        ok: true,
        ...settings,
        limits: CACHE_LIMIT_CHOICES,
        ...cacheStats(),
      });
    }

    case '/playback': {
      // 最近一次播放现场：队列、当前曲目、进度。用于 PC 启动后恢复或续播。
      if (method === 'POST') {
        const body = await readJsonBody(req, 2 * 1024 * 1024);
        const queue = Array.isArray(body.queue)
          ? body.queue.slice(0, 2000).filter((item) => item && typeof item === 'object')
          : [];
        const index = queue.length
          ? Math.max(0, Math.min(queue.length - 1, Number(body.index) || 0))
          : -1;
        const positionMs = Math.max(0, Math.min(24 * 60 * 60 * 1000, Number(body.positionMs) || 0));
        const payload = { queue, index, positionMs, savedAt: Date.now() };
        try {
          const tmp = PLAYBACK_FILE + '.tmp';
          await fs.promises.writeFile(tmp, JSON.stringify(payload), 'utf8');
          await fs.promises.rename(tmp, PLAYBACK_FILE);
        } catch (err) {
          return sendJson(res, 200, { ok: false, error: String((err && err.message) || err) });
        }
        return sendJson(res, 200, { ok: true, savedAt: payload.savedAt });
      }
      try {
        if (fs.existsSync(PLAYBACK_FILE)) {
          const raw = fs.readFileSync(PLAYBACK_FILE, 'utf8').replace(/^\uFEFF/, '');
          const saved = JSON.parse(raw);
          if (saved && Array.isArray(saved.queue)) {
            return sendJson(res, 200, {
              ok: true,
              queue: saved.queue.slice(0, 2000),
              index: Number(saved.index) || 0,
              positionMs: Math.max(0, Number(saved.positionMs) || 0),
              savedAt: Number(saved.savedAt) || 0,
            });
          }
        }
      } catch {
        /* 损坏的播放现场当作空状态 */
      }
      return sendJson(res, 200, { ok: true, queue: [], index: -1, positionMs: 0, savedAt: 0 });
    }

    case '/cache': {
      // 设置页要显示"现在缓存了多少"，只报内存里可清的那两处。
      return sendJson(res, 200, { ok: true, ...cacheStats() });
    }

    case '/cache/clear': {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'POST only' });
      const before = cacheStats();
      cache.clear();
      streamCache.clear();
      return sendJson(res, 200, { ok: true, cleared: before, ...cacheStats() });
    }

    case '/album/sublist': {
      // 安卓端 AlbumSublistScreen：我收藏的专辑。
      if (!client.store.isLoggedIn()) return sendJson(res, 401, { ok: false, error: '未登录' });
      const limit = Math.min(int(q(p, 'limit', '50'), 50), 100);
      const offset = int(q(p, 'offset', '0'), 0);
      const json = await ncm('/album/sublist', { limit, offset });
      return sendJson(res, 200, {
        ok: true,
        count: json.count || 0,
        albums: (json.albums || []).map((a) => ({
          id: a.id,
          name: a.name,
          cover: a.picUrl,
          artist: (a.artists || []).map((x) => x.name).join('/'),
          artistId: a.artists && a.artists[0] ? a.artists[0].id : 0,
          size: a.size || 0,
          publishTime: a.publishTime || 0,
        })),
      });
    }

    case '/album/sub': {
      // 收藏 / 取消收藏专辑。t=1 收藏，其余取消。
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'POST only' });
      if (!client.store.isLoggedIn()) return sendJson(res, 401, { ok: false, error: '未登录' });
      const body = await readJsonBody(req);
      const id = body && body.id ? String(body.id) : '';
      if (!id) return sendJson(res, 400, { ok: false, error: 'id required' });
      const json = await ncm('/album/sub', { id, t: body.t ? '1' : '0' });
      const code = typeof json.code === 'number' ? json.code : 200;
      if (code !== 200) {
        return sendJson(res, 200, { ok: false, error: '操作失败', code });
      }
      // 收藏状态变了，列表缓存必须失效。
      cacheClear('albumSublist');
      return sendJson(res, 200, { ok: true });
    }

    case '/cloud': {
      // 安卓端 CloudSongScreen：音乐云盘里的歌。
      if (!client.store.isLoggedIn()) return sendJson(res, 401, { ok: false, error: '未登录' });
      const limit = Math.min(int(q(p, 'limit', '100'), 100), 300);
      const offset = int(q(p, 'offset', '0'), 0);
      const json = await ncm('/user/cloud', { limit, offset });
      return sendJson(res, 200, {
        ok: true,
        count: json.count || 0,
        size: json.size || 0,
        maxSize: json.maxSize || 0,
        songs: normaliseSongs(
          (json.data || []).map((x) => x.song || x.simpleSong || {}).filter(Boolean)
        ),
      });
    }

    case '/radio': {
      // 安卓端 ProgramRadioScreen：电台详情 + 节目列表。
      const rid = q(p, 'id', '');
      if (!rid) return sendJson(res, 400, { ok: false, error: 'id required' });
      const json = await ncm('/dj/detail', { rid });
      const dj = json.data || json.djRadio || {};
      return sendJson(res, 200, {
        ok: true,
        radio: {
          id: dj.id || rid,
          name: dj.name || '',
          cover: dj.picUrl || dj.picURL || '',
          desc: dj.desc || '',
          creator: dj.dj ? dj.dj.nickname : '',
          programCount: dj.programCount || 0,
          subCount: dj.subCount || 0,
        },
      });
    }

    case '/radio/programs': {
      const rid = q(p, 'id', '');
      if (!rid) return sendJson(res, 400, { ok: false, error: 'id required' });
      const limit = Math.min(int(q(p, 'limit', '30'), 30), 100);
      const offset = int(q(p, 'offset', '0'), 0);
      const json = await ncm('/dj/program', { rid, limit, offset });
      return sendJson(res, 200, {
        ok: true,
        programs: (json.programs || []).map((x) => ({
          id: x.id,
          name: x.name,
          cover: x.coverUrl || (x.mainSong && x.mainSong.album && x.mainSong.album.picUrl) || '',
          duration: x.duration || 0,
          createTime: x.createTime || 0,
          // 节目主歌曲按普通歌曲处理，能直接播放。
          song: x.mainSong ? normaliseSong(x.mainSong) : null,
        })),
      });
    }

    case '/album': {
      const id = q(p, 'id', '');
      if (!id) return sendJson(res, 400, { ok: false, error: 'id required' });
      const key = `album:${id}`;
      const cached = cacheGet(key);
      if (cached) return sendJson(res, 200, cached);
      const json = await ncm('/album', { id });
      const al = json.album || {};
      const payload = {
        ok: true,
        album: {
          id: al.id,
          name: al.name,
          cover: al.picUrl,
          description: al.description || '',
          publishTime: al.publishTime,
          company: al.company || '',
          artist: al.artist ? al.artist.name : '',
          artistId: al.artist ? al.artist.id : 0,
          size: al.size || 0,
        },
        songs: normaliseSongs(json.songs),
      };
      cacheSet(key, payload, 5 * 60 * 1000);
      return sendJson(res, 200, payload);
    }

    case '/artist': {
      const id = q(p, 'id', '');
      if (!id) return sendJson(res, 400, { ok: false, error: 'id required' });
      const key = `artist:${id}`;
      const cached = cacheGet(key);
      if (cached) return sendJson(res, 200, cached);
      const [detail, top, albums] = await Promise.all([
        ncm('/artist/detail', { id }).catch(() => ({})),
        ncm('/artist/top/song', { id }).catch(() => ({})),
        ncm('/artist/album', { id, limit: 24, offset: 0 }).catch(() => ({})),
      ]);
      const d = detail.data || {};
      const payload = {
        ok: true,
        artist: {
          id,
          name: (d.artist && d.artist.name) || '',
          cover: (d.artist && (d.artist.cover || d.artist.avatar)) || '',
          briefDesc: (d.artist && d.artist.briefDesc) || '',
          albumSize: (d.artist && d.artist.albumSize) || 0,
          musicSize: (d.artist && d.artist.musicSize) || 0,
          fansCount: d.fansCount || 0,
        },
        songs: normaliseSongs(top.songs),
        albums: (albums.hotAlbums || []).map((a) => ({
          id: a.id,
          name: a.name,
          cover: a.picUrl,
          publishTime: a.publishTime,
          size: a.size,
        })),
      };
      cacheSet(key, payload, 5 * 60 * 1000);
      return sendJson(res, 200, payload);
    }

    case '/account': {
      const platform = q(p, 'platform', 'netease');
      if (platform === 'qq') {
        return sendJson(res, 200, { ok: qq.isLoggedIn(sessions.get('qq')), profile: qq.account(sessions.get('qq')) });
      }
      if (platform === 'bilibili') {
        const acct = await bili.account(sessions.get('bilibili')).catch(() => ({ loggedIn: false }));
        return sendJson(res, 200, { ok: Boolean(acct.loggedIn), profile: acct });
      }
      const json = await ncm('/user/account', {});
      const profile = json.profile || null;
      return sendJson(res, 200, {
        ok: Boolean(profile),
        code: json.code,
        profile: profile
          ? {
              platform: 'netease',
              userId: profile.userId,
              nickname: profile.nickname,
              avatar: profile.avatarUrl,
              vipType: profile.vipType,
              signature: profile.signature || '',
              follows: profile.follows || 0,
              followeds: profile.followeds || 0,
              playlistCount: profile.playlistCount || 0,
            }
          : null,
      });
    }

    case '/platforms': {
      const [neteaseOk, biliAcct] = await Promise.all([
        ncm('/user/account', {})
          .then((j) => j.profile || null)
          .catch(() => null),
        bili.account(sessions.get('bilibili')).catch(() => ({ loggedIn: false })),
      ]);
      const qqAcct = qq.account(sessions.get('qq'));
      return sendJson(res, 200, {
        ok: true,
        platforms: [
          {
            key: 'netease',
            name: '网易云音乐',
            loggedIn: Boolean(neteaseOk),
            nickname: neteaseOk ? neteaseOk.nickname : '',
            avatar: neteaseOk ? neteaseOk.avatarUrl : '',
            login: ['qr', 'cookie'],
            capabilities: { search: true, lyric: true, quality: true, playlist: true, like: true },
          },
          {
            key: 'qq',
            name: 'QQ 音乐',
            loggedIn: qq.isLoggedIn(sessions.get('qq')),
            nickname: qqAcct.nickname || '',
            avatar: qqAcct.avatar || '',
            login: ['cookie'],
            capabilities: { search: true, lyric: true, quality: true, playlist: true, like: false },
          },
          {
            key: 'bilibili',
            name: '哔哩哔哩',
            loggedIn: Boolean(biliAcct.loggedIn),
            nickname: biliAcct.nickname || '',
            avatar: biliAcct.avatar || '',
            login: ['qr', 'cookie'],
            capabilities: { search: true, lyric: true, quality: false, playlist: false, like: false },
          },
        ],
      });
    }

    case '/hot': {
      const platform = q(p, 'platform', 'qq');
      const limit = Math.min(int(q(p, 'limit', '30'), 30), 60);
      if (platform === 'qq') return sendJson(res, 200, { ok: true, songs: await qq.hot({ limit }) });
      if (platform === 'bilibili') return sendJson(res, 200, { ok: true, songs: await bili.hot({ limit }) });
      const json = await ncm('/toplist', {});
      return sendJson(res, 200, { ok: true, list: json.list || [] });
    }

    case '/match': {
      /*
       * 与安卓端 PlatformManager.findSubstitutes / matchScore 完全对齐：
       * 1. 只查「不是本平台」的平台；未登录的平台不参与（B 站除外，它不需要账号）
       * 2. 搜索词是原样拼接的「歌名 歌手」
       * 3. 打分：完全相同 100 / 包含 50，时长差 <5s 才要，歌手名出现在标题里 +30，
       *    标题越长越可能是合集/教程，按长度扣分（最多 -15）
       * 4. score < 0 直接丢弃，按分数降序取前 8
       * 5. only 参数只在该平台内找（换源到某平台后，用户想换的通常是同平台的其它版本）
       */
      const name = q(p, 'name', '').trim();
      const artists = q(p, 'artists', '').trim();
      const targetDuration = int(q(p, 'duration', '0'), 0);
      // exclude 显式传空串表示「三家都查，含本平台」
      const exclude = p.has('exclude') ? p.get('exclude') : 'netease';
      const only = q(p, 'only', '');
      const relaxed = q(p, 'relaxed', '') === '1';
      const limit = Math.min(int(q(p, 'limit', '8'), 8), 20);
      if (!name) return sendJson(res, 400, { ok: false, error: 'name required' });

      const loggedIn = {
        netease: client.store.isLoggedIn(),
        qq: qq.isLoggedIn(sessions.get('qq')),
        bilibili: true,
      };
      let platforms = ['netease', 'qq', 'bilibili'].filter((x) => !exclude || x !== exclude);
      if (only) platforms = platforms.filter((x) => x === only);
      platforms = platforms.filter((x) => loggedIn[x] || x === 'bilibili');
      if (!platforms.length) return sendJson(res, 200, { ok: true, candidates: [], searched: [] });

      const keyword = `${name} ${artists}`.trim();
      const searchOne = async (platform) => {
        try {
          if (platform === 'netease') {
            const json = await ncm('/cloudsearch', {
              keywords: keyword,
              type: 1,
              limit: 10,
              offset: 0,
            });
            return normaliseSongs((json.result || {}).songs);
          }
          if (platform === 'qq') {
            return await qq.search(keyword, { limit: 10, session: sessions.get('qq') });
          }
          return await bili.search(keyword, { limit: 10 });
        } catch {
          return [];
        }
      };

      const target = { name, artists, duration: targetDuration };
      const scoreFn = relaxed
        ? (candidate) => looseScore(target, candidate)
        : (candidate) => strictScore(target, candidate);
      const found = [];
      for (const platform of platforms) {
        const songs = await searchOne(platform);
        for (const song of songs) {
          const score = scoreFn(song);
          if (score < 0) continue;
          found.push({ score, song: Object.assign({}, song, { matchScore: score }) });
        }
      }
      found.sort((a, b) => b.score - a.score);
      const picked = found.slice(0, limit).map((x) => x.song);
      const probe = q(p, 'probe', '') === '1';

      if (!probe) {
        return sendJson(res, 200, { ok: true, candidates: picked, searched: platforms });
      }

      // probe=1：逐个解析播放地址，标出「能不能完整播放」，可播的排前面
      const probed = await mapLimit(picked, 4, async (song) => {
        try {
          const info = await resolvePlayback(song, 'standard');
          const playable = Boolean(info && info.url && !info.trial);
          return Object.assign({}, song, {
            playable,
            reason: playable
              ? ''
              : (info && (info.reason || info.error)) ||
                (info && info.trial ? '仅可试听' : '无可用音源'),
          });
        } catch (e) {
          return Object.assign({}, song, { playable: false, reason: e.message || '解析失败' });
        }
      });

      probed.sort((a, b) => Number(b.playable) - Number(a.playable) || b.matchScore - a.matchScore);
      return sendJson(res, 200, {
        ok: true,
        candidates: probed,
        searched: platforms,
        anyPlayable: probed.some((c) => c.playable),
      });
    }

    case '/login/browser/start': {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'POST only' });
      const body = await readJsonBody(req);
      const platform = String(body.platform || '');
      if (platform !== 'netease' && platform !== 'qq') {
        return sendJson(res, 400, { ok: false, error: '不支持的登录平台' });
      }
      const result = await browserLogin.start(platform, importBrowserLoginCookie);
      return sendJson(res, result.ok ? 200 : 500, result);
    }

    case '/login/browser/events': {
      if (method !== 'GET') return sendJson(res, 405, { ok: false, error: 'GET only' });
      const sid = String(p.get('sid') || '');
      const token = String(p.get('token') || '');
      browserLogin.subscribe(sid, token, req, res);
      return;
    }

    case '/login/browser/input': {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'POST only' });
      const body = await readJsonBody(req, 16 * 1024);
      const sid = String(p.get('sid') || body.sid || '');
      const token = String(p.get('token') || body.token || '');
      const result = await browserLogin.input(sid, token, body);
      return sendJson(res, 200, result);
    }

    case '/login/browser/cancel': {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'POST only' });
      const body = await readJsonBody(req, 16 * 1024);
      const sid = String(p.get('sid') || body.sid || '');
      const token = String(p.get('token') || body.token || '');
      return sendJson(res, 200, browserLogin.cancel(sid, token));
    }

    case '/login/qq': {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'POST only' });
      const body = await readJsonBody(req);
      const count = sessions.importRaw('qq', body.cookie || '');
      if (!count) return sendJson(res, 400, { ok: false, error: 'cookie 为空或格式不对' });
      const acct = qq.account(sessions.get('qq'));
      return sendJson(res, 200, { ok: Boolean(acct.loggedIn), imported: count, profile: acct });
    }

    case '/login/bili/qr': {
      const data = await bili.qrCreate();
      const svg = await qrSvg(data.url);
      return sendJson(res, 200, { ok: true, key: data.key, qrurl: data.url, svg });
    }

    case '/login/bili/check': {
      const key = q(p, 'key', '');
      if (!key) return sendJson(res, 400, { ok: false, error: 'key required' });
      const data = await bili.qrPoll(key);
      if (data.code === 0 && data.cookies.SESSDATA) {
        sessions.merge('bilibili', data.cookies);
      }
      let profile = null;
      if (data.code === 0) {
        profile = await bili.account(sessions.get('bilibili')).catch(() => null);
      }
      return sendJson(res, 200, {
        ok: true,
        code: data.code,
        message: data.message,
        loggedIn: Boolean(profile && profile.loggedIn),
        profile,
      });
    }

    case '/login/bili/cookie': {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'POST only' });
      const body = await readJsonBody(req);
      const count = sessions.importRaw('bilibili', body.cookie || '');
      if (!count) return sendJson(res, 400, { ok: false, error: 'cookie 为空或格式不对' });
      const acct = await bili.account(sessions.get('bilibili')).catch(() => ({ loggedIn: false }));
      return sendJson(res, 200, { ok: Boolean(acct.loggedIn), imported: count, profile: acct });
    }

    case '/user/playlists': {
      const uid = q(p, 'uid', '');
      if (!uid) return sendJson(res, 400, { ok: false, error: 'uid required' });
      const json = await ncm('/user/playlist', { uid, limit: 200, offset: 0 });
      return sendJson(res, 200, {
        ok: true,
        playlists: (json.playlist || []).map((pl) => ({
          id: pl.id,
          name: pl.name,
          cover: pl.coverImgUrl,
          trackCount: pl.trackCount,
          playCount: pl.playCount,
          subscribed: Boolean(pl.subscribed),
          creatorId: pl.creator ? pl.creator.userId : 0,
        })),
      });
    }

    case '/likelist': {
      if (!client.store.isLoggedIn()) return sendJson(res, 200, { ok: true, ids: [] });
      const account = await ncm('/user/account', {}).catch(() => ({}));
      const uid = account.profile && account.profile.userId;
      if (!uid) return sendJson(res, 200, { ok: true, ids: [] });
      const json = await ncm('/likelist', { uid });
      return sendJson(res, 200, { ok: true, ids: json.ids || [] });
    }

    case '/like': {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'POST only' });
      const body = await readJsonBody(req);
      if (!client.store.isLoggedIn()) return sendJson(res, 401, { ok: false, error: '未登录' });
      const account = await ncm('/user/account', {});
      const uid = account.profile && account.profile.userId;
      if (!uid) return sendJson(res, 401, { ok: false, error: '未登录' });
      const json = await ncm('/song/like', {
        id: body.id,
        uid,
        like: body.like ? true : false,
      });
      return sendJson(res, 200, { ok: json.code === 200, code: json.code });
    }

    case '/record': {
      const uid = q(p, 'uid', '');
      if (!uid) return sendJson(res, 400, { ok: false, error: 'uid required' });
      const type = int(q(p, 'type', '1'), 1);
      const json = await ncm('/user/record', { uid, type });
      const pick = (arr) =>
        (arr || []).slice(0, 100).map((x) => ({
          song: normaliseSong(x.song || {}),
          playCount: x.playCount,
          score: x.score,
        }));
      return sendJson(res, 200, {
        ok: true,
        week: pick(json.weekData),
        all: pick(json.allData),
      });
    }

    case '/login/sms/send': {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'POST only' });
      const body = await readJsonBody(req);
      const phone = String(body.phone || '').trim();
      if (!/^\d{6,15}$/.test(phone)) return sendJson(res, 400, { ok: false, error: '手机号格式不对' });
      const masked = maskPhone(phone);
      const result = await sendSmsCode(phone, String(body.countrycode || '86'), masked);
      return sendJson(res, 200, result);
    }

    case '/login/sms': {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'POST only' });
      const body = await readJsonBody(req);
      const phone = String(body.phone || '').trim();
      const captcha = String(body.captcha || '').trim();
      if (!/^\d{6,15}$/.test(phone)) return sendJson(res, 400, { ok: false, error: '手机号格式不对' });
      if (!captcha) return sendJson(res, 400, { ok: false, error: '请填写验证码' });
      const result = await cellphoneLogin({
        phone,
        countrycode: String(body.countrycode || '86'),
        captcha,
        kind: 'captcha',
      });
      return sendJson(res, 200, result);
    }

    case '/login/password': {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'POST only' });
      const body = await readJsonBody(req);
      const phone = String(body.phone || '').trim();
      const password = String(body.password || '');
      if (!/^\d{6,15}$/.test(phone)) return sendJson(res, 400, { ok: false, error: '手机号格式不对' });
      if (!password) return sendJson(res, 400, { ok: false, error: '请填写密码' });
      const md5 = require('crypto').createHash('md5').update(password, 'utf8').digest('hex');
      const result = await cellphoneLogin({
        phone,
        countrycode: String(body.countrycode || '86'),
        md5_password: md5,
        kind: 'password',
      });
      return sendJson(res, 200, result);
    }

    case '/login/qr': {
      await client.warmup();
      const json = await ncm('/login/qr/key', {});
      if (json.code !== 200 || !json.unikey) {
        return sendJson(res, 502, { ok: false, error: '获取二维码失败', raw: json });
      }
      const qrurl = `https://music.163.com/login?codekey=${json.unikey}`;
      const svg = await qrSvg(qrurl);
      return sendJson(res, 200, { ok: true, key: json.unikey, qrurl, svg });
    }

    case '/login/qr/check': {
      const key = q(p, 'key', '');
      if (!key) return sendJson(res, 400, { ok: false, error: 'key required' });
      const json = await ncm('/login/qr/check', { key });
      const code = json.code;
      let profile = null;
      if (code === 803) {
        profile = await ncm('/user/account', {})
          .then((a) => (a.profile ? { userId: a.profile.userId, nickname: a.profile.nickname, avatar: a.profile.avatarUrl } : null))
          .catch(() => null);
      }
      return sendJson(res, 200, {
        ok: true,
        code,
        message: json.message || '',
        loggedIn: client.store.isLoggedIn(),
        profile,
      });
    }

    case '/login/cookie': {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'POST only' });
      const body = await readJsonBody(req);
      const raw = String(body.cookie || '').trim();
      if (!raw) return sendJson(res, 400, { ok: false, error: 'cookie 为空' });
      // 允许只粘 MUSIC_U：__csrf 只是防 CSRF 的配对串，没有时本地生成一个即可
      const count = client.store.importRaw(raw);
      if (!count) return sendJson(res, 400, { ok: false, error: 'cookie 格式不对，至少要包含 MUSIC_U=…' });
      if (!client.store.has('MUSIC_U')) {
        return sendJson(res, 400, {
          ok: false,
          error: '没有找到 MUSIC_U，请复制 __csrf 下面那行 MUSIC_U 的值',
        });
      }
      let csrfGenerated = false;
      if (!client.store.csrf()) {
        client.store.set('__csrf', require('crypto').randomBytes(16).toString('hex'));
        csrfGenerated = true;
      }
      const account = await ncm('/user/account', {}).catch(() => ({}));
      const profile = account.profile || null;
      if (!profile) {
        // 登录态无效：把刚写入的无效 Cookie 清掉，避免半登录状态
        client.store.clear();
        return sendJson(res, 200, {
          ok: false,
          imported: count,
          error: 'MUSIC_U 无效或已过期（可能复制时截断了，MUSIC_U 通常有 700 多字符）',
          profile: null,
        });
      }
      return sendJson(res, 200, {
        ok: true,
        imported: count,
        csrfGenerated,
        profile: {
          userId: profile.userId,
          nickname: profile.nickname,
          avatar: profile.avatarUrl,
        },
      });
    }

    case '/logout': {
      const platform = q(p, 'platform', 'netease');
      if (platform === 'netease') client.store.clear();
      else sessions.clear(platform);
      return sendJson(res, 200, { ok: true });
    }

    case '/stream': {
      const id = q(p, 'id', '');
      if (!id) return sendJson(res, 400, { ok: false, error: 'id required' });
      const level = q(p, 'level', 'standard');
      const platform = q(p, 'platform', 'netease');
      const track = {
        platform,
        id,
        name: q(p, 'name', ''),
        artists: q(p, 'artists', ''),
        extra: { mediaMid: q(p, 'mediaMid', '') },
      };
      let info;
      try {
        info = await resolvePlayback(track, level);
      } catch (e) {
        return sendJson(res, 502, { ok: false, error: e.message });
      }
      if (!info || !info.url) {
        return sendJson(res, 404, {
          ok: false,
          error: 'no playable url',
          platform,
          fee: info && info.fee,
          code: info && info.code,
          reason:
            (info && info.reason) ||
            (info && (info.fee === 1 || info.fee === 4)
              ? 'VIP 歌曲或版权受限，登录对应账号后可尝试播放'
              : '该歌曲暂时没有可用音源'),
        });
      }
      const referer =
        platform === 'bilibili' ? 'https://www.bilibili.com/' : 'https://music.163.com/';
      const mime =
        info.mimeType ||
        (info.type === 'flac'
          ? 'audio/flac'
          : info.type === 'mp4'
          ? 'audio/mp4'
          : 'audio/mpeg');
      return proxyAudio(req, res, info.url, mime, referer);
    }

    case '/img': {
      const raw = q(p, 'url', '');
      if (!raw) return res.writeHead(404).end();
      let target;
      try {
        target = new URL(raw);
      } catch {
        return res.writeHead(404).end();
      }
      const host = target.hostname.toLowerCase();
      const allowed =
        host.endsWith('music.126.net') ||
        host.endsWith('126.net') ||
        host.endsWith('music.163.com') ||
        host.endsWith('163.com') ||
        host.endsWith('gtimg.cn') ||
        host.endsWith('qq.com') ||
        host.endsWith('hdslb.com') ||
        host.endsWith('bilibili.com') ||
        host.endsWith('bilivideo.com');
      if (!allowed) return res.writeHead(403).end();
      const size = q(p, 'size', '');
      if (size && /^\d+$/.test(size)) target.searchParams.set('param', `${size}y${size}`);
      return proxyImage(req, res, target.toString());
    }

    case '/favorites': {
      // 各平台「我喜欢」：网易云用 /likelist，QQ 用 CgiGetDiss(dirid=201)，B 站返回收藏夹
      const platform = q(p, 'platform', 'netease');
      if (platform === 'qq') {
        if (!qq.isLoggedIn(sessions.get('qq'))) return sendJson(res, 200, { ok: false, songs: [], error: '请先登录 QQ 音乐' });
        try {
          const songs = await qq.favorites(sessions.get('qq'));
          return sendJson(res, 200, { ok: true, songs });
        } catch (e) {
          return sendJson(res, 200, { ok: false, songs: [], error: e.message });
        }
      }
      if (platform === 'bilibili') {
        if (!bili.isLoggedIn(sessions.get('bilibili'))) return sendJson(res, 200, { ok: false, folders: [], error: '请先登录哔哩哔哩' });
        try {
          const folders = await bili.folders(sessions.get('bilibili'));
          return sendJson(res, 200, { ok: true, folders });
        } catch (e) {
          return sendJson(res, 200, { ok: false, folders: [], error: e.message });
        }
      }
      if (!client.store.isLoggedIn()) return sendJson(res, 200, { ok: true, ids: [] });
      const account = await ncm('/user/account', {}).catch(() => ({}));
      const uid = account.profile && account.profile.userId;
      if (!uid) return sendJson(res, 200, { ok: true, ids: [] });
      const json = await ncm('/likelist', { uid });
      return sendJson(res, 200, { ok: true, ids: json.ids || [] });
    }

    case '/favorites/bili': {
      const mediaId = q(p, 'mediaId', '');
      if (!mediaId) return sendJson(res, 400, { ok: false, error: 'mediaId required' });
      const page = Math.max(int(q(p, 'page', '1'), 1), 1);
      const ps = Math.min(Math.max(int(q(p, 'ps', '40'), 40), 1), 40);
      try {
        const songs = await bili.folderTracks(mediaId, sessions.get('bilibili'), page, ps);
        return sendJson(res, 200, { ok: true, songs, page, ps, hasMore: songs.length >= ps });
      } catch (e) {
        return sendJson(res, 200, { ok: false, songs: [], error: e.message });
      }
    }

    case '/download': {
      const id = q(p, 'id', '');
      if (!id) return sendJson(res, 400, { ok: false, error: 'id required' });
      const platform = q(p, 'platform', 'netease');
      const level = q(p, 'level', 'exhigh');
      const track = {
        platform,
        id,
        name: q(p, 'name', ''),
        artists: q(p, 'artists', ''),
        extra: { mediaMid: q(p, 'mediaMid', '') },
      };
      const info = await resolvePlayback(track, level).catch(() => null);
      if (!info || !info.url) return sendJson(res, 404, { ok: false, error: '没有可下载的音源' });
      const ext = info.type === 'flac' ? 'flac' : info.type === 'mp4' ? 'm4a' : 'mp3';
      const filename = encodeURIComponent(
        `${track.name || 'track'} - ${track.artists || platform}.${ext}`.replace(/[\\/:*?"<>|]/g, '_')
      );
      return proxyAudio(
        req,
        res,
        info.url,
        info.mimeType || 'audio/mpeg',
        platform === 'bilibili' ? 'https://www.bilibili.com/' : platform === 'qq' ? 'https://y.qq.com/' : null,
        { 'Content-Disposition': `attachment; filename*=UTF-8''${filename}` }
      );
    }

    case '/report': {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'POST required' });
      if (!client.store.isLoggedIn()) return sendJson(res, 401, { ok: false, error: '未登录' });
      const body = await readJsonBody(req);
      const id = Number(body && body.id);
      if (!Number.isFinite(id) || id <= 0) return sendJson(res, 400, { ok: false, error: 'id required' });
      const total = Number(body.total) > 0 ? Math.floor(Number(body.total)) : undefined;
      const played = Math.max(1, Math.floor(Number(body.time) || 0));
      if (played > 24 * 60 * 60) return sendJson(res, 400, { ok: false, error: 'time invalid' });
      const params = {
        id,
        time: total ? Math.min(played, total) : played,
        total,
        sourceid: body.sourceid || undefined,
        source: body.source || undefined,
        name: body.name || undefined,
        artist: body.artist || undefined,
        level: body.level || undefined,
      };
      const json = await ncm('/scrobble/v1', params);
      if (json.code !== 200) {
        return sendJson(res, 200, {
          ok: false,
          code: json.code,
          error: json.message || json.msg || '播放上报被拒绝',
        });
      }
      return sendJson(res, 200, { ok: true, code: 200 });
    }

    default:
      return sendJson(res, 404, { ok: false, error: 'unknown endpoint ' + route });
  }
}

/* ------------------------------------------------------------------ */
/* static files                                                        */
/* ------------------------------------------------------------------ */

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      // SPA fallback
      const fallback = path.join(PUBLIC_DIR, 'index.html');
      fs.readFile(fallback, (e2, data) => {
        if (e2) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('not found');
          return;
        }
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
        res.end(data);
      });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const headers = { 'Content-Type': type, 'Content-Length': stat.size };
    const immutable = ['.png', '.jpg', '.webp', '.woff2', '.ico'].includes(ext);
    headers['Cache-Control'] = immutable ? 'public, max-age=86400' : 'no-cache';
    res.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(res);
  });
}

/* ------------------------------------------------------------------ */
/* server                                                              */
/* ------------------------------------------------------------------ */

const server = http.createServer((req, res) => {
  const started = Date.now();
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    res.writeHead(400).end('bad request');
    return;
  }

  res.on('finish', () => {
    if (url.pathname.startsWith('/api')) {
      const search = url.search.replace(/([?&])token=[^&]*/g, '$1token=***');
      console.log(`${req.method} ${url.pathname}${search.slice(0, 80)} -> ${res.statusCode} ${Date.now() - started}ms`);
    }
  });

  if (req.method === 'OPTIONS') {
    // 页面和接口同源，不需要跨域头；删掉通配 CORS，避免其他网页直接读取本机接口。
    res.writeHead(204);
    res.end();
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    if (!requestIsAuthorized(req, url)) {
      sendJson(res, 401, { ok: false, error: 'unauthorized' });
      return;
    }
    if (API_TOKEN && !isLoopbackOrigin(req.headers.origin)) {
      sendJson(res, 403, { ok: false, error: 'forbidden origin' });
      return;
    }
    handleApi(req, res, url).catch((e) => {
      console.error('[api]', url.pathname, e && e.message);
      if (!res.headersSent) {
        sendJson(res, 502, { ok: false, error: (e && e.message) || 'internal error' });
      } else {
        res.destroy();
      }
    });
    return;
  }

  serveStatic(req, res, url);
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 70000;

server.listen(PORT, HOST, () => {
  console.log(`[sonisle-web] listening on http://${HOST}:${PORT} (data: ${DATA_DIR})`);
});

process.on('SIGTERM', () => {
  console.log('[sonisle-web] SIGTERM, shutting down');
  try { browserLogin.shutdown(); } catch { /* ignore */ }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000);
});
process.on('uncaughtException', (e) => console.error('[uncaught]', e && e.stack));
process.on('unhandledRejection', (e) => console.error('[unhandled]', e && (e.stack || e)));
