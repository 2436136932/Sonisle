'use strict';
/**
 * QQ 音乐适配器（对应 Android 端 QqMusicPlatform.kt）。
 * 公开 Web 接口 u.y.qq.com，未登录也能搜索与播放免费歌曲；
 * 会员歌曲需要 y.qq.com 的登录 Cookie（uin + qm_keyst / qqmusic_key）。
 */

const { request, parseJson, qs } = require('../http');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const REFERER = 'https://y.qq.com/';

const QUALITY_PREFIX = {
  lossless: 'F000',
  hires: 'RS01',
  exhigh: 'M800',
  higher: 'M500',
  standard: 'C400',
};

const QUALITY_LABEL = {
  lossless: '无损',
  hires: 'Hi-Res',
  exhigh: '320 kbps',
  higher: '128 kbps',
  standard: '标准',
};

function coverOf(albumMid) {
  return albumMid ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${albumMid}_1.jpg` : '';
}

function toTrack(item) {
  if (!item) return null;
  const mid = item.mid || item.songmid;
  if (!mid) return null;
  const singers = Array.isArray(item.singer)
    ? item.singer.map((s) => s && s.name).filter(Boolean).join(' / ')
    : item.singername || '';
  const album = item.album || {};
  return {
    platform: 'qq',
    id: mid,
    name: item.name || item.songname || item.title || '',
    artists: singers,
    album: album.name || item.albumname || '',
    albumId: album.mid || item.albummid || '',
    cover: coverOf(album.mid || item.albummid),
    duration: (Number(item.interval) || 0) * 1000,
    vip: Boolean(item.pay && Number(item.pay.pay_play) === 1),
    extra: { mediaMid: (item.file && item.file.media_mid) || mid },
  };
}

function cookieHeader(session) {
  return Object.entries(session || {})
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

async function musicuGet(payload, session) {
  const url =
    'https://u.y.qq.com/cgi-bin/musicu.fcg?' +
    qs({ format: 'json', g_tk: 5381, data: JSON.stringify(payload) });
  const headers = { 'User-Agent': UA, Referer: REFERER };
  const cookie = cookieHeader(session);
  if (cookie) headers.Cookie = cookie;
  const res = await request(url, { headers });
  return parseJson(res.body.toString('utf8')) || {};
}

async function musicuPost(payload, session) {
  const headers = {
    'User-Agent': UA,
    Referer: REFERER,
    'Content-Type': 'application/json',
  };
  const cookie = cookieHeader(session);
  if (cookie) headers.Cookie = cookie;
  const res = await request('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  return parseJson(res.body.toString('utf8')) || {};
}

function isLoggedIn(session) {
  const s = session || {};
  const uin = s.uin || s.wxuin || '';
  const key = s.qm_keyst || s.qqmusic_key || s.qqmusic_key_1 || '';
  return Boolean(uin && uin !== '0' && key);
}

function account(session) {
  const s = session || {};
  if (!isLoggedIn(s)) return { platform: 'qq', loggedIn: false };
  const uin = s.uin || s.wxuin || '';
  const nickname = s.qq_nickname || s.nick || s.euin || '';
  return {
    platform: 'qq',
    loggedIn: true,
    userId: uin,
    nickname: nickname || `QQ ${uin}`,
    avatar: uin ? `https://q1.qlogo.cn/g?b=qq&nk=${uin}&s=100` : '',
    vipLabel: '',
  };
}

async function detail(mid) {
  const url =
    'https://c.y.qq.com/v8/fcg-bin/fcg_play_single_song.fcg?' +
    qs({ songmid: mid, format: 'json', platform: 'yqq.json', needNewCode: 1 });
  const res = await request(url, { headers: { 'User-Agent': UA, Referer: REFERER } });
  const body = parseJson(res.body.toString('utf8')) || {};
  const item = (body.data || [])[0];
  return item ? toTrack(item) : null;
}

async function smartbox(keyword) {
  const url =
    'https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?' +
    qs({
      key: keyword,
      format: 'json',
      g_tk: 5381,
      inCharset: 'utf-8',
      outCharset: 'utf-8',
      utf8: 1,
    });
  const res = await request(url, { headers: { 'User-Agent': UA, Referer: REFERER } });
  const body = parseJson(res.body.toString('utf8')) || {};
  const list = (body.data && body.data.song && body.data.song.itemlist) || [];
  const base = list.map((s) => ({
    platform: 'qq',
    id: s.mid,
    name: s.name || '',
    artists: s.singer || '',
    album: '',
    albumId: '',
    cover: '',
    duration: 0,
    vip: false,
    extra: { mediaMid: s.mid },
  }));
  // 补全专辑、时长、音质信息（smartbox 只给 mid / 歌名 / 歌手）
  const enriched = await Promise.all(
    base.slice(0, 12).map(async (t) => {
      try {
        const full = await detail(t.id);
        return full ? Object.assign(full, { extra: { mediaMid: full.extra.mediaMid || t.id } }) : t;
      } catch {
        return t;
      }
    })
  );
  return enriched.concat(base.slice(12));
}

async function search(keyword, { limit = 30, offset = 0, session = null } = {}) {
  // 未登录时 QQ 的桌面搜索接口会返回空列表（需要登录票据），
  // 改用 smartbox 联想接口 + 单曲详情补全，保证匿名也能搜到歌。
  if (!isLoggedIn(session)) {
    const list = await smartbox(keyword);
    return list.slice(offset, offset + limit);
  }
  const payload = {
    req_1: {
      method: 'DoSearchForQQMusicDesktop',
      module: 'music.search.SearchCgiService',
      param: {
        num_per_page: limit,
        page_num: Math.floor(offset / Math.max(limit, 1)) + 1,
        query: keyword,
        search_type: 0,
      },
    },
  };
  const body = await musicuGet(payload, session);
  const list =
    (body.req_1 && body.req_1.data && body.req_1.data.body && body.req_1.data.body.song &&
      body.req_1.data.body.song.list) ||
    [];
  if (!list.length) return smartbox(keyword).then((l) => l.slice(offset, offset + limit));
  return list.map(toTrack).filter(Boolean);
}

async function hot({ limit = 30, offset = 0 } = {}) {
  const payload = {
    comm: { ct: 24, cv: 0 },
    req_1: {
      module: 'musicToplist.ToplistInfoServer',
      method: 'GetDetail',
      param: { topId: 62, offset, num: limit, period: '' },
    },
  };
  const body = await musicuGet(payload);
  const songs =
    (body.req_1 && body.req_1.data && body.req_1.data.data && body.req_1.data.data.song) || [];
  return songs
    .map((item) => {
      if (!item || !item.songId) return null;
      return {
        platform: 'qq',
        id: String(item.songId),
        name: item.title || '',
        artists: item.singerName || '',
        album: item.albumName || '',
        cover: item.cover || coverOf(item.albumMid),
        duration: 0,
        vip: false,
        extra: { mediaMid: item.albumMid || String(item.songId) },
      };
    })
    .filter(Boolean);
}

async function playUrl(track, level, session) {
  const mid = track.id;
  const mediaMid = (track.extra && track.extra.mediaMid) || mid;
  const prefix = QUALITY_PREFIX[level] || 'C400';
  const uin = (session && (session.uin || session.wxuin)) || '0';
  const payload = {
    comm: { ct: 24, cv: 0, uin: uin || '0' },
    req: {
      module: 'vkey.GetVkeyServer',
      method: 'CgiGetVkey',
      param: {
        guid: '10000',
        songmid: [mid],
        songtype: [0],
        uin: uin || '0',
        loginflag: 1,
        platform: '20',
        filename: [`${prefix}${mediaMid}${mid}.mp3`],
      },
    },
  };
  const body = await musicuPost(payload, session);
  const data = (body.req && body.req.data) || {};
  const info = (data.midurlinfo || [])[0] || {};
  const purl = info.purl || '';
  const resultCode = Number(info.result) || 0;
  if (!purl) {
    const vip = resultCode === 101404 || resultCode === 104003;
    return {
      ok: false,
      platform: 'qq',
      code: resultCode,
      reason: vip
        ? 'QQ 音乐需要会员权益或登录票据才能播放这首歌'
        : 'QQ 音乐未返回可播放地址（可能是版权限制）',
      vipRequired: vip,
    };
  }
  const sip = (data.sip || [])[0] || '';
  const url = purl.startsWith('http') ? purl : sip + purl;
  return {
    ok: Boolean(url.startsWith('http')),
    platform: 'qq',
    url,
    br: 0,
    type: 'mp3',
    level,
    qualityLabel: QUALITY_LABEL[level] || '标准',
    trial: false,
  };
}

async function lyric(track) {
  const url =
    'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?' +
    qs({ songmid: track.id, format: 'json', nobase64: 1, g_tk: 5381 });
  const res = await request(url, {
    headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/portal/player.html' },
  });
  const body = parseJson(res.body.toString('utf8')) || {};
  const decode = (s) => (s ? Buffer.from(String(s), 'base64').toString('utf8') : '');
  const raw = body.lyric || '';
  const trans = body.trans || '';
  return {
    lrc: raw.includes('[') ? raw : decode(raw),
    tlyric: trans.includes('[') ? trans : decode(trans),
  };
}

async function playlistTracks(id, { limit = 500, offset = 0 } = {}) {
  const url =
    'https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?' +
    qs({
      disstid: id,
      type: 1,
      json: 1,
      utf8: 1,
      onlysong: 0,
      format: 'json',
      g_tk: 5381,
    });
  const res = await request(url, {
    headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/n/ryqq/playlist/' + id },
  });
  const body = parseJson(res.body.toString('utf8')) || {};
  const cd = (body.cdlist || [])[0] || {};
  const songs = (cd.songlist || []).map(toTrack).filter(Boolean);
  return {
    playlist: {
      id,
      name: cd.dissname || '',
      cover: cd.logo || '',
      description: cd.desc || '',
      creator: cd.nickname || '',
      trackCount: Number(cd.song_count) || songs.length,
      playCount: Number(cd.visitnum) || 0,
      platform: 'qq',
      tracks: songs.slice(offset, offset + limit),
    },
  };
}

async function favorites(session) {
  if (!isLoggedIn(session)) throw new Error('请先登录 QQ 音乐');
  const uin = session.uin || session.wxuin || '';
  const encryptUin =
    session.encrypt_uin ||
    Buffer.concat([Buffer.alloc(3), Buffer.from(String(uin), 'utf8')]).toString('base64');
  const payload = {
    comm: { ct: 24, cv: 0, uin },
    req_1: {
      module: 'music.srfDissInfo.DissInfo',
      method: 'CgiGetDiss',
      param: {
        disstid: 0,
        dirid: 201,
        tag: true,
        song_begin: 0,
        song_num: 500,
        userinfo: true,
        orderlist: true,
        encrypt_uin: encryptUin,
        uin,
      },
    },
  };
  const body = await musicuPost(payload, session);
  const req = body.req_1 || {};
  if (req.code && Number(req.code) !== 0) throw new Error(`QQ 音乐收藏请求被拒（${req.code}）`);
  const data = req.data || {};
  if (data.code && Number(data.code) !== 0) {
    throw new Error(`QQ 音乐收藏读取失败（${data.code}${data.msg ? ' ' + data.msg : ''}）`);
  }
  return (data.songlist || []).map(toTrack).filter(Boolean);
}

module.exports = {
  platform: 'qq',
  displayName: 'QQ 音乐',
  isLoggedIn,
  account,
  search,
  hot,
  playUrl,
  lyric,
  favorites,
  playlistTracks,
  QUALITY_LABEL,
};
