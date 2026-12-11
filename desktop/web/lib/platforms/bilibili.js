'use strict';
/**
 * 哔哩哔哩适配器（对应 Android 端 BilibiliPlatform.kt）。
 * B 站没有音乐库，这里按「视频音轨」处理：
 *   搜索视频 -> view 取 cid -> playurl 取音频流；歌词取视频字幕。
 * 登录使用官方 Web 扫码接口（passport.bilibili.com）。
 */

const crypto = require('crypto');
const { request, parseJson, qs } = require('../http');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const REFERER = 'https://www.bilibili.com/';

const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29,
  28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25,
  54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

let wbiCache = { imgKey: '', subKey: '', expires: 0 };

function md5(s) {
  return crypto.createHash('md5').update(s, 'utf8').digest('hex');
}

function mixinKey(orig) {
  return MIXIN_KEY_ENC_TAB.map((n) => orig[n]).join('').slice(0, 32);
}

async function ensureWbi() {
  if (wbiCache.expires > Date.now() && wbiCache.imgKey && wbiCache.subKey) return wbiCache;
  const res = await request('https://api.bilibili.com/x/web-interface/nav', {
    headers: { 'User-Agent': UA, Referer: REFERER },
  });
  const body = parseJson(res.body.toString('utf8')) || {};
  const img = body.data && body.data.wbi_img;
  if (!img) throw new Error('无法获取 B 站 wbi 签名密钥');
  const pick = (u) => String(u || '').split('/').pop().split('.')[0];
  wbiCache = {
    imgKey: pick(img.img_url),
    subKey: pick(img.sub_url),
    expires: Date.now() + 30 * 60 * 1000,
  };
  return wbiCache;
}

async function signedQuery(params) {
  const { imgKey, subKey } = await ensureWbi();
  const key = mixinKey(imgKey + subKey);
  const wts = Math.round(Date.now() / 1000);
  const all = Object.assign({}, params, { wts });
  const query = Object.keys(all)
    .sort()
    .map((k) => {
      const v = String(all[k]).replace(/[!'()*]/g, '');
      return `${encodeURIComponent(k)}=${encodeURIComponent(v)}`;
    })
    .join('&');
  return query + '&w_rid=' + md5(query + key);
}

function cookieHeader(session) {
  return Object.entries(session || {})
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

/* B 站接口没有 buvid3 时会直接返回 412 风控页，先取一次设备指纹 Cookie。 */
let buvidCache = { v3: '', v4: '', expires: 0 };

async function ensureBuvid() {
  if (buvidCache.expires > Date.now() && buvidCache.v3) return buvidCache;
  try {
    const res = await request('https://api.bilibili.com/x/frontend/finger/spi', {
      headers: { 'User-Agent': UA, Referer: REFERER, 'Accept-Encoding': 'identity' },
    });
    const json = parseJson(res.body.toString('utf8')) || {};
    const d = json.data || {};
    buvidCache = { v3: d.b_3 || '', v4: d.b_4 || '', expires: Date.now() + 6 * 60 * 60 * 1000 };
  } catch {
    buvidCache = { v3: '', v4: '', expires: Date.now() + 60 * 1000 };
  }
  return buvidCache;
}

async function apiGet(url, session, extraHeaders) {
  const headers = {
    'User-Agent': UA,
    Referer: REFERER,
    Origin: 'https://www.bilibili.com',
    'Accept-Encoding': 'identity',
  };
  const buvid = await ensureBuvid();
  const jar = Object.assign({}, session || {});
  if (buvid.v3 && !jar.buvid3) jar.buvid3 = buvid.v3;
  if (buvid.v4 && !jar.buvid4) jar.buvid4 = buvid.v4;
  const cookie = cookieHeader(jar);
  if (cookie) headers.Cookie = cookie;
  Object.assign(headers, extraHeaders || {});
  const res = await request(url, { headers });
  return { json: parseJson(res.body.toString('utf8')) || {}, res };
}

function parseDuration(raw) {
  const text = String(raw || '').trim();
  if (!text) return 0;
  const parts = text.split(':').map((x) => Number(x));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
  if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
  if (parts.length === 1) return parts[0] * 1000;
  return 0;
}

function fixUrl(u) {
  const s = String(u || '');
  return s.startsWith('//') ? 'https:' + s : s;
}

function isLoggedIn(session) {
  return Boolean(session && session.SESSDATA);
}

async function account(session) {
  if (!isLoggedIn(session)) return { platform: 'bilibili', loggedIn: false };
  const { json } = await apiGet('https://api.bilibili.com/x/web-interface/nav', session);
  const d = json.data || {};
  return {
    platform: 'bilibili',
    loggedIn: Boolean(d.isLogin),
    userId: d.mid ? String(d.mid) : '',
    nickname: d.uname || '',
    avatar: fixUrl(d.face),
    vipLabel: Number(d.vipStatus) === 1 ? '大会员' : '',
  };
}

async function search(keyword, { limit = 30, offset = 0 } = {}) {
  const pageSize = Math.min(Math.max(limit, 1), 40);
  const page = Math.floor(offset / pageSize) + 1;
  const query = await signedQuery({
    search_type: 'video',
    keyword,
    page,
    page_size: pageSize,
  });
  const { json } = await apiGet(
    'https://api.bilibili.com/x/web-interface/wbi/search/type?' + query,
    null
  );
  const list = (json.data && json.data.result) || [];
  return list
    .map((item) => {
      if (!item || !item.bvid) return null;
      return {
        platform: 'bilibili',
        id: item.bvid,
        name: String(item.title || '').replace(/<[^>]+>/g, ''),
        artists: item.author || '',
        album: '',
        cover: fixUrl(item.pic),
        duration: parseDuration(item.duration),
        vip: false,
        extra: { aid: item.aid ? String(item.aid) : '' },
      };
    })
    .filter(Boolean);
}

async function hot({ limit = 30 } = {}) {
  const { json } = await apiGet(
    'https://api.bilibili.com/x/web-interface/ranking/v2?rid=3&type=all',
    null
  );
  const list = (json.data && json.data.list) || [];
  return list
    .slice(0, limit)
    .map((item) => {
      if (!item || !item.bvid) return null;
      return {
        platform: 'bilibili',
        id: item.bvid,
        name: item.title || '',
        artists: (item.owner && item.owner.name) || '',
        album: '',
        cover: fixUrl(item.pic),
        duration: (Number(item.duration) || 0) * 1000,
        vip: false,
        extra: { aid: item.aid ? String(item.aid) : '' },
      };
    })
    .filter(Boolean);
}

async function viewInfo(bvid, session) {
  const { json } = await apiGet(
    'https://api.bilibili.com/x/web-interface/view?bvid=' + encodeURIComponent(bvid),
    session
  );
  const d = json.data || {};
  return { cid: d.cid, aid: d.aid, title: d.title, pic: fixUrl(d.pic) };
}

async function probe(url, session) {
  try {
    const headers = {
      'User-Agent': UA,
      Referer: REFERER,
      Range: 'bytes=0-1023',
      'Accept-Encoding': 'identity',
    };
    const cookie = cookieHeader(session);
    if (cookie) headers.Cookie = cookie;
    const res = await request(url, { headers, timeout: 8000 });
    return res.status === 200 || res.status === 206;
  } catch {
    return false;
  }
}

async function playUrl(track, level, session) {
  const bvid = track.id;
  const info = await viewInfo(bvid, session);
  if (!info.cid) {
    return { ok: false, platform: 'bilibili', reason: '无法获取该视频信息' };
  }

  // 优先 dash 纯音频（体积小、可直接播），失败再退回 durl 整段视频。
  const dashQuery = qs({
    bvid,
    cid: info.cid,
    avid: info.aid || '',
    qn: 64,
    fnval: 16,
    fourk: 1,
  });
  const dash = await apiGet('https://api.bilibili.com/x/player/playurl?' + dashQuery, session);
  const audioList = (dash.json.data && dash.json.data.dash && dash.json.data.dash.audio) || [];
  if (audioList.length) {
    const best = audioList.slice().sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0))[0];
    const candidates = [best.baseUrl || best.base_url]
      .concat(best.backupUrl || best.backup_url || [])
      .filter(Boolean);
    for (const candidate of candidates) {
      if (await probe(candidate, session)) {
        return {
          ok: true,
          platform: 'bilibili',
          url: candidate,
          br: Math.round((best.bandwidth || 0) / 1000) * 1000,
          type: 'mp4',
          level,
          qualityLabel: 'B 站音轨',
          trial: false,
          mimeType: best.mimeType || best.mime_type || 'audio/mp4',
        };
      }
    }
    if (candidates.length) {
      return {
        ok: true,
        platform: 'bilibili',
        url: candidates[0],
        br: Math.round((best.bandwidth || 0) / 1000) * 1000,
        type: 'mp4',
        level,
        qualityLabel: 'B 站音轨',
        trial: false,
        mimeType: best.mimeType || 'audio/mp4',
      };
    }
  }

  const durlQuery = qs({ bvid, cid: info.cid, avid: info.aid || '', fnval: 0, fnver: 0, qn: 64 });
  const durl = await apiGet('https://api.bilibili.com/x/player/playurl?' + durlQuery, session);
  const first = ((durl.json.data && durl.json.data.durl) || [])[0];
  if (first && first.url) {
    return {
      ok: true,
      platform: 'bilibili',
      url: first.url,
      br: 0,
      type: 'mp4',
      level,
      qualityLabel: 'B 站音轨',
      trial: false,
      mimeType: 'video/mp4',
    };
  }
  return {
    ok: false,
    platform: 'bilibili',
    reason: 'B 站未返回音频地址，可能需要登录或该视频无音轨',
  };
}

async function lyric(track, session) {
  const info = await viewInfo(track.id, session);
  if (!info.cid) throw new Error('无法获取该视频信息');
  const { json } = await apiGet(
    `https://api.bilibili.com/x/player/v2?aid=${info.aid}&cid=${info.cid}`,
    session
  );
  const subtitles = (json.data && json.data.subtitle && json.data.subtitle.subtitles) || [];
  if (!subtitles.length) {
    throw new Error(isLoggedIn(session) ? '该视频没有字幕' : 'B 站歌词来自视频字幕，需要登录后读取');
  }
  const chosen = subtitles.find((s) => String(s.lan || '').startsWith('zh')) || subtitles[0];
  const url = fixUrl(chosen.subtitle_url);
  if (!url) throw new Error('字幕地址为空');
  const res = await request(url, { headers: { 'User-Agent': UA, Referer: REFERER } });
  const body = parseJson(res.body.toString('utf8')) || {};
  const items = body.body || [];
  const lrc = items
    .map((line) => {
      const from = Number(line.from) || 0;
      const content = String(line.content || '').trim();
      if (!content) return '';
      const min = Math.floor(from / 60);
      const sec = from - min * 60;
      return `[${String(min).padStart(2, '0')}:${sec.toFixed(2).padStart(5, '0')}]${content}`;
    })
    .filter(Boolean)
    .join('\n');
  return { lrc, tlyric: '' };
}

async function folders(session) {
  if (!isLoggedIn(session)) throw new Error('请先登录哔哩哔哩');
  const mid = session.DedeUserID || '';
  if (!mid) throw new Error('B 站登录信息缺少用户 ID，请重新登录');
  const { json } = await apiGet(
    'https://api.bilibili.com/x/v3/fav/folder/created/list-all?up_mid=' + encodeURIComponent(mid),
    session
  );
  const list = (json.data && json.data.list) || [];
  return list.map((f) => ({
    platform: 'bilibili',
    id: String(f.id),
    name: f.title || '',
    count: Number(f.media_count) || 0,
  }));
}

async function folderTracks(mediaId, session, page = 1, ps = 40) {
  const size = Math.min(Math.max(ps, 1), 40);
  const { json } = await apiGet(
    'https://api.bilibili.com/x/v3/fav/resource/list?' +
      qs({ media_id: mediaId, pn: page, ps: size, platform: 'web' }),
    session
  );
  if (Number(json.code) !== 0) {
    throw new Error(`B 站收藏夹读取失败（${json.code} ${json.message || ''}）`);
  }
  const medias = (json.data && json.data.medias) || [];
  return medias
    .filter((m) => m && m.bvid)
    .map((m) => ({
      platform: 'bilibili',
      id: m.bvid,
      name: m.title || '',
      artists: (m.upper && m.upper.name) || '',
      album: '',
      cover: fixUrl(m.cover),
      duration: (Number(m.duration) || 0) * 1000,
      vip: false,
      extra: { aid: m.id ? String(m.id) : '' },
    }));
}

/* ------------------------------ QR 登录 ------------------------------ */

async function qrCreate() {
  const { json } = await apiGet(
    'https://passport.bilibili.com/x/passport-login/web/qrcode/generate',
    null
  );
  if (!json.data || !json.data.qrcode_key) throw new Error('获取 B 站二维码失败');
  return { key: json.data.qrcode_key, url: json.data.url };
}

async function qrPoll(key) {
  const { json, res } = await apiGet(
    'https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=' +
      encodeURIComponent(key),
    null
  );
  const code = json.data ? Number(json.data.code) : Number(json.code);
  const cookies = {};
  const setCookie = res.headers['set-cookie'];
  if (Array.isArray(setCookie)) {
    for (const line of setCookie) {
      const pair = String(line).split(';')[0];
      const eq = pair.indexOf('=');
      if (eq > 0) cookies[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
    }
  }
  return { code, message: (json.data && json.data.message) || json.message || '', cookies };
}

module.exports = {
  platform: 'bilibili',
  displayName: '哔哩哔哩',
  isLoggedIn,
  account,
  search,
  hot,
  playUrl,
  lyric,
  qrCreate,
  qrPoll,
  folders,
  folderTracks,
};
