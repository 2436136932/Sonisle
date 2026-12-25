'use strict';
/* Sonisle Web — 多平台前端（网易云 / QQ 音乐 / 哔哩哔哩），对齐 Android 端能力。 */

(() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const PLATFORMS = {
    netease: { name: '网易云', full: '网易云音乐', cls: 'ne' },
    qq: { name: 'QQ 音乐', full: 'QQ 音乐', cls: 'qq' },
    bilibili: { name: '哔哩哔哩', full: '哔哩哔哩', cls: 'bili' },
  };

  const QUALITY_LABEL = {
    standard: '标准',
    higher: '较高',
    exhigh: '极高',
    lossless: '无损',
    hires: 'Hi-Res',
  };

  // 这些偏好随 data/settings.json 保存，跟着便携目录一起迁移。
  // 不再使用 localStorage：页面每次启动的端口不同，localStorage 的 origin 也会变。
  const DEFAULT_UI_PREFS = {
    quality: 'exhigh',
    volume: 0.8,
    repeat: 'off',
    shuffle: false,
    likesTab: 'netease',
    skipUpdate: '',
    lyricOffsets: {},
  };

  let apiToken = '';

  const PLACEHOLDER =
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300">' +
        '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
        '<stop offset="0" stop-color="#232a38"/><stop offset="1" stop-color="#141821"/>' +
        '</linearGradient></defs><rect width="300" height="300" fill="url(#g)"/>' +
        '<text x="150" y="165" font-size="64" fill="#3c4759" text-anchor="middle" font-family="sans-serif">♪</text></svg>'
    );

  const state = {
    queue: [],
    index: -1,
    current: null,
    requested: null,
    playing: false,
    quality: DEFAULT_UI_PREFS.quality,
    volume: DEFAULT_UI_PREFS.volume,
    repeat: DEFAULT_UI_PREFS.repeat,
    shuffle: DEFAULT_UI_PREFS.shuffle,
    liked: new Set(),
    platforms: { netease: {}, qq: {}, bilibili: {} },
    lyricLines: [],
    lyricIndex: -1,
    // 歌词时间轴偏移（毫秒），正值让歌词整体延后；按曲目分别保存
    lyricOffsetMs: 0,
    // 与安卓端对应的用户设置，持久化在本地服务端（data/settings.json）。
    settings: {
      cacheLimit: 400,
      autoSkip: false,
      ui: { ...DEFAULT_UI_PREFS, lyricOffsets: {} },
    },
    // 睡眠定时：off / duration（按分钟）/ song（播完当前歌曲）
    sleepMode: 'off',
    sleepEndsAt: 0,
    sleepTimerId: null,
    // 更新检查结果，供「发布页」按钮取链接
    updateInfo: null,
    // 服务端模式与桌面端专属能力。独立网页服务默认隐藏更新包下载入口。
    updateConfig: {
      mode: (window.sonisleHost && window.sonisleHost.restartForUpdate) ? 'desktop' : 'web',
      showDownload: Boolean(window.sonisleHost && window.sonisleHost.restartForUpdate),
      downloadAvailable: Boolean(window.sonisleHost && window.sonisleHost.restartForUpdate),
      restartAvailable: false,
    },
    loadingSong: false,
    lastSkipGuard: 0,
    failStreak: 0,
    searchPlatform: 'all',
    substituteSource: null,
    substituteOrigin: null,
    substituteCandidates: [],
    topPlatform: 'netease',
    libraryTab: 'netease',
    queueSearch: '',
    // 启动恢复队列后，等到首曲元数据加载完成再跳到这个位置（毫秒）。
    resumeSeekMs: 0,
    savedPlayback: null,
  };

  const audio = new Audio();
  audio.preload = 'metadata';
  audio.volume = state.volume;
  // 听歌上报状态：与 Android PlaybackService 的阈值一致（30 秒，短歌一半）。
  const scrobble = {
    key: '',
    track: null,
    played: 0,
    total: 0,
    reported: false,
  };

  /* ------------------------------ utils ------------------------------ */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function fmtTime(ms) {
    if (!ms || ms < 0) return '0:00';
    const total = Math.floor(ms / 1000);
    return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
  }

  function fmtCount(n) {
    if (!n) return '0';
    if (n >= 100000000) return (n / 100000000).toFixed(1) + '亿';
    if (n >= 10000) return (n / 10000).toFixed(1) + '万';
    return String(n);
  }

  function img(url, size = 300) {
    if (!url) return PLACEHOLDER;
    return (
      '/api/img?url=' + encodeURIComponent(url) + '&size=' + size +
      (apiToken ? '&token=' + encodeURIComponent(apiToken) : '')
    );
  }

  let toastTimer = null;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  async function api(path, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (apiToken) headers['X-Sonisle-Token'] = apiToken;
    const res = await fetch(path, Object.assign({}, opts, { headers }));
    let data = null;
    try {
      data = await res.json();
    } catch {
      throw new Error('服务返回异常');
    }
    if (data && data.ok === false && data.error && res.status >= 400) {
      const err = new Error(data.error);
      err.data = data;
      throw err;
    }
    return data;
  }

  function canDownloadUpdate(info = state.updateConfig) {
    const cfg = state.updateConfig || {};
    const data = info || {};
    return Boolean((cfg.showDownload === true) && (data.downloadAvailable !== false));
  }

  function canRestartUpdate(info = state.updateConfig) {
    const cfg = state.updateConfig || {};
    const data = info || {};
    return Boolean((cfg.mode === 'desktop') && (data.restartAvailable !== false) &&
      window.sonisleHost && typeof window.sonisleHost.restartForUpdate === 'function');
  }

  async function loadUpdateConfig() {
    try {
      const cfg = await api('/api/config');
      if (cfg && cfg.ok && cfg.update) {
        state.updateConfig = Object.assign({}, state.updateConfig, cfg, cfg.update);
        return cfg;
      }
    } catch {
      /* 没有 /api/config 的旧服务退回宿主能力判断 */
    }
    return state.updateConfig;
  }

  const view = () => $('#view');
  const setHtml = (h) => { view().innerHTML = h; };
  const loadingHtml = () =>
    '<div class="skeleton">' +
    '<div class="sk-grid">' +
    Array.from({ length: 8 }, () => '<div><div class="sk-card"></div><div class="sk-line" style="margin-top:10px"></div></div>').join('') +
    '</div></div>';

  const loadingRows = (n = 8) =>
    '<div class="skeleton">' + Array.from({ length: n }, () => '<div class="sk-row"></div>').join('') + '</div>';

  const platOf = (t) => (t && t.platform) || 'netease';
  const platMeta = (p) => PLATFORMS[p] || PLATFORMS.netease;

  function platTag(p) {
    const m = platMeta(p);
    return '<span class="ptag ' + m.cls + '">' + esc(m.name) + '</span>';
  }

  function streamSrc(track, level) {
    const params = new URLSearchParams({
      platform: platOf(track),
      id: String(track.id),
      level,
    });
    if (track.extra && track.extra.mediaMid) params.set('mediaMid', track.extra.mediaMid);
    if (track.name) params.set('name', track.name);
    if (track.artists) params.set('artists', track.artists);
    if (apiToken) params.set('token', apiToken);
    return '/api/stream?' + params.toString();
  }

  function urlQuery(track, level) {
    const params = new URLSearchParams({
      platform: platOf(track),
      id: String(track.id),
      level,
    });
    if (track.extra && track.extra.mediaMid) params.set('mediaMid', track.extra.mediaMid);
    return '/api/song/url?' + params.toString();
  }

  /* ------------------------------ router ------------------------------ */

  function parseRoute() {
    const raw = (location.hash || '#/discover').slice(1);
    const [pathPart, query] = raw.split('?');
    const parts = pathPart.split('/').filter(Boolean);
    return { name: parts[0] || 'discover', id: parts[1] || '', params: new URLSearchParams(query || '') };
  }

  function go(hash) {
    if (location.hash === hash) render();
    else location.hash = hash;
  }

  function markNav(name) {
    $$('[data-route]').forEach((a) => {
      a.classList.toggle('active', a.getAttribute('data-route').replace('#/', '') === name);
    });
  }

  async function render() {
    const r = parseRoute();
    markNav(r.name);
    view().scrollTop = 0;
    closeNowPlaying();
    try {
      switch (r.name) {
        case 'discover': await renderDiscover(); break;
        case 'toplist': await renderToplist(r.params.get('p') || 'netease'); break;
        case 'search': await renderSearch(r.params.get('q') || '', r.params.get('p') || state.searchPlatform, Number(r.params.get('type') || 1)); break;
        case 'playlist': await renderPlaylist(r.id, r.params.get('p') || 'netease'); break;
        case 'album': await renderAlbum(r.id); break;
        case 'artist': await renderArtist(r.id); break;
        case 'daily': await renderDaily(); break;
        case 'likes': await renderLikes(); break;
        case 'record': await renderRecord(); break;
        case 'albums': await renderAlbums(); break;
        case 'cloud': await renderCloud(); break;
        case 'radio': await renderRadio(r.id || r.params.get('id') || ''); break;
        case 'settings': await renderSettings(); break;
        case 'library': await renderLibrary(); break;
        case 'biliFolder': await renderBiliFolder(r.id, r.params.get('name') || '收藏夹'); break;
        default: await renderDiscover();
      }
    } catch (e) {
      console.error(e);
      setHtml('<div class="empty">加载失败：' + esc(e.message) + '</div>');
    }
  }

  /* ------------------------------ cards ------------------------------ */

  function cardHtml(item, kind, platform = 'netease') {
    const cover = item.cover || '';
    const sub =
      kind === 'playlist'
        ? fmtCount(item.playCount) + ' 次播放'
        : kind === 'album'
        ? esc(item.artist || '')
        : esc(item.creator || '');
    return (
      '<div class="card" data-kind="' + kind + '" data-id="' + item.id + '" data-platform="' + platform + '">' +
        '<div class="cover"><img loading="lazy" src="' + img(cover, 400) + '" alt="" />' +
          '<button class="play-fab" data-act="play-card" data-kind="' + kind + '" data-id="' + item.id + '" data-platform="' + platform + '">' +
            '<svg><use href="#i-play"/></svg></button>' +
        '</div>' +
        '<div class="c-name">' + esc(item.name) + '</div>' +
        '<div class="c-sub">' + sub + '</div>' +
      '</div>'
    );
  }

  /* ------------------------------ discover ------------------------------ */

  async function renderDiscover() {
    setHtml(loadingHtml());
    const [pers, albums, tops, qqHot, biliHot] = await Promise.all([
      api('/api/personalized?limit=18').catch(() => ({ list: [] })),
      api('/api/album/new?limit=12').catch(() => ({ albums: [] })),
      api('/api/toplists').catch(() => ({ list: [] })),
      api('/api/hot?platform=qq&limit=10').catch(() => ({ songs: [] })),
      api('/api/hot?platform=bilibili&limit=10').catch(() => ({ songs: [] })),
    ]);

    let html = '';
    const anyLogged = ['netease', 'qq', 'bilibili'].some((k) => state.platforms[k] && state.platforms[k].loggedIn);
    if (!anyLogged) {
      html +=
        '<div class="login-banner">' +
        '<div class="lb-text"><b>还没登录？</b><span>三个平台账号互相独立：网易云、QQ 音乐、哔哩哔哩分别登录后可看歌单与收藏</span></div>' +
        '<div class="lb-actions">' +
        '<button class="pill primary" data-act="open-login" data-platform="netease">登录网易云</button>' +
        '<button class="pill" data-act="open-login" data-platform="qq">登录 QQ 音乐</button>' +
        '<button class="pill" data-act="open-login" data-platform="bilibili">登录哔哩哔哩</button>' +
        '</div></div>';
    }
    if ((pers.list || []).length) {
      html +=
        '<div class="section"><div class="section-head"><h2>推荐歌单</h2>' +
        '<span class="more">按你的口味推荐</span></div><div class="grid-cards">' +
        pers.list.map((x) => cardHtml(x, 'playlist')).join('') + '</div></div>';
    }
    if ((tops.list || []).length) {
      html +=
        '<div class="section"><div class="section-head"><h2>排行榜</h2>' +
        '<a class="more" href="#/toplist">查看全部</a></div><div class="row-scroll">' +
        tops.list.slice(0, 6).map((t) =>
          cardHtml({ id: t.id, name: t.name, cover: t.cover, creator: t.updateFrequency || '榜单' }, 'playlist')).join('') +
        '</div></div>';
    }
    if ((albums.albums || []).length) {
      html +=
        '<div class="section"><div class="section-head"><h2>新碟上架</h2></div><div class="row-scroll">' +
        albums.albums.map((a) => cardHtml(a, 'album')).join('') + '</div></div>';
    }
    if ((qqHot.songs || []).length) {
      html +=
        '<div class="section"><div class="section-head"><h2>QQ 音乐热歌</h2>' +
        '<a class="more" href="#/toplist?p=qq">更多</a></div>' + trackTable(qqHot.songs.slice(0, 10)) + '</div>';
    }
    if ((biliHot.songs || []).length) {
      html +=
        '<div class="section"><div class="section-head"><h2>哔哩哔哩音乐区</h2>' +
        '<a class="more" href="#/toplist?p=bilibili">更多</a></div>' + trackTable(biliHot.songs.slice(0, 10)) + '</div>';
    }
    setHtml(html || '<div class="empty">暂时没有拿到推荐内容</div>');
    window.__viewSongs = [];
  }

  /* ------------------------------ toplist ------------------------------ */

  async function renderToplist(platform) {
    state.topPlatform = platform;
    setHtml(loadingHtml());
    const tabs =
      '<div class="tabs" style="max-width:420px;margin-bottom:16px">' +
      ['netease', 'qq', 'bilibili']
        .map((p) =>
          '<button class="tab' + (p === platform ? ' active' : '') + '" data-act="top-platform" data-platform="' + p + '">' +
          platMeta(p).name + '</button>')
        .join('') + '</div>';

    if (platform === 'qq' || platform === 'bilibili') {
      const data = await api('/api/hot?platform=' + platform + '&limit=60');
      setHtml(
        '<div class="section"><div class="section-head"><h2>排行榜</h2>' +
        '<span class="more">' + platMeta(platform).name + ' 热门</span></div>' +
        tabs + trackTable(data.songs || []) + '</div>'
      );
      window.__viewSongs = data.songs || [];
      return;
    }
    const data = await api('/api/toplists');
    setHtml(
      '<div class="section"><div class="section-head"><h2>排行榜</h2><span class="more">官方榜单</span></div>' +
      tabs +
      '<div class="grid-cards">' +
      (data.list || []).map((t) => cardHtml({ id: t.id, name: t.name, cover: t.cover, creator: t.updateFrequency || '' }, 'playlist')).join('') +
      '</div></div>'
    );
  }

  /* ------------------------------ track table ------------------------------ */

  let groupSeq = 0;
  window.__groups = window.__groups || {};

  function trackRow(song, idx, group) {
    const p = platOf(song);
    const display = highlightedTrack();
    const isPlaying = Boolean(display) && String(display.id) === String(song.id) && platOf(display) === p;
    const liked = p === 'netease' && state.liked.has(Number(song.id));
    const vip = song.vip || song.fee === 1 || song.fee === 4 || song.fee === 8;
    const swapBadge = isPlaying && state.substituteSource
      ? '<span class="tag sub">换源 · ' + esc(platMeta(state.substituteSource).name) + '</span>'
      : '';
    const sub = [song.artists || '', song.album || ''].filter(Boolean).join(' · ');
    return (
      '<div class="track' + (isPlaying ? ' playing' : '') + '" data-id="' + esc(song.id) + '" data-index="' + idx + '" data-platform="' + p + '" data-group="' + group + '">' +
        '<div class="idx">' + (idx + 1) + '</div>' +
        '<div class="t-cover">' + (song.cover ? '<img src="' + img(song.cover, 120) + '" alt="" loading="lazy" />' : '') + '</div>' +
        '<div class="t-main">' +
          '<div class="t-title-row">' +
            '<span class="t-name" title="' + esc(song.name) + '">' + esc(song.name) + '</span>' +
            platTag(p) +
            (vip ? '<span class="tag vip">VIP</span>' : '') +
            swapBadge +
          '</div>' +
          '<span class="t-sub">' + esc(sub) + '</span>' +
        '</div>' +
        '<div class="t-artist">' + esc(song.artists || '') + '</div>' +
        '<div class="t-album">' + esc(song.album || '') + '</div>' +
        '<div class="t-dur">' + fmtTime(song.duration) + '</div>' +
        '<div class="t-acts">' +
          (p === 'netease'
            ? '<button class="icon-btn small" data-act="like" data-id="' + song.id + '" title="喜欢">' +
              '<svg><use href="#' + (liked ? 'i-heart' : 'i-heart-o') + '"/></svg></button>'
            : '') +
          '<button class="icon-btn small" data-act="download" data-index="' + idx + '" title="下载">' +
            '<svg><use href="#i-down"/></svg></button>' +
          '<button class="icon-btn small" data-act="add-queue" data-index="' + idx + '" title="加入播放列表">' +
            '<svg><use href="#i-plus"/></svg></button>' +
        '</div>' +
      '</div>'
    );
  }

  /** 每张表登记到 window.__groups，同一页面可以有多张互不干扰的表。 */
  function trackTable(songs) {
    if (!songs || !songs.length) return '<div class="empty">没有歌曲</div>';
    const gid = 'g' + ++groupSeq;
    window.__groups[gid] = songs.slice();
    window.__viewSongs = songs;
    window.__lastGroup = gid;
    return '<div class="tracks" data-group="' + gid + '">' + songs.map((s, i) => trackRow(s, i, gid)).join('') + '</div>';
  }

  function songsOf(el) {
    if (!el) return window.__viewSongs || [];
    if (el.dataset && el.dataset.groupRef) return window.__groups[el.dataset.groupRef] || [];
    const groupEl = el.closest ? el.closest('[data-group]') : null;
    if (groupEl) return window.__groups[groupEl.dataset.group] || [];
    return window.__viewSongs || [];
  }

  /* ------------------------------ playlist / album / artist ------------------------------ */

  async function renderPlaylist(id, platform) {
    setHtml(loadingHtml());
    if (platform === 'qq') {
      const data = await api('/api/playlist?platform=qq&id=' + encodeURIComponent(id));
      const pl = data.playlist;
      setHtml(playlistHeader(pl, 'PLAYLIST') + trackTable(pl.tracks));
      window.__viewSongs = pl.tracks;
      return;
    }
    const data = await api('/api/playlist?id=' + encodeURIComponent(id));
    const pl = data.playlist;
    setHtml(playlistHeader(pl, 'PLAYLIST') + trackTable(pl.tracks || []));
    window.__viewSongs = pl.tracks || [];
  }

  function playlistHeader(pl, kicker) {
    return (
      '<div class="pl-head">' +
        '<div class="pl-cover"><img src="' + img(pl.cover, 500) + '" alt="" /></div>' +
        '<div class="pl-info">' +
          '<div class="pl-kicker">' + kicker + '</div>' +
          '<div class="pl-title">' + esc(pl.name) + '</div>' +
          '<div class="pl-meta">' +
            (pl.creator ? '<span>' + esc(pl.creator) + '</span>' : '') +
            '<span>' + (pl.trackCount || (pl.tracks || []).length) + ' 首</span>' +
            (pl.playCount ? '<span>' + fmtCount(pl.playCount) + ' 次播放</span>' : '') +
          '</div>' +
          (pl.description ? '<div class="pl-desc">' + esc(pl.description) + '</div>' : '') +
          '<div class="pl-actions">' +
            '<button class="pill primary" data-act="play-all">播放全部</button>' +
            '<button class="pill" data-act="queue-all">加入播放列表</button>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  async function renderAlbum(id) {
    setHtml(loadingHtml());
    const data = await api('/api/album?id=' + encodeURIComponent(id));
    const al = data.album;
    setHtml(playlistHeader({
      name: al.name, cover: al.cover, creator: al.artist, trackCount: al.size,
      description: al.company ? '发行：' + al.company : '', playCount: 0,
    }, 'ALBUM') + trackTable(data.songs || []));
    window.__viewSongs = data.songs || [];
  }

  async function renderArtist(id) {
    setHtml(loadingHtml());
    const data = await api('/api/artist?id=' + encodeURIComponent(id));
    const ar = data.artist;
    setHtml(
      '<div class="pl-head">' +
        '<div class="pl-cover"><img src="' + img(ar.cover, 500) + '" alt="" /></div>' +
        '<div class="pl-info"><div class="pl-kicker">ARTIST</div>' +
        '<div class="pl-title">' + esc(ar.name) + '</div>' +
        '<div class="pl-meta"><span>' + ar.musicSize + ' 首单曲</span><span>' + ar.albumSize + ' 张专辑</span>' +
        '<span>' + fmtCount(ar.fansCount) + ' 粉丝</span></div>' +
        '<div class="pl-desc">' + esc(ar.briefDesc || '') + '</div>' +
        '<div class="pl-actions"><button class="pill primary" data-act="play-all">播放热门</button></div></div></div>' +
      '<div class="section"><div class="section-head"><h2>热门单曲</h2></div>' + trackTable(data.songs || []) + '</div>' +
      ((data.albums || []).length
        ? '<div class="section"><div class="section-head"><h2>专辑</h2></div><div class="grid-cards">' +
          data.albums.map((a) => cardHtml(a, 'album')).join('') + '</div></div>'
        : '')
    );
    window.__viewSongs = data.songs || [];
  }

  /* ------------------------------ search ------------------------------ */

  const SEARCH = {
    q: '',
    platform: 'all',
    type: 1,
    page: 1,
    groups: { netease: [], qq: [], bilibili: [] },
    hasMore: {},
    totals: {},
    loading: false,
  };

  function mergeSongs(oldList, newList) {
    const seen = new Set(oldList.map((s) => platOf(s) + ':' + s.id));
    const out = oldList.slice();
    for (const s of newList) {
      const k = platOf(s) + ':' + s.id;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(s);
    }
    return out;
  }

  function paintSearch() {
    const body = $('#searchBody');
    if (!body) return;
    const order = SEARCH.platform === 'all' ? ['netease', 'qq', 'bilibili'] : [SEARCH.platform];
    let html = '';
    let total = 0;
    for (const key of order) {
      const songs = SEARCH.groups[key] || [];
      total += songs.length;
      if (!songs.length) continue;
      const tot = SEARCH.totals[key] || 0;
      const badge = tot && tot > songs.length ? songs.length + ' / ' + tot : String(songs.length);
      html +=
        '<div class="section"><div class="section-head"><h2>' + platMeta(key).name + '</h2>' +
        '<span class="more">' + badge + ' 首</span></div>' + trackTable(songs) + '</div>';
    }
    if (!total) html = '<div class="empty">没有找到结果</div>';

    const anyMore = Object.keys(SEARCH.hasMore).some((k) => SEARCH.hasMore[k]);
    html +=
      '<div class="search-foot">' +
      '<button class="pill primary" data-act="search-more"' + (anyMore ? '' : ' disabled') + '>' +
      (anyMore ? '加载更多' : '已全部加载') + '</button>' +
      '<span class="muted" id="searchCount">已显示 ' + total + ' 首</span>' +
      '</div>';

    body.innerHTML = html;
    window.__viewSongs = Object.values(SEARCH.groups).flat();
  }

  async function loadSearchPage(append) {
    const body = $('#searchBody');
    if (!body || SEARCH.loading) return;
    SEARCH.loading = true;
    const btn = body.querySelector('[data-act="search-more"]');
    if (append && btn) {
      btn.disabled = true;
      btn.textContent = '加载中…';
    }

    const limit = 30;
    const offset = append ? SEARCH.page * limit : 0;
    const before = Object.keys(SEARCH.groups).reduce((n, k) => n + SEARCH.groups[k].length, 0);

    try {
      const data = await api(
        '/api/search?platform=' + SEARCH.platform +
        '&keywords=' + encodeURIComponent(SEARCH.q) +
        '&type=' + SEARCH.type +
        '&limit=' + limit +
        '&offset=' + offset
      );

      if (SEARCH.platform === 'all') {
        for (const key of ['netease', 'qq', 'bilibili']) {
          const list = ((data.groups || {})[key]) || [];
          SEARCH.groups[key] = append ? mergeSongs(SEARCH.groups[key], list) : list.slice();
        }
        SEARCH.hasMore = data.hasMore || {};
        SEARCH.totals = data.totals || {};
      } else {
        const key = SEARCH.platform;
        const list = data.songs || [];
        SEARCH.groups[key] = append ? mergeSongs(SEARCH.groups[key], list) : list.slice();
        SEARCH.hasMore = { [key]: Boolean(data.hasMore || data.more) };
        SEARCH.totals = { [key]: (data.counts && data.counts.songs) || 0 };
      }
      SEARCH.page = append ? SEARCH.page + 1 : 1;
    } catch (e) {
      toast('搜索失败：' + e.message);
      SEARCH.loading = false;
      return;
    }
    SEARCH.loading = false;

    const after = Object.keys(SEARCH.groups).reduce((n, k) => n + SEARCH.groups[k].length, 0);
    if (append && after === before) {
      // 平台没有返回新内容（已经到底，或该平台不支持翻页）
      SEARCH.hasMore = {};
      paintSearch();
      toast('没有更多结果了');
      return;
    }
    paintSearch();
  }

  async function renderSearch(keyword, platform, type) {
    const q = keyword || '';
    state.searchPlatform = platform;
    SEARCH.q = q;
    SEARCH.platform = platform;
    SEARCH.type = type || 1;
    SEARCH.page = 1;
    SEARCH.groups = { netease: [], qq: [], bilibili: [] };
    SEARCH.hasMore = {};
    SEARCH.totals = {};

    const plats = [
      ['netease', '网易云'],
      ['qq', 'QQ 音乐'],
      ['bilibili', '哔哩哔哩'],
      ['all', '全部平台'],
    ];
    const platTabs =
      '<div class="tabs" style="max-width:520px;margin-bottom:14px">' +
      plats.map(([p, label]) =>
        '<button class="tab' + (p === platform ? ' active' : '') + '" data-act="search-platform" data-platform="' + p + '">' +
        label + '</button>').join('') + '</div>';

    if (!q) {
      setHtml(
        '<div class="section"><div class="section-head"><h2>搜索</h2></div>' + platTabs +
        '<div class="empty">输入关键词，一次查询三个平台</div></div>'
      );
      return;
    }

    setHtml(
      '<div class="section"><div class="section-head"><h2>“' + esc(q) + '” 的搜索结果</h2>' +
      '<span class="more">' + (platform === 'all' ? '三平台并发' : platMeta(platform).name) + '</span></div>' +
      platTabs + '<div id="searchBody">' + loadingHtml() + '</div></div>'
    );

    await loadSearchPage(false);
    // 电台区独立加载，失败不影响单曲结果。
    renderRadioStrip(q, platform);
  }

  /**
   * 搜索结果里的电台区。
   *
   * 安卓端的电台页是从搜索的「声音」结果进入的；桌面端搜索默认查单曲，
   * 所以这里额外查一次 type=1009，否则电台页永远没有入口。
   */
  async function renderRadioStrip(keyword, platform) {
    if (platform !== 'netease' && platform !== 'all') return;
    const data = await api(
      '/api/search?platform=netease&type=1009&limit=12&keywords=' + encodeURIComponent(keyword)
    ).catch(() => null);
    const radios = (data && data.radios) || [];
    if (!radios.length) return;
    const body = $('#searchBody');
    if (!body) return;
    const section = document.createElement('div');
    section.className = 'section';
    section.innerHTML =
      '<div class="section-head"><h2>电台</h2><span class="more">' + radios.length + ' 个</span></div>' +
      '<div class="grid-cards">' +
      radios
        .map(
          (r) =>
            '<a class="card" href="#/radio?id=' + encodeURIComponent(r.id) + '">' +
            '<div class="cover"><img loading="lazy" src="' + img(r.cover, 400) + '" alt="" /></div>' +
            '<div class="c-name">' + esc(r.name) + '</div>' +
            '<div class="c-sub">' + esc(r.creator || '') + '</div>' +
            '</a>'
        )
        .join('') +
      '</div>';
    body.appendChild(section);
  }

  /* ------------------------------ daily / library ------------------------------ */

  async function renderDaily() {
    setHtml(loadingHtml());
    if (!state.platforms.netease.loggedIn) {
      setHtml('<div class="section"><div class="section-head"><h2>每日推荐</h2></div>' +
        '<div class="empty">登录网易云后可以查看每日推荐<br/><br/>' +
        '<button class="pill primary" data-act="open-login" data-platform="netease">立即登录</button></div></div>');
      return;
    }
    const data = await api('/api/daily');
    const songs = data.songs || [];
    if (!songs.length) {
      setHtml('<div class="empty">今天还没有推荐，登录状态可能已失效</div>');
      return;
    }
    setHtml('<div class="section"><div class="section-head"><h2>每日推荐</h2>' +
      '<span class="more">' + new Date().toLocaleDateString('zh-CN') + ' · ' + songs.length + ' 首</span></div>' +
      '<div class="pl-actions" style="margin-bottom:14px"><button class="pill primary" data-act="play-all">播放全部</button></div>' +
      trackTable(songs) + '</div>');
    window.__viewSongs = songs;
  }

  async function renderLibrary() {
    setHtml(loadingHtml());
    const platforms = ['netease', 'qq', 'bilibili'];
    const labels = { netease: '网易云', qq: 'QQ 音乐', bilibili: '哔哩哔哩' };
    const active = platforms.includes(state.libraryTab) ? state.libraryTab : 'netease';

    let html = '<div class="section"><div class="section-head"><h2>我的音乐</h2>' +
      '<a class="more" href="#/likes">查看我喜欢 →</a></div>';

    html += '<div class="tabs likes-tabs lib-tabs" id="libraryTabs">';
    for (const key of platforms) {
      const p = state.platforms[key] || {};
      html +=
        '<button class="tab' + (key === active ? ' active' : '') + '" data-library-tab="' + key + '">' +
        '<span>' + labels[key] + '</span>' +
        (p.loggedIn
          ? '<span class="lt-count">' + esc((p.nickname || '已登录').slice(0, 8)) + '</span>'
          : '<span class="lt-off">未登录</span>') +
        '</button>';
    }
    html += '</div>';

    html += '<div class="acct-grid">';
    for (const key of ['netease', 'qq', 'bilibili']) {
      const p = state.platforms[key] || {};
      if (key !== active) continue;
      html +=
        '<div class="acct-card">' +
        '<div class="acct-top">' + platTag(key) +
        (p.loggedIn ? '<span class="ok">已登录</span>' : '<span class="off">未登录</span>') + '</div>' +
        (p.loggedIn
          ? '<div class="acct-name">' + esc(p.nickname || '已登录账号') + '</div>' +
            '<button class="text-btn" data-act="logout" data-platform="' + key + '">退出登录</button>'
          : '<button class="pill" data-act="open-login" data-platform="' + key + '">登录 ' + platMeta(key).name + '</button>') +
        '</div>';
    }
    html += '</div></div>';

    const ne = state.platforms.netease.loggedIn;
    const qqIn = state.platforms.qq.loggedIn;
    const biliIn = state.platforms.bilibili.loggedIn;
    if (!ne && !qqIn && !biliIn) {
      setHtml(html + '<div class="empty">登录任一平台后，这里会显示对应的收藏与歌单</div>');
      return;
    }

    if (active === 'netease' && ne) {
      const data = await api('/api/user/playlists?uid=' + state.platforms.netease.userId).catch(() => ({ playlists: [] }));
      const playlists = data.playlists || [];
      const liked = playlists.find((p) => p.name === '我喜欢的音乐');
      const others = playlists.filter((p) => p !== liked);
      html += '<div class="section"><div class="section-head"><h2>网易云歌单</h2><span class="more">' + playlists.length + ' 个</span></div><div class="grid-cards">';
      if (liked) html += cardHtml({ id: liked.id, name: '我喜欢的音乐', cover: liked.cover, creator: liked.trackCount + ' 首' }, 'playlist');
      html += others.map((p) => cardHtml({ id: p.id, name: p.name, cover: p.cover, creator: p.trackCount + ' 首' }, 'playlist')).join('');
      html += '</div></div>';
    }

    if (active === 'qq' && qqIn) {
      const data = await api('/api/favorites?platform=qq').catch(() => ({ songs: [], error: '' }));
      html += '<div class="section"><div class="section-head"><h2>QQ 音乐 · 我喜欢</h2>' +
        '<span class="more">' + (data.songs || []).length + ' 首</span></div>';
      html += (data.songs || []).length ? trackTable(data.songs) : '<div class="empty">' + esc(data.error || '没有收藏') + '</div>';
      html += '</div>';
    }

    if (active === 'bilibili' && biliIn) {
      const data = await api('/api/favorites?platform=bilibili').catch(() => ({ folders: [], error: '' }));
      html += '<div class="section"><div class="section-head"><h2>哔哩哔哩 · 收藏夹</h2>' +
        '<span class="more">' + (data.folders || []).length + ' 个</span></div><div class="grid-cards">';
      html += (data.folders || []).map((f) =>
        '<div class="card" data-kind="biliFolder" data-id="' + f.id + '" data-platform="bilibili" data-name="' + esc(f.name) + '">' +
        '<div class="cover folder-cover"><span>' + esc(f.name) + '</span></div>' +
        '<div class="c-name">' + esc(f.name) + '</div><div class="c-sub">' + f.count + ' 个内容</div></div>').join('');
      html += '</div></div>';
      if (!(data.folders || []).length && data.error) html += '<div class="empty">' + esc(data.error) + '</div>';
    }

    setHtml(html);
    window.__viewSongs = [];
  }

  function switchLibraryTab(tab) {
    if (!['netease', 'qq', 'bilibili'].includes(tab) || state.libraryTab === tab) return;
    state.libraryTab = tab;
    saveUiPreference({ libraryTab: tab });
    renderLibrary();
  }

  async function renderBiliFolder(id, name) {
    setHtml(loadingHtml());
    const data = await api('/api/favorites/bili?mediaId=' + encodeURIComponent(id) + '&page=1');
    state.biliFolder = {
      id,
      name,
      page: 1,
      songs: data.songs || [],
      hasMore: Boolean(data.hasMore),
      error: data.error || '',
    };
    paintBiliFolder();
  }

  function paintBiliFolder() {
    const f = state.biliFolder;
    if (!f) return;
    const scroll = view().scrollTop;
    const table = trackTable(f.songs);
    const gid = window.__lastGroup;
    setHtml(
      '<div class="section"><div class="section-head"><h2>' + esc(f.name) + '</h2>' +
      '<span class="more">已加载 ' + f.songs.length + ' 个内容</span></div>' +
      '<div class="pl-actions" style="margin-bottom:14px">' +
      '<button class="pill primary" data-act="play-all" data-group-ref="' + gid + '">播放全部</button>' +
      '<button class="pill" data-act="queue-all" data-group-ref="' + gid + '">加入播放列表</button>' +
      '</div>' +
      (f.songs.length ? table : '<div class="empty">' + esc(f.error || '收藏夹是空的') + '</div>') +
      (f.hasMore
        ? '<div style="text-align:center;margin-top:16px"><button class="pill" data-act="more-bili" data-group-ref="' + gid + '">加载更多（B 站单页上限 40 条）</button></div>'
        : '') +
      '</div>'
    );
    view().scrollTop = scroll;
  }

  async function loadMoreBili() {
    const f = state.biliFolder;
    if (!f || !f.hasMore) return;
    try {
      const data = await api(
        '/api/favorites/bili?mediaId=' + encodeURIComponent(f.id) + '&page=' + (f.page + 1)
      );
      f.page += 1;
      f.songs = f.songs.concat(data.songs || []);
      f.hasMore = Boolean(data.hasMore);
      paintBiliFolder();
      toast('已加载 ' + f.songs.length + ' 个内容');
    } catch (e) {
      toast(e.message);
    }
  }

  /* ------------------------------ playback ------------------------------ */

  function updateMediaSession() {
    if (!('mediaSession' in navigator) || !state.current) return;
    const s = state.current;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: s.name,
        artist: s.artists,
        album: s.album || platMeta(platOf(s)).full,
        artwork: s.cover ? [{ src: img(s.cover, 512), sizes: '512x512', type: 'image/jpeg' }] : [],
      });
      navigator.mediaSession.setActionHandler('play', () => audio.play());
      navigator.mediaSession.setActionHandler('pause', () => audio.pause());
      navigator.mediaSession.setActionHandler('previoustrack', () => prev());
      navigator.mediaSession.setActionHandler('nexttrack', () => next());
      navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (details && typeof details.seekTime === 'number' && isFinite(details.seekTime)) {
          audio.currentTime = Math.max(0, details.seekTime);
          updatePositionState();
        }
      });
      navigator.mediaSession.setActionHandler('seekforward', (details) => {
        const offset = (details && Number(details.seekOffset)) || 10;
        const end = isFinite(audio.duration) ? audio.duration : audio.currentTime + offset;
        audio.currentTime = Math.min(end, audio.currentTime + offset);
      });
      navigator.mediaSession.setActionHandler('seekbackward', (details) => {
        const offset = (details && Number(details.seekOffset)) || 10;
        audio.currentTime = Math.max(0, audio.currentTime - offset);
      });
      navigator.mediaSession.setActionHandler('stop', () => {
        audio.pause();
        audio.currentTime = 0;
        updateMediaSessionPlaybackState();
      });
      updateMediaSessionPlaybackState();
    } catch { /* ignore */ }
  }

  function updateMediaSessionPlaybackState() {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = state.playing ? 'playing' : 'paused';
    } catch { /* ignore */ }
  }

  function updatePositionState() {
    if (!('mediaSession' in navigator) || typeof navigator.mediaSession.setPositionState !== 'function') return;
    if (!audio.duration || !isFinite(audio.duration) || audio.duration <= 0) return;
    try {
      navigator.mediaSession.setPositionState({
        duration: audio.duration,
        playbackRate: audio.playbackRate || 1,
        position: Math.min(Math.max(0, audio.currentTime), audio.duration),
      });
    } catch { /* ignore */ }
  }

  function paintPlayer() {
    const s = state.current;
    $('#npTitle').textContent = s ? s.name : '未在播放';
    $('#npSub').textContent = s
      ? platMeta(platOf(s)).name + ' · ' + (s.artists || '未知歌手')
      : '选择一首歌开始';

    const srcBadge = $('#srcBadge');
    if (s) {
      const substituted = Boolean(state.substituteSource);
      srcBadge.textContent = substituted
        ? '换源 · ' + platMeta(platOf(s)).name
        : platMeta(platOf(s)).name;
      srcBadge.className = 'src-badge show ' + platMeta(platOf(s)).cls;
    } else {
      srcBadge.className = 'src-badge';
    }
    paintSubstitute();

    const coverEl = $('#npCover');
    if (s && s.cover) {
      coverEl.style.backgroundImage = 'url("' + img(s.cover, 200) + '")';
      coverEl.innerHTML = '';
    } else {
      coverEl.style.backgroundImage = '';
      coverEl.innerHTML = '<span>♪</span>';
    }

    $('#npArt').style.backgroundImage = s && s.cover ? 'url("' + img(s.cover, 640) + '")' : '';
    $('#npBg').style.backgroundImage = s && s.cover ? 'url("' + img(s.cover, 300) + '")' : '';
    $('#npSongTitle').textContent = s ? s.name : '未在播放';
    $('#npSongArtist').textContent = s ? platMeta(platOf(s)).name + ' · ' + (s.artists || '') : '';

    const liked = s && platOf(s) === 'netease' && state.liked.has(Number(s.id));
    $('#npLike').innerHTML = '<svg><use href="#' + (liked ? 'i-heart' : 'i-heart-o') + '"/></svg>';
    $('#npLike').style.visibility = s && platOf(s) === 'netease' ? 'visible' : 'hidden';

    updatePlayingRows();
    renderQueue();
  }

  /**
   * 列表高亮使用的曲目。
   * 换源时 state.current 是实际提供音源的替代曲目，但列表里通常只有用户点击的原曲目，
   * 所以高亮要回到 substituteOrigin；没有换源时就是 state.current。
   */
  function highlightedTrack() {
    if (!state.current) return null;
    if (state.substituteSource && state.substituteOrigin) return state.substituteOrigin;
    return state.current;
  }

  /**
   * 全屏歌词模式：隐藏封面、歌曲信息和控制区，把整个播放页让给歌词。
   * 手机上默认封面会占掉大半屏，点封面进入歌词模式后能一次显示更多行。
   */
  function setLyricsFocus(on) {
    const np = $('#nowPlaying');
    if (!np) return;
    const next = Boolean(on);
    np.classList.toggle('lyrics-focus', next);
    const art = $('#npArt');
    if (art) {
      art.setAttribute('aria-label', next ? '显示封面与播放控制' : '切换到全屏歌词');
      art.setAttribute('aria-pressed', next ? 'true' : 'false');
      art.title = next ? '显示封面与播放控制' : '点击切换到全屏歌词';
    }
    if (!next) return;
    const box = $('#lyricScroll');
    const active = box && box.querySelector('.lyric-line.active');
    if (box && active) {
      requestAnimationFrame(() => {
        box.scrollTo({
          top: active.offsetTop - box.clientHeight / 2 + active.clientHeight / 2,
          behavior: 'smooth',
        });
      });
    }
  }

  function openNowPlaying() {
    setLyricsFocus(false);
    const np = $('#nowPlaying');
    if (np) np.classList.add('open');
  }

  function closeNowPlaying() {
    const np = $('#nowPlaying');
    if (np) np.classList.remove('open');
    setLyricsFocus(false);
  }

  function toggleLyricsFocus() {
    const np = $('#nowPlaying');
    if (!np || !np.classList.contains('open')) return;
    setLyricsFocus(!np.classList.contains('lyrics-focus'));
  }

  function updatePlayingRows() {
    const display = highlightedTrack();
    $$('.track').forEach((row) => {
      const on = Boolean(display) &&
        String(row.dataset.id) === String(display.id) &&
        row.dataset.platform === platOf(display);
      row.classList.toggle('playing', on);
      const titleRow = row.querySelector('.t-title-row');
      if (!titleRow) return;
      let badge = titleRow.querySelector('.tag.sub');
      if (on && state.substituteSource) {
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'tag sub';
          titleRow.appendChild(badge);
        }
        badge.textContent = '换源 · ' + platMeta(state.substituteSource).name;
      } else if (badge) {
        badge.remove();
      }
    });
  }

  function setPlayIcon() {
    const use = state.playing ? '#i-pause' : '#i-play';
    $('#btnPlay').innerHTML = '<svg><use href="' + use + '"/></svg>';
    $('#npPlay').innerHTML = '<svg><use href="' + use + '"/></svg>';
  }

  function setSeekProgress() {
    const dur = audio.duration && isFinite(audio.duration) ? audio.duration * 1000 : (state.current ? state.current.duration : 0);
    const cur = audio.currentTime * 1000 || 0;
    const pct = dur ? Math.min(100, (cur / dur) * 100) : 0;
    const seek = $('#seek');
    const npSeek = $('#npSeek');
    if (seek && document.activeElement !== seek) {
      seek.value = String(Math.round(pct * 10));
      seek.style.setProperty('--p', pct + '%');
    }
    if (npSeek && document.activeElement !== npSeek) {
      npSeek.value = String(Math.round(pct * 10));
      npSeek.style.setProperty('--p', pct + '%');
    }
    const player = $('#player');
    if (player) player.style.setProperty('--prog', pct + '%');
    $('#tCur').textContent = fmtTime(cur);
    $('#tDur').textContent = fmtTime(dur);
    $('#npCur').textContent = fmtTime(cur);
    $('#npDur').textContent = fmtTime(dur);
  }

  async function playAt(index) {
    if (index < 0 || index >= state.queue.length) return;
    state.index = index;
    await loadAndPlay(state.queue[index]);
  }
  async function tryResolve(track) {
    try {
      return await api(urlQuery(track, state.quality));
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  function sourceKind(meta) {
    if (!meta) return 'failed';
    if (meta.ok && !meta.trial) return 'full';
    if (meta.ok && meta.trial) return 'trial';
    return 'unavailable';
  }

  /**
   * 播放一轨。与安卓端 PlatformManager.resolvePlayback 一致：
   * 首选平台拿不到完整音频（试听 / 不可用 / 失败）就去其它平台找同版本，
   * 找到就播并提示「已改用 X 的音源」，找不到就弹窗说明原因，不硬播试听片段。
   */
  async function loadAndPlay(song, opts = {}) {
    if (!song) return;
    const asSubstitute = opts.asSubstitute || null;
    if (!asSubstitute) {
      // 开始播放一首新歌时先清掉上一首的换源记录，避免旧原曲在解析期间被误高亮。
      state.substituteSource = null;
      state.substituteOrigin = null;
      state.substituteCandidates = [];
    }
    state.current = song;
    state.lyricLines = [];
    state.lyricIndex = -1;
    paintPlayer();
    $('#lyricScroll').innerHTML = '<div class="lyric-line active">正在获取播放地址…</div>';

    state.loadingSong = true;
    const meta = await tryResolve(song);
    state.loadingSong = false;
    const kind = sourceKind(meta);

    if (kind === 'full') {
      if (asSubstitute) {
        state.substituteSource = asSubstitute;
        if (!state.substituteOrigin) state.substituteOrigin = song;
        loadSubstituteCandidates(state.substituteOrigin, asSubstitute);
      } else {
        state.substituteSource = null;
        state.substituteOrigin = null;
        state.substituteCandidates = [];
      }
      paintSubstitute();
      startPlayback(song, meta);
      return;
    }

    // 三平台换源：候选已在服务端探测过可播性，可播的排在最前
    const picked = await collectSubstitutes(song);
    const subs = picked.list.filter((c) => c.playable !== false);
    const fallback = picked.list;

    for (const cand of (subs.length ? subs : fallback)) {
      const m = await tryResolve(cand);
      if (m && m.ok && !m.trial) {
        const origin = asSubstitute ? (state.substituteOrigin || song) : song;
        state.substituteOrigin = origin;
        state.substituteSource = platOf(cand);
        state.current = cand;
        state.substituteCandidates = picked.list;
        startPlayback(cand, m);
        toast('已改用' + platMeta(platOf(cand)).name + '的音源');
        paintPlayer();
        paintSubstitute();
        return;
      }
    }

    paintSubstitute();

    // 自动跳过：开关打开时直接切下一首，不弹窗打断。
    // 但要设上限，否则整张歌单全挂时会疯狂空转；单曲循环也不跳，否则原地打转。
    if (state.settings.autoSkip && state.queue.length > 1 && state.repeat !== 'one' && state.failStreak < 5) {
      state.failStreak += 1;
      toast('已跳过无法播放的曲目');
      next(true);
      return;
    }
    state.failStreak = 0;
    showSourceDialog(song, meta, kind);
  }

  function startPlayback(track, meta) {
    state.failStreak = 0;
    beginScrobble(track);
    const badge = $('#qualityBadge');
    badge.classList.add('show');
    badge.classList.remove('warn');
    const label =
      meta.qualityLabel || QUALITY_LABEL[meta.level] || QUALITY_LABEL[state.quality] || '';
    badge.textContent = label + (meta.br ? ' · ' + Math.round(meta.br / 1000) + 'kbps' : '');
    const resumeMs = Number(state.resumeSeekMs) || 0;
    if (resumeMs > 0) {
      state.resumeSeekMs = 0;
      audio.addEventListener('loadedmetadata', () => {
        try {
          const end = isFinite(audio.duration) ? Math.max(0, audio.duration - 0.5) : resumeMs / 1000;
          audio.currentTime = Math.min(resumeMs / 1000, end);
        } catch { /* ignore */ }
      }, { once: true });
    }
    audio.src = streamSrc(track, state.quality) + '&_=' + Date.now();
    audio.play().catch((e) => {
      if (e && e.name !== 'AbortError') toast('播放被浏览器拦截，请点击播放按钮');
    });
    updateMediaSession();
    loadLyric(track);
    paintPlayer();
    scheduleSavePlayback();
  }

  function trackScrobbleKey(track) {
    return track ? platOf(track) + ':' + track.id : '';
  }

  function beginScrobble(track) {
    if (!track) return;
    const key = trackScrobbleKey(track);
    if (scrobble.key !== key) {
      scrobble.key = key;
      scrobble.track = track;
      scrobble.played = 0;
      scrobble.reported = false;
      scrobble.total = Math.max(0, Math.floor(Number(track.duration) / 1000) || 0);
    }
  }

  async function sendScrobble(track, played, total) {
    if (!track || platOf(track) !== 'netease') return false;
    try {
      const r = await api('/api/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: track.id,
          time: played,
          total: total || undefined,
          name: track.name || '',
          artist: track.artists || '',
          level: state.quality,
        }),
      });
      return Boolean(r && r.ok);
    } catch {
      return false;
    }
  }

  function tickScrobble() {
    if (audio.paused || !scrobble.track) return;
    if (scrobble.key !== trackScrobbleKey(state.current)) return;
    if (scrobble.reported) return;
    if (platOf(scrobble.track) !== 'netease') return;
    scrobble.played += 1;
    const actualTotal = isFinite(audio.duration) && audio.duration > 0
      ? Math.floor(audio.duration)
      : scrobble.total;
    const total = actualTotal > 0 ? actualTotal : 0;
    const threshold = total > 0 ? (total < 60 ? Math.max(5, Math.floor(total / 2)) : 30) : 30;
    if (scrobble.played < threshold) return;
    scrobble.reported = true;
    const played = total > 0 ? Math.min(scrobble.played, total) : scrobble.played;
    const track = scrobble.track;
    // 上报失败时允许下一次 tick 重试，最多三次。
    let attempts = 0;
    const retry = async () => {
      const ok = await sendScrobble(track, played, total);
      if (!ok && attempts < 2) {
        attempts += 1;
        setTimeout(retry, 3000 * attempts);
      }
    };
    retry();
  }

  async function findSubstitutes(track, opts = {}) {
    try {
      const params = new URLSearchParams({
        name: track.name || '',
        artists: track.artists || '',
        duration: String(track.duration || 0),
        limit: String(opts.limit || 8),
      });
      if (opts.only) params.set('only', opts.only);
      if (opts.relaxed) params.set('relaxed', '1');
      if (opts.probe) params.set('probe', '1');
      // 默认三家一起找（含本平台的其它版本），可播性由服务端预先探测
      params.set('exclude', opts.includeSelf === false ? platOf(track) : '');
      const data = await api('/api/match?' + params.toString());
      return data.candidates || [];
    } catch {
      return [];
    }
  }

  /**
   * 三平台换源候选：先严格匹配（安卓端规则，含本平台其它版本），
   * 找不到再放宽；服务端 probe 会标注每个候选能不能完整播放。
   */
  async function collectSubstitutes(track) {
    let list = await findSubstitutes(track, { probe: true });
    if (list.length) return { list, relaxed: false };
    list = await findSubstitutes(track, { probe: true, relaxed: true });
    return { list, relaxed: true };
  }

  async function loadSubstituteCandidates(origin, platform) {
    let list = await findSubstitutes(origin, { probe: true, only: platform });
    if (!list.length) list = await findSubstitutes(origin, { probe: true, only: platform, relaxed: true });
    state.substituteCandidates = list;
    paintSubstitute();
  }

  function paintSubstitute() {
    const wrap = $('#sourceNotice');
    const btn = $('#btnSwap');
    const npSwap = $('#npSwap');
    if (!wrap) return;

    // 换源按钮：只要当前有歌就可点（不再要求已经换过源）
    const canSwap = Boolean(state.current);
    if (btn) btn.style.display = canSwap ? 'inline-flex' : 'none';
    if (npSwap) npSwap.style.display = canSwap ? 'inline-flex' : 'none';

    if (!state.substituteSource) {
      wrap.classList.remove('show');
      wrap.innerHTML = '';
      return;
    }
    const name = platMeta(state.substituteSource).name;
    const list = state.substituteCandidates || [];
    wrap.classList.add('show');
    wrap.innerHTML =
      '<span class="sn-text">当前播放来自' + esc(name) + '</span>' +
      (list.length ? '<button class="sn-btn" data-act="open-swap">换源</button>' : '');
  }

  function showSourceDialog(track, meta, kind) {
    const el = $('#sourceDialog');
    if (!el) return;
    let title = '播放失败';
    let detail = '无法获取播放地址，请检查登录状态或稍后重试';
    if (kind === 'trial') {
      const end = meta && meta.freeTrialInfo && meta.freeTrialInfo.end;
      const secs = end ? (end > 1000 ? Math.round(end / 1000) : Math.round(end)) : 0;
      title = '仅可试听';
      detail =
        '该歌曲只能试听' + (secs ? ' ' + secs + ' 秒' : '') +
        '，来自' + platMeta(platOf(track)).name +
        '。如需完整播放，请到对应平台开通会员或查看版权。';
    } else if (kind === 'unavailable') {
      title = '无法播放';
      detail =
        ((meta && (meta.reason || meta.error)) || '平台未返回可播放地址') +
        '\n已在本平台之外的可用平台查找同版本，没有找到能完整播放的音源。';
    } else {
      detail =
        ((meta && (meta.error || meta.reason)) || detail) +
        '\n已在本平台之外的可用平台查找同版本，没有找到能完整播放的音源。';
    }
    $('#sdTitle').textContent = title;
    $('#sdBody').textContent = track.name || '';
    $('#sdDetail').textContent = detail;
    el.classList.add('open');
  }

  async function loadLyric(song) {
    const params = new URLSearchParams({ platform: platOf(song), id: String(song.id) });
    if (song.extra && song.extra.mediaMid) params.set('mediaMid', song.extra.mediaMid);
    // 换源到 B 站等没有歌词的平台时，把用户原来点的曲目信息带上，由服务端按原曲名借词。
    if (state.substituteSource && state.substituteOrigin) {
      params.set('fallbackName', state.substituteOrigin.name || '');
      params.set('fallbackArtists', state.substituteOrigin.artists || '');
    }
    try {
      const data = await api('/api/lyric?' + params.toString());
      if (!data.ok && !data.lrc) throw new Error(data.error || 'no lyric');
      state.lyricLines = parseLrc(data.lrc || '', data.tlyric || '');
      state.lyricIndex = -1;
      loadLyricOffset(song);
      renderLyrics();
    } catch {
      state.lyricLines = [];
      $('#lyricScroll').innerHTML = '<div class="lyric-line">暂无歌词</div>';
    }
  }

  function parseLrc(lrc, tlrc) {
    const map = new Map();
    const TAG = /\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
    const add = (raw, isTr) => {
      const text = String(raw || '').trim();
      if (!text) return;
      const tags = [];
      let m;
      const scan = new RegExp(TAG.source, 'g');
      while ((m = scan.exec(text)) !== null) {
        const min = Number(m[1]);
        const sec = Number(m[2]);
        const frac = m[3] ? Number(String(m[3]).padEnd(3, '0')) : 0;
        tags.push(min * 60000 + sec * 1000 + frac);
      }
      const body = text.replace(new RegExp(TAG.source, 'g'), '').trim();
      if (!body) return;
      if (!tags.length) {
        const entry = map.get(-1) || { t: -1, text: '', tr: '' };
        if (isTr) entry.tr = body;
        else entry.text = body;
        map.set(-1, entry);
        return;
      }
      for (const t of tags) {
        const entry = map.get(t) || { t, text: '', tr: '' };
        if (isTr) entry.tr = body;
        else entry.text = body;
        map.set(t, entry);
      }
    };
    String(lrc).split('\n').forEach((l) => add(l, false));
    String(tlrc).split('\n').forEach((l) => add(l, true));
    return Array.from(map.values()).filter((x) => x.text || x.tr).sort((a, b) => a.t - b.t);
  }

  // ---- 更新提醒 ----------------------------------------------------------
  // 与手机端同一个 Release，只认 .exe 资产；版本号由服务端比较后给出结论。
  // ---- 睡眠定时 ----------------------------------------------------------
  // 与安卓端一致：到点暂停播放，而不是关闭应用。
  function paintSleepButton() {
    const btn = $('#npSleep');
    if (!btn) return;
    const on = state.sleepMode !== 'off';
    btn.classList.toggle('active', on);
    btn.title = on ? '睡眠定时已开启' : '睡眠定时';
  }

  function clearSleepTimer() {
    if (state.sleepTimerId) clearTimeout(state.sleepTimerId);
    state.sleepTimerId = null;
    state.sleepMode = 'off';
    state.sleepEndsAt = 0;
    paintSleepButton();
  }

  function setSleepTimer(minutes) {
    clearSleepTimer();
    if (minutes === 0) {
      toast('已关闭睡眠定时');
      return;
    }
    if (minutes < 0) {
      state.sleepMode = 'song';
      paintSleepButton();
      toast('播完当前歌曲后暂停');
      return;
    }
    state.sleepMode = 'duration';
    state.sleepEndsAt = Date.now() + minutes * 60000;
    state.sleepTimerId = setTimeout(() => {
      audio.pause();
      clearSleepTimer();
      toast('睡眠定时：已暂停播放');
    }, minutes * 60000);
    paintSleepButton();
    toast(minutes + ' 分钟后暂停播放');
  }

  // ---- 添加歌单 / 分享 ---------------------------------------------------
  // 歌单属于网易云账号，其他平台的曲目没有对应的歌单体系，只能如实拒绝。

  // 设置的读取与写回。数值合法性由服务端把关，这里只做展示。
  function applyUserSettings(s) {
    if (!s || !s.ok) return;
    state.settings.cacheLimit = s.cacheLimit;
    state.settings.autoSkip = s.autoSkip;
    const ui = s.ui && typeof s.ui === 'object' ? s.ui : state.settings.ui;
    state.settings.ui = {
      ...DEFAULT_UI_PREFS,
      ...ui,
      lyricOffsets: { ...(ui.lyricOffsets || {}) },
    };
    state.quality = state.settings.ui.quality || DEFAULT_UI_PREFS.quality;
    state.volume = Number.isFinite(Number(state.settings.ui.volume))
      ? Math.min(1, Math.max(0, Number(state.settings.ui.volume)))
      : DEFAULT_UI_PREFS.volume;
    state.repeat = state.settings.ui.repeat || DEFAULT_UI_PREFS.repeat;
    state.shuffle = Boolean(state.settings.ui.shuffle);
    state.libraryTab = ['netease', 'qq', 'bilibili'].includes(state.settings.ui.libraryTab)
      ? state.settings.ui.libraryTab
      : 'netease';
    audio.volume = state.volume;
    audio.muted = state.volume === 0;
  }

  async function loadUserSettings() {
    const s = await api('/api/settings').catch(() => null);
    applyUserSettings(s);
  }

  async function updateUserSettings(patch) {
    const s = await api('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...state.settings, ...patch }),
    }).catch(() => null);
    applyUserSettings(s);
    return s;
  }

  // 拖动音量时会连续触发 input，合并成一次落盘；其他离散设置也走这里。
  let uiSaveTimer = null;
  let pendingUiPatch = {};

  function saveUiPreference(patch) {
    state.settings.ui = { ...state.settings.ui, ...patch };
    pendingUiPatch = { ...pendingUiPatch, ...patch };
    if (uiSaveTimer) clearTimeout(uiSaveTimer);
    uiSaveTimer = setTimeout(async () => {
      uiSaveTimer = null;
      const next = { ...state.settings.ui, ...pendingUiPatch };
      pendingUiPatch = {};
      const s = await updateUserSettings({ ui: next });
      if (!s || !s.ok) toast('设置保存失败');
    }, 250);
  }

  // 设置（对应安卓端 SettingsScreen）：版本、缓存、目录与关于。
  async function renderSettings() {
    const desktop = Boolean(window.sonisleHost);
    await loadUserSettings();
    const [health, cacheInfo, cfg] = await Promise.all([
      api('/api/health').catch(() => ({})),
      api('/api/cache').catch(() => ({})),
      api('/api/settings').catch(() => ({})),
    ]);
    const limits = (cfg && cfg.limits) || [100, 200, 400, 800, 1600];
    const limitOptions = limits
      .map(
        (n) =>
          '<option value="' + n + '"' +
          (n === state.settings.cacheLimit ? ' selected' : '') +
          '>' + n + ' 条</option>'
      )
      .join('');
    const version = (health && health.version) || '未知';
    const info =
      '内存缓存 ' +
      ((cacheInfo && cacheInfo.responses) || 0) +
      ' 项 · 播放地址 ' +
      ((cacheInfo && cacheInfo.streams) || 0) +
      ' 项';
    setHtml(
      '<div class="section"><div class="section-head"><h2>设置</h2></div>' +
        '<div class="set-list">' +
        '<div class="set-row"><div class="set-main"><b>版本</b><span>Sonisle ' +
        esc(version) +
        '</span></div>' +
        '<button class="pill" data-act="check-update">检查更新</button></div>' +
        '<div class="set-row"><div class="set-main"><b>缓存</b><span id="setCacheInfo">' +
        esc(info) +
        '</span></div>' +
        '<button class="pill" data-act="clear-cache">清理缓存</button></div>' +
        '<div class="set-row"><div class="set-main"><b>缓存上限</b>' +
        '<span>超出后自动淘汰最旧的条目</span></div>' +
        '<select class="set-select" data-act="cache-limit">' +
        limitOptions +
        '</select></div>' +
        '<div class="set-row"><div class="set-main"><b>无法播放时自动跳过</b>' +
        '<span>关闭后弹出换源窗口，由你决定</span></div>' +
        '<button class="pill" data-act="toggle-autoskip">' +
        (state.settings.autoSkip ? '已开启' : '已关闭') +
        '</button></div>' +
        (desktop
          ? '<div class="set-row"><div class="set-main"><b>目录</b><span>数据与日志都写在 exe 同目录</span></div>' +
            '<div class="set-actions">' +
            '<button class="pill" data-act="open-data">打开数据目录</button>' +
            '<button class="pill" data-act="open-log">打开日志目录</button>' +
            '</div></div>'
          : '') +
        '<div class="set-row"><div class="set-main"><b>关于</b><span>非官方客户端，仅供个人使用</span></div>' +
        '<div class="set-actions">' +
        '<a class="pill" href="https://github.com/2436136932/Sonisle" target="_blank" rel="noreferrer">源码</a>' +
        '<a class="pill" href="https://github.com/2436136932/Sonisle/issues" target="_blank" rel="noreferrer">反馈</a>' +
        '</div></div>' +
        '</div></div>'
    );
  }

  async function checkUpdateNow() {
    await loadUpdateConfig();
    const info = await api('/api/update').catch(() => null);
    const normalized = normalizeUpdateInfo(info);
    if (!normalized || (!normalized.ok && !normalized.pendingReady)) {
      toast('检查更新失败：网络不可用');
      return;
    }
    if (!normalized.outdated && !normalized.pendingReady) {
      toast('已是最新版本 ' + normalized.current);
      return;
    }
    state.updateInfo = normalized;
    showUpdateBar(normalized);
    toast(
      normalized.pendingReady
        ? (normalized.replaceError ? '上次替换失败，可重试更新' : '更新已下载，等待重启替换')
        : normalized.hasUpdate ? '发现新版本 ' + normalized.latest : normalized.latest + ' 已发布'
    );
  }

  async function clearAllCache() {
    const res = await api('/api/cache/clear', { method: 'POST' }).catch(() => null);
    // 桌面端另有 Chromium 的磁盘缓存，单独清一次。
    if (window.sonisleHost && window.sonisleHost.clearBrowserCache) {
      await window.sonisleHost.clearBrowserCache().catch(() => null);
    }
    if (!res || !res.ok) {
      toast('清理失败');
      return;
    }
    const again = await api('/api/cache').catch(() => ({}));
    const el = $('#setCacheInfo');
    if (el) {
      el.textContent =
        '内存缓存 ' + ((again && again.responses) || 0) + ' 项 · 播放地址 ' + ((again && again.streams) || 0) + ' 项';
    }
    toast('已清理缓存');
  }

  // 收藏的专辑（对应安卓端 AlbumSublistScreen）
  async function renderAlbums() {
    setHtml(loadingHtml());
    const data = await api('/api/album/sublist?limit=100').catch(() => null);
    if (!data || !data.ok) {
      setHtml('<div class="empty">请先登录网易云音乐，才能查看收藏的专辑</div>');
      return;
    }
    const albums = data.albums || [];
    if (!albums.length) {
      setHtml('<div class="empty">还没有收藏专辑</div>');
      return;
    }
    setHtml(
      '<div class="section"><div class="section-head"><h2>收藏的专辑</h2>' +
        '<span class="more">' + albums.length + ' 张</span></div>' +
        '<div class="grid-cards">' +
        albums.map((a) => cardHtml(a, 'album')).join('') +
        '</div></div>'
    );
  }

  // 音乐云盘（对应安卓端 CloudSongScreen）
  async function renderCloud() {
    setHtml(loadingHtml());
    const data = await api('/api/cloud?limit=300').catch(() => null);
    if (!data || !data.ok) {
      setHtml('<div class="empty">请先登录网易云音乐，才能查看音乐云盘</div>');
      return;
    }
    const songs = data.songs || [];
    const usage = data.maxSize
      ? '已用 ' + formatSize(data.size) + ' / ' + formatSize(data.maxSize)
      : '';
    const head =
      '<div class="section-head"><h2>音乐云盘</h2><span class="more">' +
      (songs.length ? songs.length + ' 首' : '') +
      (usage ? (songs.length ? ' · ' : '') + usage : '') +
      '</span></div>';
    setHtml(
      '<div class="section">' + head +
        (songs.length ? trackTable(songs) : '<div class="empty">云盘里还没有歌曲</div>') +
        '</div>'
    );
  }

  // 电台节目（对应安卓端 ProgramRadioScreen；安卓从搜索的「声音」结果进入）
  async function renderRadio(rid) {
    if (!rid) {
      setHtml('<div class="empty">缺少电台 ID</div>');
      return;
    }
    setHtml(loadingHtml());
    const [info, programs] = await Promise.all([
      api('/api/radio?id=' + encodeURIComponent(rid)).catch(() => null),
      api('/api/radio/programs?id=' + encodeURIComponent(rid) + '&limit=50').catch(() => null),
    ]);
    if (!info || !info.ok) {
      setHtml('<div class="empty">读取电台失败</div>');
      return;
    }
    const radio = info.radio || {};
    const songs = ((programs && programs.programs) || []).map((x) => x.song).filter(Boolean);
    setHtml(
      '<div class="section"><div class="section-head"><h2>' + esc(radio.name || '电台') + '</h2>' +
        '<span class="more">' + (radio.programCount || 0) + ' 期</span></div>' +
        (radio.desc ? '<div class="sd-detail">' + esc(radio.desc) + '</div>' : '') +
        (songs.length ? trackTable(songs) : '<div class="empty">这个电台还没有节目</div>') +
        '</div>'
    );
  }

  // 听歌记录（对应安卓端 RecordScreen）：接口本来就有，之前只是没有入口。
  async function renderRecord() {
    setHtml(loadingHtml());
    let uid = state.platforms && state.platforms.netease ? state.platforms.netease.userId : 0;
    if (!uid) {
      const acct = await api('/api/account?platform=netease').catch(() => ({}));
      uid = acct && acct.profile ? acct.profile.userId : 0;
      if (uid && state.platforms && state.platforms.netease) state.platforms.netease.userId = uid;
    }
    if (!uid) {
      setHtml('<div class="empty">请先登录网易云音乐，才能查看听歌记录</div>');
      return;
    }
    const data = await api('/api/record?uid=' + uid).catch(() => null);
    if (!data || !data.ok) {
      setHtml('<div class="empty">读取听歌记录失败</div>');
      return;
    }
    const toSongs = (rows) => (rows || []).map((x) => x.song).filter(Boolean);
    const week = toSongs(data.week);
    const all = toSongs(data.all);
    if (!week.length && !all.length) {
      setHtml('<div class="empty">还没有听歌记录</div>');
      return;
    }
    setHtml(
      (week.length
        ? '<div class="section"><div class="section-head"><h2>最近一周</h2>' +
          '<span class="more">' + week.length + ' 首</span></div>' +
          trackTable(week) + '</div>'
        : '') +
        (all.length
          ? '<div class="section"><div class="section-head"><h2>所有时间</h2>' +
            '<span class="more">' + all.length + ' 首</span></div>' +
            trackTable(all) + '</div>'
          : '')
    );
  }

  function shareUrlFor(song) {
    if (!song || !song.id) return '';
    const platform = song.platform || 'netease';
    if (platform === 'qq') return 'https://y.qq.com/n/ryqq/songDetail/' + song.id;
    if (platform === 'bilibili') return 'https://www.bilibili.com/video/' + song.id;
    return 'https://music.163.com/song?id=' + song.id;
  }

  async function shareCurrent() {
    const song = state.current;
    const url = shareUrlFor(song);
    if (!url) {
      toast('当前没有可分享的歌曲');
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      toast('已复制分享链接');
    } catch {
      // 剪贴板被拒时把链接显示出来，至少让用户能自己复制。
      toast('分享链接：' + url);
    }
  }

  function openPlaylistPicker() {
    const modal = $('#playlistPicker');
    const list = $('#pickList');
    if (!modal || !list) return;
    modal.classList.add('open');
    list.innerHTML = '<div class="pk-empty">正在读取歌单…</div>';

    // 歌单接口必须带 uid：先拿账号信息，未登录就直接说明。
    const loadPlaylists = async () => {
      let uid = state.platforms && state.platforms.netease ? state.platforms.netease.userId : 0;
      if (!uid) {
        const acct = await api('/api/account?platform=netease').catch(() => ({}));
        uid = acct && acct.profile ? acct.profile.userId : 0;
        if (uid && state.platforms && state.platforms.netease) {
          state.platforms.netease.userId = uid;
        }
      }
      if (!uid) throw new Error('未登录网易云');
      return api('/api/user/playlists?uid=' + uid);
    };

    loadPlaylists()
      .then((data) => {
        const playlists = (data && data.playlists) || [];
        if (!playlists.length) {
          list.innerHTML = '<div class="pk-empty">没有可用的歌单，请先登录网易云</div>';
          return;
        }
        list.innerHTML = playlists
          .map(
            (pl) =>
              '<button class="pk-item" data-pid="' + pl.id + '" type="button">' +
              '<span>' + esc(pl.name) + '</span>' +
              '<span class="pk-count">' + (pl.trackCount || 0) + ' 首</span>' +
              '</button>'
          )
          .join('');
      })
      .catch(() => {
        list.innerHTML = '<div class="pk-empty">读取歌单失败</div>';
      });
  }

  async function addCurrentToPlaylist(pid) {
    const song = state.current;
    if (!song || !song.id) {
      toast('当前没有歌曲');
      return;
    }
    if ((song.platform || 'netease') !== 'netease') {
      toast('只有网易云的歌曲能加入歌单');
      return;
    }
    try {
      const r = await api('/api/playlist/track/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pid, tracks: String(song.id) }),
      });
      if (r && r.ok) toast('已加入歌单');
      else toast('加入失败：' + ((r && (r.message || r.error)) || '未知错误'));
    } catch (err) {
      toast('加入失败：' + ((err && err.message) || '未知错误'));
    }
  }

  // ---- 桌面端信息（版本号 / 诊断日志）------------------------------------
  async function initDesktopInfo() {
    try {
      const h = await api('/api/health');
      const el = $('#sfVersion');
      if (el && h && h.version) el.textContent = 'Sonisle ' + h.version;
    } catch {
      /* 版本号拿不到不影响使用 */
    }
    const btn = $('#btnDiag');
    // 只有桌面端（有 Electron 桥）才显示诊断入口，纯网页版没有本地日志。
    if (btn && window.sonisleHost && typeof window.sonisleHost.openLogFolder === 'function') {
      btn.hidden = false;
      btn.addEventListener('click', () => window.sonisleHost.openLogFolder());
    }
  }

  function formatSize(bytes) {
    if (!bytes) return '';
    if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
    return Math.round(bytes / 1024) + ' KB';
  }

  function showUpdateBar(info) {
    const bar = $('#updateBar');
    if (!bar) return;
    const text = $('#ubText');
    const btn = $('#ubDownload');
    const restartBtn = $('#ubRestart');
    if (restartBtn) restartBtn.hidden = true;
    const canDownload = canDownloadUpdate(info);
    const canRestart = canRestartUpdate(info);
    if (!canDownload) {
      // 独立网页服务没有桌面端退出替换能力，只保留“发布页”提示。
      if (text) {
        if (info.outdated || info.hasUpdate) {
          text.textContent = '发现新版本 ' + info.latest + '（网页端请到发布页更新）';
        } else if (info.latest) {
          text.textContent = info.latest + ' 已发布，请到发布页查看';
        }
      }
      if (btn) btn.hidden = true;
      bar.hidden = false;
      return;
    }
    if (text) {
      if (info.pendingReady) {
        const version = (info.pending && info.pending.version) || info.latest;
        if (info.replaceError) {
          // 上一次退出后的替换失败：旧版本仍在运行，新包和 pending 已保留。
          text.textContent = '安装包 ' + version + ' 替换失败，旧版本仍可使用：' + info.replaceError;
          if (restartBtn) {
            restartBtn.hidden = false;
            restartBtn.textContent = '重试替换';
          }
        } else {
          // 已经下载并校验完成，只是还没替换（例如上次被强制结束）。
          text.textContent = version + ' 已下载并校验完成，重启应用后自动替换';
          if (restartBtn) {
            restartBtn.hidden = !canRestart;
            restartBtn.textContent = '立即重启更新';
          }
        }
      } else if (info.hasUpdate) {
        const size = info.asset ? formatSize(info.asset.size) : '';
        text.textContent = '发现新版本 ' + info.latest + (size ? ' · ' + size : '');
      } else {
        // 有新版但该版本没有 exe：如实说明，不假装已是最新，也不给下载按钮。
        text.textContent = info.latest + ' 已发布，但该版本没有提供桌面安装包';
      }
    }
    // 已下载待替换时同样不给下载按钮。
    if (btn) btn.hidden = !!info.pendingReady || !info.hasUpdate;
    bar.hidden = false;
  }

  function normalizeUpdateInfo(info) {
    if (!info || typeof info !== 'object') return info;
    if (!canDownloadUpdate(info)) {
      info.pendingReady = false;
      info.pending = null;
      info.replaceError = '';
    }
    return info;
  }

  async function checkUpdate() {
    try {
      await loadUpdateConfig();
      const info = await api('/api/update');
      const normalized = normalizeUpdateInfo(info);
      // 已下载未替换的更新也要提示，否则用户以为没生效。
      if (!normalized || (!normalized.ok && !normalized.pendingReady)) return;
      if (!normalized.outdated && !normalized.pendingReady) return;
      if (state.settings.ui.skipUpdate === normalized.latest && !normalized.pendingReady) return;
      state.updateInfo = normalized;
      showUpdateBar(normalized);
    } catch {
      /* 静默：离线、限流都不打扰用户 */
    }
  }

  async function downloadUpdate() {
    const btn = $('#ubDownload');
    if (!canDownloadUpdate(state.updateInfo)) {
      toast('桌面安装包下载只在桌面端可用');
      return;
    }
    if (!btn || btn.disabled) return;
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '下载中…';
    const restartBtn = $('#ubRestart');
    if (restartBtn) restartBtn.hidden = true;
    try {
      const r = await api('/api/update/download');
      if (r && r.ok) {
        const text = $('#ubText');
        if (text) {
          text.textContent = r.version + ' 已下载并校验完成，重启应用后自动替换';
        }
        btn.hidden = true;
        if (state.updateInfo) state.updateInfo.pendingReady = true;
        if (restartBtn) {
          restartBtn.hidden = !canRestartUpdate(state.updateInfo);
          restartBtn.textContent = '立即重启更新';
        }
        toast('更新包已下载并校验完成');
      } else {
        const msg = '下载失败：' + ((r && r.error) || '未知错误');
        const text = $('#ubText');
        if (text) text.textContent = msg;
        toast(msg);
      }
    } catch {
      toast('下载失败');
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  }

  async function restartForUpdate() {
    const btn = $('#ubRestart');
    if (!canRestartUpdate(state.updateInfo)) {
      toast('重启替换只在桌面端可用');
      return;
    }
    if (btn && btn.disabled) return;
    if (!window.sonisleHost || typeof window.sonisleHost.restartForUpdate !== 'function') {
      toast('重启替换只在桌面端可用');
      return;
    }
    const label = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = '正在重启并替换…';
    }
    const r = await window.sonisleHost.restartForUpdate().catch(() => null);
    if (!r || !r.ok) {
      toast('重启失败：' + ((r && r.error) || '未知错误'));
      if (btn) {
        btn.disabled = false;
        btn.textContent = label;
      }
    }
  }

  function dismissUpdate() {
    const info = state.updateInfo;
    if (info && info.latest) saveUiPreference({ skipUpdate: info.latest });
    const bar = $('#updateBar');
    if (bar) bar.hidden = true;
  }

  // ---- 歌词偏移 ----------------------------------------------------------
  // 借来的歌词与音频不同源时（B 站视频有前奏、剪辑差异），只移动「读时间轴」这一步，
  // 不动歌词内容；偏移按 platform:id 各自保存，最多 ±10 秒。
  const LYRIC_OFFSET_STEP = 250;
  const LYRIC_OFFSET_LIMIT = 10000;

  function lyricOffsetKey(song) {
    if (!song) return '';
    return 'sonisle.lyricOffset.' + platOf(song) + ':' + song.id;
  }

  function loadLyricOffset(song) {
    state.lyricOffsetMs = 0;
    const key = lyricOffsetKey(song);
    if (key) {
      const raw = Number((state.settings.ui.lyricOffsets || {})[key]);
      if (Number.isFinite(raw)) {
        state.lyricOffsetMs = Math.max(-LYRIC_OFFSET_LIMIT, Math.min(LYRIC_OFFSET_LIMIT, raw));
      }
    }
    paintLyricOffset();
  }

  function saveLyricOffset(song) {
    const key = lyricOffsetKey(song);
    if (!key) return;
    const offsets = { ...(state.settings.ui.lyricOffsets || {}) };
    if (state.lyricOffsetMs === 0) delete offsets[key];
    else offsets[key] = state.lyricOffsetMs;
    saveUiPreference({ lyricOffsets: offsets });
  }

  function paintLyricOffset() {
    const val = $('#loVal');
    if (!val) return;
    const v = state.lyricOffsetMs;
    val.textContent = v === 0 ? '0.0s' : (v > 0 ? '+' : '-') + (Math.abs(v) / 1000).toFixed(1) + 's';
    const reset = $('#loReset');
    if (reset) reset.hidden = v === 0;
  }

  function nudgeLyricOffset(delta) {
    const next = Math.max(-LYRIC_OFFSET_LIMIT, Math.min(LYRIC_OFFSET_LIMIT, state.lyricOffsetMs + delta));
    if (next === state.lyricOffsetMs) return;
    state.lyricOffsetMs = next;
    saveLyricOffset(state.current);
    paintLyricOffset();
    state.lyricIndex = -1;
    syncLyric();
  }

  function resetLyricOffset() {
    if (state.lyricOffsetMs === 0) return;
    state.lyricOffsetMs = 0;
    saveLyricOffset(state.current);
    paintLyricOffset();
    state.lyricIndex = -1;
    syncLyric();
  }

  function renderLyrics() {
    const box = $('#lyricScroll');
    if (!state.lyricLines.length) {
      box.innerHTML = '<div class="lyric-line">暂无歌词</div>';
      return;
    }
    box.innerHTML = state.lyricLines
      .map((l, i) =>
        '<div class="lyric-line" data-i="' + i + '" data-t="' + Math.max(0, l.t) + '">' +
        esc(l.text || l.tr) + (l.tr && l.text ? '<span class="tr">' + esc(l.tr) + '</span>' : '') + '</div>')
      .join('');
  }

  function syncLyric() {
    if (!state.lyricLines.length) return;
    const t = audio.currentTime * 1000;
    let idx = -1;
    for (let i = 0; i < state.lyricLines.length; i += 1) {
      if (state.lyricLines[i].t + state.lyricOffsetMs <= t) idx = i;
      else break;
    }
    if (idx === state.lyricIndex) return;
    state.lyricIndex = idx;
    const box = $('#lyricScroll');
    $$('.lyric-line', box).forEach((el, i) => el.classList.toggle('active', i === idx));
    const active = box.querySelector('.lyric-line.active');
    if (active && $('#nowPlaying').classList.contains('open')) {
      box.scrollTo({ top: active.offsetTop - box.clientHeight / 2 + active.clientHeight / 2, behavior: 'smooth' });
    }
  }

  function next(auto = false) {
    if (!state.queue.length) return;
    if (state.repeat === 'one' && auto) {
      audio.currentTime = 0;
      audio.play();
      return;
    }
    if (state.shuffle) {
      let i = state.index;
      if (state.queue.length > 1) while (i === state.index) i = Math.floor(Math.random() * state.queue.length);
      playAt(i);
      return;
    }
    let i = state.index + 1;
    if (i >= state.queue.length) {
      if (state.repeat === 'all' || auto) i = 0;
      else {
        state.playing = false;
        setPlayIcon();
        return;
      }
    }
    playAt(i);
  }

  function prev() {
    if (!state.queue.length) return;
    if (audio.currentTime > 3) {
      audio.currentTime = 0;
      return;
    }
    let i = state.index - 1;
    if (i < 0) i = state.queue.length - 1;
    playAt(i);
  }

  function togglePlay() {
    if (!state.current) {
      if (state.queue.length) playAt(0);
      return;
    }
    if (audio.paused) audio.play();
    else audio.pause();
  }

  function renderQueue() {
    const box = $('#queueList');
    const keyword = (state.queueSearch || '').trim().toLowerCase();
    const activeTrack = highlightedTrack();
    const rows = [];
    state.queue.forEach((s, i) => {
      if (!keyword ||
          String(s.name || '').toLowerCase().includes(keyword) ||
          String(s.artists || '').toLowerCase().includes(keyword)) {
        rows.push({ s, i });
      }
    });
    $('#queueCount').textContent = state.queue.length
      ? '· ' + (keyword ? rows.length + '/' : '') + state.queue.length + ' 首'
      : '';
    if (!state.queue.length) {
      box.innerHTML = '<div class="empty">播放列表是空的</div>';
      return;
    }
    if (!rows.length) {
      box.innerHTML = '<div class="empty">没有匹配的歌曲</div>';
      return;
    }
    box.innerHTML = rows
      .map(({ s, i }) => {
        const playing = i === state.index || Boolean(activeTrack && sameQueueTrack(s, activeTrack));
        const swapped = playing && Boolean(state.substituteSource);
        return (
          '<div class="q-item' + (playing ? ' playing' : '') +
          '" draggable="true" data-qi="' + i + '">' +
          '<div class="q-i">' + (playing ? '▶' : i + 1) + '</div>' +
          '<div><div class="q-name">' + esc(s.name) + '</div>' +
          '<div class="q-artist">' + platMeta(platOf(s)).name + ' · ' + esc(s.artists || '') +
          (swapped
            ? ' <span class="tag sub q-sub">换源 · ' + esc(platMeta(state.substituteSource).name) + '</span>'
            : '') +
          '</div></div>' +
          '<div class="q-i">' + fmtTime(s.duration) + '</div></div>'
        );
      })
      .join('');
  }

  function playAll(songs, start = 0) {
    if (!songs || !songs.length) {
      toast('没有可播放的歌曲');
      return;
    }
    state.queue = songs.slice();
    scheduleSavePlayback();
    playAt(start);
    toast('已开始播放 ' + songs.length + ' 首');
  }

  /* --------------------- 播放现场保存 / 恢复 / 队列整理 --------------------- */

  let playbackSaveTimer = null;

  function sameQueueTrack(a, b) {
    return Boolean(a && b) && String(a.id) === String(b.id) && platOf(a) === platOf(b);
  }

  function snapshotPlayback() {
    const queue = state.queue.slice(0, 2000);
    let index = state.index;
    if (queue.length && (index < 0 || index >= queue.length)) index = 0;
    const positionMs = queue.length && state.current
      ? Math.max(0, Math.round((Number(audio.currentTime) || 0) * 1000))
      : 0;
    return { queue, index: queue.length ? index : -1, positionMs };
  }

  function scheduleSavePlayback(delay = 800) {
    if (playbackSaveTimer) clearTimeout(playbackSaveTimer);
    playbackSaveTimer = setTimeout(() => {
      playbackSaveTimer = null;
      const payload = snapshotPlayback();
      api('/api/playback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }).catch(() => {});
    }, delay);
  }

  function savePlaybackBeacon() {
    const payload = snapshotPlayback();
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (apiToken) headers['X-Sonisle-Token'] = apiToken;
      fetch('/api/playback', {
        method: 'POST',
        keepalive: true,
        headers,
        body: JSON.stringify(payload),
      }).catch(() => {});
    } catch { /* ignore */ }
  }

  function hideResumeBar() {
    const bar = $('#resumeBar');
    if (bar) bar.hidden = true;
  }

  async function loadSavedPlayback() {
    const saved = await api('/api/playback').catch(() => null);
    if (!saved || !saved.ok || !Array.isArray(saved.queue) || !saved.queue.length) return null;
    state.savedPlayback = saved;
    const stale = saved.savedAt && Date.now() - saved.savedAt > 24 * 60 * 60 * 1000;
    const index = stale ? 0 : Math.max(0, Math.min(saved.queue.length - 1, Number(saved.index) || 0));
    const current = saved.queue[index] || {};
    const text = $('#resumeText');
    if (text) {
      const total = Math.max(0, Math.round((Number(saved.positionMs) || 0) / 1000));
      text.textContent = stale
        ? '上次播放队列已保存（' + saved.queue.length + ' 首），可从头开始播放'
        : '继续上次播放：' + (current.name || '未知歌曲') + ' · ' +
          Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
    }
    const resumeBtn = $('#ubResume');
    if (resumeBtn) resumeBtn.textContent = stale ? '从头播放' : '继续播放';
    const restartBtn = $('#ubRestartQueue');
    if (restartBtn) restartBtn.hidden = Boolean(stale);
    const bar = $('#resumeBar');
    if (bar) bar.hidden = false;
    return saved;
  }

  function applySavedQueue(mode) {
    const saved = state.savedPlayback;
    if (!saved || !Array.isArray(saved.queue) || !saved.queue.length) {
      hideResumeBar();
      return;
    }
    const stale = saved.savedAt && Date.now() - saved.savedAt > 24 * 60 * 60 * 1000;
    const restart = mode === 'restart' || stale;
    const queue = saved.queue.slice();
    const index = restart ? 0 : Math.max(0, Math.min(queue.length - 1, Number(saved.index) || 0));
    state.queue = queue;
    state.index = index;
    state.resumeSeekMs = restart ? 0 : Math.max(0, Number(saved.positionMs) || 0);
    hideResumeBar();
    toast(restart ? '从头开始播放' : '继续上次播放');
    playAt(index);
  }

  function clearQueueMatched() {
    const keyword = (state.queueSearch || '').trim().toLowerCase();
    if (!keyword) {
      toast('先在队列里输入要清除的歌名');
      return;
    }
    const matches = (s) =>
      String(s.name || '').toLowerCase().includes(keyword) ||
      String(s.artists || '').toLowerCase().includes(keyword);
    const removed = state.queue.filter(matches);
    if (!removed.length) {
      toast('没有匹配的队列歌曲');
      return;
    }
    const current = state.queue[state.index] || null;
    const currentRemoved = Boolean(current && matches(current));
    const nextQueue = state.queue.filter((s) => !matches(s));
    state.queue = nextQueue;
    if (currentRemoved) {
      audio.pause();
      state.current = null;
      state.substituteSource = null;
      state.substituteOrigin = null;
      state.substituteCandidates = [];
      state.index = -1;
      state.playing = false;
      setPlayIcon();
      paintPlayer();
      renderQueue();
    } else {
      state.index = current
        ? nextQueue.findIndex((s) => sameQueueTrack(s, current))
        : -1;
      renderQueue();
    }
    scheduleSavePlayback();
    toast('已清除 ' + removed.length + ' 首匹配的歌曲');
  }

  /* ------------------------------ like / download ------------------------------ */

  async function toggleLike(id) {
    if (!state.platforms.netease.loggedIn) {
      openLogin('netease');
      return;
    }
    const on = state.liked.has(Number(id));
    try {
      const res = await api('/api/like', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, like: !on }),
      });
      if (!res.ok) return toast('操作失败，登录可能已过期');
      if (on) state.liked.delete(Number(id));
      else state.liked.add(Number(id));
      toast(on ? '已取消喜欢' : '已加入我喜欢的音乐');
      $$('.track').forEach((row) => {
        if (String(row.dataset.id) === String(id)) {
          const use = row.querySelector('[data-act="like"] svg use');
          if (use) use.setAttribute('href', on ? '#i-heart-o' : '#i-heart');
        }
      });
      paintPlayer();
    } catch (e) {
      toast(e.message);
    }
  }

  function download(track) {
    const params = new URLSearchParams({ platform: platOf(track), id: String(track.id), level: 'exhigh' });
    if (track.extra && track.extra.mediaMid) params.set('mediaMid', track.extra.mediaMid);
    if (track.name) params.set('name', track.name);
    if (track.artists) params.set('artists', track.artists);
    if (apiToken) params.set('token', apiToken);
    const a = document.createElement('a');
    a.href = '/api/download?' + params.toString();
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast('开始下载：' + track.name);
  }

  /* ------------------------------ 换源 ------------------------------ */

  function shortReason(reason) {
    const r = String(reason || '');
    if (!r) return '不可用';
    if (/会员|vip/i.test(r)) return '需会员';
    if (/登录|票据|ticket/i.test(r)) return '需登录';
    if (/试听/.test(r)) return '仅试听';
    if (/版权/.test(r)) return '无版权';
    if (/不存在|无法获取|下架/.test(r)) return '已失效';
    return r.length > 6 ? r.slice(0, 6) : r;
  }

  async function openSwap() {
    const origin = state.substituteOrigin || state.current;
    if (!origin) return;
    $('#sourceModal').classList.add('open');
    $('#sourceHint').textContent = '三个平台的可用版本，按相似度与可播放性排序';

    let list = state.substituteCandidates || [];
    if (!list.length) {
      $('#sourceList').innerHTML = '<div class="loading">正在三个平台查找…</div>';
      const picked = await collectSubstitutes(origin);
      list = picked.list;
      state.substituteCandidates = list;
    }
    if (!list.length) {
      $('#sourceList').innerHTML = '<div class="empty">三个平台都没有找到可用的版本</div>';
      return;
    }

    $('#sourceList').innerHTML = list
      .map((c, i) => {
        const p = platOf(c);
        const ok = c.playable !== false;
        return (
          '<div class="source-item' + (ok ? '' : ' dim') + '" data-si="' + i + '">' +
          platTag(p) +
          '<div class="si-main"><div class="si-name">' + esc(c.name) + '</div>' +
          '<div class="si-sub">' + esc(c.artists || '') + (c.album ? ' · ' + esc(c.album) : '') + '</div></div>' +
          '<div class="si-right">' + fmtTime(c.duration) +
          '<span class="si-tag ' + (ok ? 'ok' : 'no') + '" title="' + esc(c.reason || '') + '">' +
          (ok ? '可播放' : esc(shortReason(c.reason))) + '</span>' +
          '</div></div>'
        );
      })
      .join('');
    $('#sourceList').dataset.list = JSON.stringify(list);
  }

  async function applySwap(candidate) {
    if (!candidate) return;
    closeModal('sourceModal');
    // 手动选版本：保留原曲作为基准，顶部「当前播放来自 X」不消失
    await loadAndPlay(candidate, { asSubstitute: platOf(candidate) });
  }

  /* ------------------------------ 我喜欢（三平台） ------------------------------ */

  function loginInline(platform) {
    return (
      '<div class="like-login">' +
      platTag(platform) +
      '<span>' + platMeta(platform).name + ' 未登录，看不到这一栏的收藏</span>' +
      '<button class="pill primary" data-act="open-login" data-platform="' + platform + '">登录' +
      platMeta(platform).name + '</button>' +
      '</div>'
    );
  }

  /* ------------------------------ 我喜欢（三平台 + 搜索） ------------------------------ */

  const LIKES = {
    q: '',
    tab: 'netease',
    ne: { ids: [], songs: [], likedId: 0 },
    qq: { songs: [], error: '' },
    bili: { folders: [], error: '' },
  };

  const LIKE_TABS = [
    ['netease', '网易云'],
    ['qq', 'QQ 音乐'],
    ['bilibili', '哔哩哔哩'],
  ];

  async function fetchSongDetails(ids) {
    const out = [];
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      if (!chunk.length) continue;
      const data = await api('/api/song/detail?ids=' + chunk.join(',')).catch(() => ({ songs: [] }));
      out.push(...(data.songs || []));
    }
    return out;
  }

  function matchSong(song, q) {
    if (!q) return true;
    const hay = (
      String(song.name || '') + ' ' + String(song.artists || '') + ' ' + String(song.album || '')
    ).toLowerCase();
    return q
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .every((w) => hay.includes(w));
  }

  function likesLoggedIn(tab) {
    return Boolean((state.platforms[tab] || {}).loggedIn);
  }

  function likesCount(tab) {
    if (tab === 'netease') return LIKES.ne.ids.length;
    if (tab === 'qq') return LIKES.qq.songs.length;
    return LIKES.bili.folders.length;
  }

  function likesSkeleton() {
    const tabs = LIKE_TABS.map(([key, label]) => {
      const on = LIKES.tab === key;
      const logged = likesLoggedIn(key);
      return (
        '<button class="tab' + (on ? ' active' : '') + '" data-like-tab="' + key + '">' +
        '<span>' + label + '</span>' +
        (logged
          ? '<span class="lt-count" data-like-count="' + key + '">' + likesCount(key) + '</span>'
          : '<span class="lt-off">未登录</span>') +
        '</button>'
      );
    }).join('');

    return (
      '<div class="section"><div class="section-head"><h2>我喜欢</h2>' +
      '<span class="more">三个平台的收藏各自独立</span></div>' +
      '<div class="likes-filter"><svg><use href="#i-search"/></svg>' +
      '<input id="likesFilter" type="search" placeholder="在当前平台里搜索歌名 / 歌手 / 专辑" />' +
      '<span class="lf-info" id="likesFilterInfo"></span></div>' +
      '<div class="tabs likes-tabs" id="likesTabs">' + tabs + '</div>' +
      '<div id="likesPane"></div></div>'
    );
  }

  function likesTable(list, opts) {
    const table = trackTable(list);
    const gid = window.__lastGroup;
    return (
      '<div class="like-actions">' +
      '<button class="pill primary" data-act="play-all" data-group-ref="' + gid + '">播放全部</button>' +
      '<button class="pill" data-act="queue-all" data-group-ref="' + gid + '">加入播放列表</button>' +
      (opts && opts.more
        ? '<button class="pill" data-act="' + (opts.moreAct || 'more-likes') + '">加载更多（还有 ' +
          opts.more + ' 首）</button>'
        : '') +
      '</div>' + table
    );
  }

  function foldersGrid(list) {
    return (
      '<div class="grid-cards">' +
      list.map((f) =>
        '<div class="card" data-kind="biliFolder" data-id="' + f.id + '" data-platform="bilibili" data-name="' + esc(f.name) + '">' +
        '<div class="cover folder-cover"><span>' + esc(f.name) + '</span></div>' +
        '<div class="c-name">' + esc(f.name) + '</div>' +
        '<div class="c-sub">' + f.count + ' 个内容</div></div>').join('') +
      '</div>'
    );
  }

  function paintLikes() {
    const q = LIKES.q.trim();
    const pane = $('#likesPane');
    if (!pane) return;

    // 标签状态与计数
    $$('#likesTabs .tab').forEach((btn) => {
      const key = btn.dataset.likeTab;
      btn.classList.toggle('active', key === LIKES.tab);
      const mark = btn.querySelector('.lt-count, .lt-off');
      if (!mark) return;
      if (likesLoggedIn(key)) {
        mark.className = 'lt-count';
        mark.textContent = String(likesCount(key));
      } else {
        mark.className = 'lt-off';
        mark.textContent = '未登录';
      }
    });

    if (!likesLoggedIn(LIKES.tab)) {
      pane.innerHTML = '<div class="like-block">' + loginInline(LIKES.tab) + '</div>';
      const info = $('#likesFilterInfo');
      if (info) info.textContent = '';
      return;
    }

    if (LIKES.tab === 'netease') {
      const st = LIKES.ne;
      const list = st.songs.filter((s) => matchSong(s, q));
      const remain = st.ids.length - st.songs.length;
      const meta = st.ids.length
        ? '共 ' + st.ids.length + ' 首' +
          (q ? ' · 匹配 ' + list.length + ' 首' : ' · 已显示 ' + st.songs.length + ' 首') +
          (st.likedId ? ' · <a href="#/playlist/' + st.likedId + '">打开完整歌单</a>' : '')
        : '还没有喜欢的歌曲';
      pane.innerHTML =
        '<div class="like-block"><div class="lb-head">' + platTag('netease') + '<b>我喜欢的音乐</b></div>' +
        '<div class="like-meta">' + meta + '</div>' +
        (list.length
          ? likesTable(list, { more: !q && remain > 0 ? remain : 0, moreAct: 'more-likes' })
          : '<div class="empty">' + (st.ids.length ? '没有匹配的歌曲' : '还没有喜欢的歌曲') + '</div>') +
        '</div>';
    } else if (LIKES.tab === 'qq') {
      const st = LIKES.qq;
      const list = st.songs.filter((s) => matchSong(s, q));
      const meta =
        (st.songs.length ? st.songs.length + ' 首' : '没有收藏') +
        (st.error ? ' · ' + esc(st.error) : '') +
        (q && st.songs.length ? ' · 匹配 ' + list.length + ' 首' : '');
      pane.innerHTML =
        '<div class="like-block"><div class="lb-head">' + platTag('qq') + '<b>我喜欢</b></div>' +
        '<div class="like-meta">' + meta + '</div>' +
        (list.length
          ? likesTable(list, {})
          : '<div class="empty">' + (st.songs.length ? '没有匹配的歌曲' : '没有收藏') + '</div>') +
        '</div>';
    } else {
      const st = LIKES.bili;
      const kw = q.toLowerCase();
      const list = st.folders.filter((f) => !kw || String(f.name || '').toLowerCase().includes(kw));
      const meta =
        'B 站没有「喜欢」按钮，收藏夹就是它的收藏列表（' + st.folders.length + ' 个）' +
        (q ? ' · 匹配 ' + list.length + ' 个' : '');
      pane.innerHTML =
        '<div class="like-block"><div class="lb-head">' + platTag('bilibili') + '<b>收藏夹</b></div>' +
        '<div class="like-meta">' + meta + '</div>' +
        (list.length
          ? foldersGrid(list)
          : '<div class="empty">' + (st.folders.length ? '没有匹配的收藏夹' : '没有收藏夹') + '</div>') +
        '</div>';
    }

    const info = $('#likesFilterInfo');
    if (info) info.textContent = q ? '匹配 ' + (LIKES.tab === 'bilibili' ? '' : '') : '';
  }

  async function switchLikesTab(tab) {
    if (LIKES.tab === tab) return;
    LIKES.tab = tab;
    saveUiPreference({ likesTab: tab });
    const scroll = view().scrollTop;
    paintLikes();
    view().scrollTop = Math.min(scroll, 0);
  }

  async function loadAllNeteaseLikes() {
    const st = LIKES.ne;
    if (st.songs.length >= st.ids.length) return;
    const rest = st.ids.slice(st.songs.length);
    const more = await fetchSongDetails(rest);
    st.songs = st.songs.concat(more);
  }

  async function loadMoreLikes() {
    const st = LIKES.ne;
    if (!st || st.songs.length >= st.ids.length) return;
    const next = st.ids.slice(st.songs.length, st.songs.length + 100);
    const more = await fetchSongDetails(next);
    if (!more.length) {
      toast('这些歌曲的详情拿不到，可能已下架');
      return;
    }
    st.songs = st.songs.concat(more);
    const scroll = view().scrollTop;
    paintLikes();
    view().scrollTop = scroll;
    toast('已加载 ' + st.songs.length + ' / ' + st.ids.length + ' 首');
  }

  function bindLikesFilter() {
    const input = $('#likesFilter');
    if (!input) return;
    let timer = null;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        LIKES.q = input.value || '';
        // 搜索网易云时把剩余红心一起拉全，否则只能搜到已加载的 100 首
        if (LIKES.tab === 'netease' && LIKES.q.trim() && LIKES.ne.songs.length < LIKES.ne.ids.length) {
          const info = $('#likesFilterInfo');
          if (info) info.textContent = '正在载入全部红心…';
          await loadAllNeteaseLikes();
        }
        paintLikes();
      }, 220);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        input.value = '';
        LIKES.q = '';
        paintLikes();
      }
    });
  }

  async function renderLikes() {
    setHtml(loadingHtml());
    LIKES.q = '';
    LIKES.ne = { ids: [], songs: [], likedId: 0 };
    LIKES.qq = { songs: [], error: '' };
    LIKES.bili = { folders: [], error: '' };
    if (!LIKE_TABS.some(([key]) => key === LIKES.tab)) LIKES.tab = 'netease';

    const ne = state.platforms.netease || {};
    const qqP = state.platforms.qq || {};
    const biliP = state.platforms.bilibili || {};

    const jobs = [];
    if (ne.loggedIn) {
      jobs.push((async () => {
        const [plResp, likesResp] = await Promise.all([
          api('/api/user/playlists?uid=' + ne.userId).catch(() => ({ playlists: [] })),
          api('/api/favorites?platform=netease').catch(() => ({ ids: [] })),
        ]);
        const liked = (plResp.playlists || []).find((p) => p.name === '我喜欢的音乐');
        LIKES.ne.ids = likesResp.ids || [];
        LIKES.ne.likedId = liked ? liked.id : 0;
        if (LIKES.ne.ids.length) {
          LIKES.ne.songs = await fetchSongDetails(LIKES.ne.ids.slice(0, 100));
        }
      })());
    }
    if (qqP.loggedIn) {
      jobs.push((async () => {
        const data = await api('/api/favorites?platform=qq').catch(() => ({ songs: [], error: '' }));
        LIKES.qq.songs = data.songs || [];
        LIKES.qq.error = data.error || '';
      })());
    }
    if (biliP.loggedIn) {
      jobs.push((async () => {
        const data = await api('/api/favorites?platform=bilibili').catch(() => ({ folders: [], error: '' }));
        LIKES.bili.folders = data.folders || [];
        LIKES.bili.error = data.error || '';
      })());
    }
    await Promise.all(jobs);

    setHtml(likesSkeleton());
    paintLikes();
    bindLikesFilter();
  }

  /* ------------------------------ platforms / login ------------------------------ */

  function paintSidePlatforms() {
    const box = $('#sidePlatforms');
    box.innerHTML =
      '<div class="sp-title">平台账号 · 点击登录</div>' +
      ['netease', 'qq', 'bilibili']
        .map((key) => {
          const p = state.platforms[key] || {};
          return '<button class="sp-row' + (p.loggedIn ? '' : ' sp-login') + '" data-act="open-login" data-platform="' + key + '">' +
            platTag(key) +
            '<span class="sp-state ' + (p.loggedIn ? 'on' : '') + '">' +
            (p.loggedIn ? esc((p.nickname || '已登录').slice(0, 8)) : '登录') + '</span>' +
            (p.loggedIn ? '' : '<svg class="sp-arrow"><use href="#i-fwd"/></svg>') +
            '</button>';
        })
        .join('');
    paintTopLogin();
  }

  function paintTopLogin() {
    const btn = $('#btnTopLogin');
    if (!btn) return;
    const logged = ['netease', 'qq', 'bilibili'].filter((k) => state.platforms[k] && state.platforms[k].loggedIn);
    if (logged.length) {
      btn.textContent = '账号 · ' + logged.length;
      btn.classList.remove('primary');
    } else {
      btn.textContent = '登录';
      btn.classList.add('primary');
    }
  }

  async function loadPlatforms() {
    try {
      const data = await api('/api/platforms');
      for (const p of data.platforms || []) {
        state.platforms[p.key] = {
          loggedIn: Boolean(p.loggedIn),
          nickname: p.nickname || '',
          avatar: p.avatar || '',
        };
      }
      const netease = state.platforms.netease;
      if (netease.loggedIn) {
        const acct = await api('/api/account?platform=netease').catch(() => ({}));
        if (acct.profile) {
          netease.userId = acct.profile.userId;
          netease.nickname = acct.profile.nickname;
          netease.avatar = acct.profile.avatar;
        }
        const liked = await api('/api/favorites?platform=netease').catch(() => ({ ids: [] }));
        state.liked = new Set((liked.ids || []).map(Number));
      }
    } catch (e) {
      console.error('platforms', e);
    }
    paintSidePlatforms();
    paintLoginStates();
  }

  function paintLoginStates() {
    const map = {
      netease: '#stateNetease',
      qq: '#stateQq',
      bilibili: '#stateBili',
    };
    for (const [key, sel] of Object.entries(map)) {
      const el = $(sel);
      if (!el) continue;
      const p = state.platforms[key] || {};
      el.innerHTML = p.loggedIn
        ? '<span class="ok">已登录</span> ' + esc(p.nickname || '') +
          ' <button class="text-btn" data-act="logout" data-platform="' + key + '">退出</button>'
        : '<span class="off">未登录</span>';
    }
  }

  async function logout(platform) {
    await api('/api/logout?platform=' + platform, { method: 'POST' });
    state.platforms[platform] = { loggedIn: false };
    if (platform === 'netease') state.liked.clear();
    paintSidePlatforms();
    paintLoginStates();
    toast('已退出 ' + platMeta(platform).name);
    render();
  }

  /* ------------------------------ login modal ------------------------------ */

  let qrTimer = null;
  let qrKey = null;
  let biliQrTimer = null;
  let biliQrKey = null;

  /* ---- 云端官方登录窗口（与桌面端 Electron 官方登录窗口同款流程） ---- */
  const bl = {
    sid: '',
    token: '',
    platform: '',
    width: 650,
    height: 820,
    es: null,
    lastValue: '',
    composing: false,
    pointerDown: false,
    pendingMove: null,
    moveTimer: null,
  };

  function blStatus(text) {
    const el = $('#blStatus');
    if (el) el.textContent = text || '';
  }

  function blSendInput(payload) {
    if (!bl.sid || !bl.token) return;
    fetch(
      '/api/login/browser/input?sid=' + encodeURIComponent(bl.sid) +
        '&token=' + encodeURIComponent(bl.token),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        keepalive: true,
      }
    ).catch(() => {});
  }

  function blQueueMove(x, y) {
    bl.pendingMove = { x, y };
    if (bl.moveTimer) return;
    bl.moveTimer = setTimeout(() => {
      bl.moveTimer = null;
      const p = bl.pendingMove;
      bl.pendingMove = null;
      if (p) blSendInput({ type: 'pointer', action: 'move', x: p.x, y: p.y });
    }, 45);
  }

  function blPointFromEvent(e) {
    const img = $('#blScreen');
    if (!img) return { x: 0, y: 0 };
    const r = img.getBoundingClientRect();
    const x = ((e.clientX - r.left) / Math.max(1, r.width)) * bl.width;
    const y = ((e.clientY - r.top) / Math.max(1, r.height)) * bl.height;
    return {
      x: Math.max(0, Math.min(bl.width, x)),
      y: Math.max(0, Math.min(bl.height, y)),
    };
  }

  function blClose(cancelled) {
    const overlay = $('#browserLoginOverlay');
    if (overlay) overlay.hidden = true;
    if (bl.es) {
      try { bl.es.close(); } catch { /* ignore */ }
      bl.es = null;
    }
    const sid = bl.sid;
    const token = bl.token;
    bl.sid = '';
    bl.token = '';
    bl.platform = '';
    bl.lastValue = '';
    bl.composing = false;
    bl.pointerDown = false;
    if (bl.moveTimer) {
      clearTimeout(bl.moveTimer);
      bl.moveTimer = null;
    }
    bl.pendingMove = null;
    const img = $('#blScreen');
    if (img) img.removeAttribute('src');
    const input = $('#blText');
    if (input) input.value = '';
    if (cancelled && sid && token) {
      fetch('/api/login/browser/cancel?sid=' + encodeURIComponent(sid) + '&token=' + encodeURIComponent(token), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }).catch(() => {});
    }
  }

  async function blDone(msg) {
    const platform = bl.platform;
    if (msg && msg.ok) {
      blClose(false);
      await loadPlatforms();
      closeModal('loginModal');
      toast((platform === 'netease' ? '网易云' : 'QQ 音乐') + ' 登录成功');
      render();
    } else {
      const msgText = (msg && msg.error) || '登录未完成';
      blClose(false);
      const hint = $(platform === 'netease' ? '#browserLoginHintNetease' : '#browserLoginHintQq');
      if (hint) hint.textContent = msgText;
      if (msgText !== '已取消登录') toast(msgText);
    }
  }

  async function blOpen(platform, sess) {
    bl.sid = sess.sid;
    bl.token = sess.token;
    bl.platform = platform;
    bl.width = sess.width || 500;
    bl.height = sess.height || 820;
    bl.lastValue = '';
    bl.composing = false;
    bl.pointerDown = false;
    const overlay = $('#browserLoginOverlay');
    if (overlay) overlay.hidden = false;
    const title = $('#blTitle');
    if (title) title.textContent = platform === 'netease' ? '网易云音乐 · 官方登录' : 'QQ 音乐 · 官方登录';
    blStatus('正在打开官方登录页…');
    const ph = $('#blPlaceholder');
    if (ph) {
      ph.hidden = false;
      ph.textContent = '正在打开官方登录页…';
    }
    const img = $('#blScreen');
    if (img) img.removeAttribute('src');
    const input = $('#blText');
    if (input) input.value = '';
    if (bl.es) {
      try { bl.es.close(); } catch { /* ignore */ }
      bl.es = null;
    }
    const es = new EventSource(
      '/api/login/browser/events?sid=' + encodeURIComponent(bl.sid) +
        '&token=' + encodeURIComponent(bl.token)
    );
    bl.es = es;
    es.onmessage = (ev) => {
      if (bl.es !== es) return;
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === 'frame') {
        if (img) img.src = 'data:image/jpeg;base64,' + msg.jpeg;
        if (ph) ph.hidden = true;
      } else if (msg.type === 'status') {
        blStatus(msg.message);
      } else if (msg.type === 'done') {
        blDone(msg);
      }
    };
    es.onerror = () => {
      if (bl.es === es && bl.sid) blStatus('连接中断，正在重试…');
    };
  }

  async function startCloudPlatformLogin(platform) {
    const isNe = platform === 'netease';
    const btn = $(isNe ? '#btnBrowserLoginNetease' : '#btnBrowserLoginQq');
    const hint = $(isNe ? '#browserLoginHintNetease' : '#browserLoginHintQq');
    if (btn && btn.disabled) return;
    const original = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = '正在打开官方登录页…';
    }
    if (hint) hint.textContent = '登录窗口会显示在页面上，完成后会自动同步账号。';
    try {
      const r = await api('/api/login/browser/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform }),
      });
      if (!r || !r.ok) throw new Error((r && r.error) || '启动登录窗口失败');
      await blOpen(platform, r);
      if (hint) hint.textContent = '';
    } catch (e) {
      const msg = (e && e.message) || '启动登录窗口失败';
      if (hint) hint.textContent = msg;
      toast(msg);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = original;
      }
    }
  }

  function bindBrowserLoginOverlay() {
    const img = $('#blScreen');
    const input = $('#blText');
    if (!img || !input) return;

    img.addEventListener('pointerdown', (e) => {
      if (!bl.sid) return;
      e.preventDefault();
      bl.pointerDown = true;
      try { img.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      const p = blPointFromEvent(e);
      blSendInput({ type: 'pointer', action: 'down', x: p.x, y: p.y });
    });
    img.addEventListener('pointermove', (e) => {
      if (!bl.sid || !bl.pointerDown) return;
      const p = blPointFromEvent(e);
      blQueueMove(p.x, p.y);
    });
    const endPointer = (e) => {
      if (!bl.sid || !bl.pointerDown) return;
      bl.pointerDown = false;
      const p = blPointFromEvent(e);
      blSendInput({ type: 'pointer', action: 'up', x: p.x, y: p.y });
    };
    img.addEventListener('pointerup', endPointer);
    img.addEventListener('pointercancel', endPointer);
    img.addEventListener('wheel', (e) => {
      if (!bl.sid) return;
      e.preventDefault();
      const p = blPointFromEvent(e);
      blSendInput({
        type: 'wheel',
        x: p.x,
        y: p.y,
        deltaX: e.deltaX || 0,
        deltaY: e.deltaY || 0,
      });
    }, { passive: false });

    const flushText = () => {
      if (bl.composing) return;
      const val = input.value || '';
      const prev = bl.lastValue || '';
      let common = 0;
      while (common < val.length && common < prev.length && val[common] === prev[common]) common += 1;
      const removed = prev.length - common;
      const added = val.slice(common);
      for (let i = 0; i < removed; i += 1) {
        blSendInput({ type: 'key', key: 'Backspace' });
      }
      if (added) blSendInput({ type: 'text', text: added });
      bl.lastValue = val;
    };
    input.addEventListener('compositionstart', () => { bl.composing = true; });
    input.addEventListener('compositionend', () => {
      bl.composing = false;
      flushText();
    });
    input.addEventListener('input', (e) => {
      if (e.isComposing) return;
      flushText();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        blSendInput({ type: 'key', key: 'Enter' });
      }
    });

    const backspaceBtn = $('#blBackspace');
    if (backspaceBtn) backspaceBtn.onclick = () => blSendInput({ type: 'key', key: 'Backspace' });
    const enterBtn = $('#blEnter');
    if (enterBtn) enterBtn.onclick = () => blSendInput({ type: 'key', key: 'Enter' });
    const closeBtn = $('#blClose');
    if (closeBtn) closeBtn.onclick = () => blClose(true);

    document.addEventListener('keydown', (e) => {
      const overlay = $('#browserLoginOverlay');
      if (!overlay || overlay.hidden) return;
      const target = e.target;
      if (target === input || (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'))) {
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        blClose(true);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        blSendInput({ type: 'key', key: 'Enter' });
        return;
      }
      if (e.key === 'Backspace') {
        e.preventDefault();
        blSendInput({ type: 'key', key: 'Backspace' });
        return;
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        blSendInput({ type: 'text', text: e.key });
      }
    });
  }

  function openLogin(platform) {
    $('#loginModal').classList.add('open');
    switchLoginTab(platform || 'netease');
  }

  function closeModal(id) {
    $('#' + id).classList.remove('open');
    if (id === 'loginModal') {
      clearInterval(qrTimer); qrTimer = null; qrKey = null;
      clearInterval(biliQrTimer); biliQrTimer = null; biliQrKey = null;
    }
  }

  let currentNeMode = 'qr';

  function switchLoginTab(platform) {
    $$('#loginTabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.plat === platform));
    $('#paneNetease').classList.toggle('hidden', platform !== 'netease');
    $('#paneQq').classList.toggle('hidden', platform !== 'qq');
    $('#paneBili').classList.toggle('hidden', platform !== 'bilibili');
    if (platform === 'netease') {
      const details = $('#neLegacyDetails');
      if (!details || details.open) switchNeMode(currentNeMode || 'qr');
    }
    if (platform === 'bilibili' && !biliQrKey) refreshBiliQr();
  }

  async function refreshQr() {
    clearInterval(qrTimer);
    $('#qrWrap').innerHTML = '<div class="muted">正在获取二维码…</div>';
    $('#qrStatus').textContent = '正在获取二维码…';
    try {
      const data = await api('/api/login/qr');
      qrKey = data.key;
      $('#qrWrap').innerHTML = data.svg || '<div class="muted">二维码渲染失败</div>';
      $('#qrStatus').textContent = '打开网易云音乐 App 扫码登录';
      qrTimer = setInterval(async () => {
        try {
          const r = await api('/api/login/qr/check?key=' + encodeURIComponent(qrKey));
          if (r.code === 800) $('#qrStatus').textContent = '二维码已过期，请刷新';
          else if (r.code === 801) $('#qrStatus').textContent = '等待扫码（用网易云音乐 App 扫）';
          else if (r.code === 802) $('#qrStatus').textContent = '已扫码，请在手机上点击确认';
          else if (r.code === 803) {
            clearInterval(qrTimer);
            qrKey = null;
            $('#qrStatus').textContent = '登录成功';
            await loadPlatforms();
            closeModal('loginModal');
            toast('网易云登录成功');
            render();
          }
        } catch { /* ignore */ }
      }, 2000);
    } catch (e) {
      $('#qrStatus').textContent = '获取失败：' + e.message;
    }
  }

  function switchNeMode(mode) {
    currentNeMode = mode;
    $$('#neModes .subtab').forEach((t) => t.classList.toggle('active', t.dataset.nemode === mode));
    $$('#paneNetease .nemode').forEach((d) => d.classList.toggle('hidden', d.dataset.mode !== mode));
    if (mode === 'qr' && !qrKey) {
      const details = $('#neLegacyDetails');
      if (!details || details.open) refreshQr();
    }
  }

  let codeTimer = null;

  function showSmsError(data) {
    const msg = (data && (data.message || data.error)) || '登录失败';
    const code = data && data.code ? '（网易云返回 code ' + data.code + '）' : '';
    const hint = $('#neSmsHint');
    let html = esc(msg) + (code ? ' <span class="hint-code">' + esc(code) + '</span>' : '');
    if ((data && data.risk) || /风险|验证|环境|频繁|异常|稍后/.test(msg)) {
      const ip = state.egressIp ? '（当前出口 IP ' + state.egressIp + '）' : '';
      html +=
        '<div class="risk-hint">网易云判定这台服务器的网络环境有风险' + esc(ip) + '，短信能收到，但登录这一步被风控拦下（网易云返回 code 8810）。' +
        '这是网易云服务端按 IP 判定的，改代码绕不过去。可行做法：<br/>' +
        '① <b>扫码登录</b>（最稳，二维码由你手机授权，不走这条风控）<br/>' +
        '② 在你自己的手机/电脑浏览器登录 music.163.com，把 Cookie 粘到 <b>Cookie</b> 页签</div>' +
        '<div class="risk-actions"><button class="pill primary" id="btnRiskQr">改用扫码登录</button>' +
        '<button class="pill" id="btnRiskCookie">改用 Cookie 登录</button></div>';
    }
    hint.innerHTML = html;
    const qrBtn = $('#btnRiskQr');
    if (qrBtn) qrBtn.onclick = () => switchNeMode('qr');
    const ckBtn = $('#btnRiskCookie');
    if (ckBtn) ckBtn.onclick = () => switchNeMode('cookie');
    toast(msg);
  }

  async function sendCode() {
    const phone = ($('#nePhone').value || '').trim();
    const countrycode = $('#neCc').value || '86';
    if (!/^\d{6,15}$/.test(phone)) return toast('请输入正确的手机号');
    const btn = $('#btnSendCode');
    btn.disabled = true;
    try {
      const data = await api('/api/login/sms/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, countrycode }),
      });
      if (!data.ok) {
        btn.disabled = false;
        showSmsError(data);
        return;
      }
      $('#neSmsHint').innerHTML =
        '验证码已发送到 ' + esc(phone) + '，5 分钟内有效。<br/>' +
        '<span class="muted">如果一直收不到，多半是网易云风控拦截了机房 IP 的发送请求，建议改用扫码登录。</span>';
      toast('验证码已发送');
      let left = 60;
      btn.textContent = left + 's';
      clearInterval(codeTimer);
      codeTimer = setInterval(() => {
        left -= 1;
        if (left <= 0) {
          clearInterval(codeTimer);
          btn.disabled = false;
          btn.textContent = '获取验证码';
        } else {
          btn.textContent = left + 's';
        }
      }, 1000);
    } catch (e) {
      btn.disabled = false;
      toast(e.message);
    }
  }

  async function smsLogin() {
    const phone = ($('#nePhone').value || '').trim();
    const captcha = ($('#neCode').value || '').trim();
    const countrycode = $('#neCc').value || '86';
    if (!/^\d{6,15}$/.test(phone)) return toast('请输入正确的手机号');
    if (!captcha) return toast('请填写短信验证码');
    try {
      const data = await api('/api/login/sms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, captcha, countrycode }),
      });
      if (!data.ok) {
        const msg = data.message || data.error || '登录失败';
        $('#neSmsHint').textContent = msg;
        toast(msg);
        return;
      }
      await loadPlatforms();
      closeModal('loginModal');
      toast('网易云登录成功');
      render();
    } catch (e) {
      toast(e.message);
    }
  }

  async function passwordLogin() {
    const phone = ($('#nePhone').value || '').trim();
    const password = $('#nePassword').value || '';
    const countrycode = $('#neCc').value || '86';
    if (!/^\d{6,15}$/.test(phone)) return toast('请输入正确的手机号');
    if (!password) return toast('请填写密码');
    try {
      const data = await api('/api/login/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, password, countrycode }),
      });
      if (!data.ok) {
        const msg = data.message || data.error || '登录失败';
        $('#neSmsHint').textContent = msg;
        toast(msg);
        return;
      }
      await loadPlatforms();
      closeModal('loginModal');
      toast('网易云登录成功');
      render();
    } catch (e) {
      toast(e.message);
    }
  }

  async function refreshBiliQr() {
    clearInterval(biliQrTimer);
    $('#biliQrWrap').innerHTML = '<div class="muted">正在获取二维码…</div>';
    $('#biliQrStatus').textContent = '正在获取二维码…';
    try {
      const data = await api('/api/login/bili/qr');
      biliQrKey = data.key;
      $('#biliQrWrap').innerHTML = data.svg || '<div class="muted">二维码渲染失败</div>';
      $('#biliQrStatus').textContent = '打开哔哩哔哩 App 扫码登录';
      biliQrTimer = setInterval(async () => {
        try {
          const r = await api('/api/login/bili/check?key=' + encodeURIComponent(biliQrKey));
          if (r.code === 86101) $('#biliQrStatus').textContent = '等待扫码';
          else if (r.code === 86090) $('#biliQrStatus').textContent = '已扫码，请在手机上确认';
          else if (r.code === 86038) $('#biliQrStatus').textContent = '二维码已过期，请刷新';
          else if (r.code === 0) {
            clearInterval(biliQrTimer);
            biliQrKey = null;
            $('#biliQrStatus').textContent = '登录成功';
            await loadPlatforms();
            closeModal('loginModal');
            toast('哔哩哔哩登录成功');
            render();
          }
        } catch { /* ignore */ }
      }, 2000);
    } catch (e) {
      $('#biliQrStatus').textContent = '获取失败：' + e.message;
    }
  }

  async function cookieLogin(platform) {
    const map = { netease: '#cookieInputNetease', qq: '#cookieInputQq', bilibili: '#cookieInputBili' };
    const path = { netease: '/api/login/cookie', qq: '/api/login/qq', bilibili: '/api/login/bili/cookie' };
    const raw = ($(map[platform]).value || '').trim();
    if (!raw) return toast('请先粘贴 Cookie');
    try {
      const data = await api(path[platform], {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cookie: raw }),
      });
      if (!data.ok) return toast(data.error || 'Cookie 无效或已过期');
      await loadPlatforms();
      closeModal('loginModal');
      toast(
        platMeta(platform).name +
          ' 登录成功' +
          (data.csrfGenerated ? '（已自动补 __csrf）' : '')
      );
      render();
    } catch (e) {
      toast(e.message);
    }
  }

  /* ------------------------------ events ------------------------------ */

  function bind() {
    $$('[data-route]').forEach((a) => {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        go(a.getAttribute('data-route'));
      });
    });

    $('#btnBack').onclick = () => history.back();
    $('#btnFwd').onclick = () => history.forward();

    $('#btnTopLogin').onclick = () => {
      const order = ['netease', 'qq', 'bilibili'];
      const first = order.find((k) => !(state.platforms[k] && state.platforms[k].loggedIn)) || 'netease';
      openLogin(first);
    };

    $$('#platSwitch .plat-chip').forEach((btn) => {
      btn.onclick = () => {
        const p = btn.dataset.platform;
        state.searchPlatform = p;
        $$('#platSwitch .plat-chip').forEach((b) => b.classList.toggle('active', b === btn));
        const r = parseRoute();
        if (r.name === 'search') go('#/search?q=' + encodeURIComponent(r.params.get('q') || '') + '&p=' + p);
        else go('#/search?p=' + p);
      };
    });

    const form = $('#searchForm');
    const input = $('#searchInput');
    const suggest = $('#suggest');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = input.value.trim();
      if (!q) return;
      suggest.classList.remove('show');
      go('#/search?q=' + encodeURIComponent(q) + '&p=' + state.searchPlatform);
    });

    let suggestTimer = null;
    input.addEventListener('input', () => {
      clearTimeout(suggestTimer);
      const q = input.value.trim();
      if (!q) {
        suggest.classList.remove('show');
        return;
      }
      suggestTimer = setTimeout(async () => {
        try {
          const data = await api('/api/search/suggest?keywords=' + encodeURIComponent(q));
          const items = (data.items || []).slice(0, 8);
          if (!items.length) return suggest.classList.remove('show');
          suggest.innerHTML = items
            .map((s) => '<div class="suggest-item" data-q="' + esc(s) + '">' + esc(s) + '</div>')
            .join('');
          suggest.classList.add('show');
        } catch { /* ignore */ }
      }, 220);
    });
    suggest.addEventListener('click', (e) => {
      const item = e.target.closest('.suggest-item');
      if (!item) return;
      input.value = item.dataset.q;
      suggest.classList.remove('show');
      go('#/search?q=' + encodeURIComponent(item.dataset.q) + '&p=' + state.searchPlatform);
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.search-box')) suggest.classList.remove('show');
    });

    view().addEventListener('scroll', () => {
      const tabs = document.getElementById('likesTabs');
      if (!tabs) return;
      const top = view().getBoundingClientRect().top;
      tabs.classList.toggle('is-stuck', tabs.getBoundingClientRect().top <= top + 1);
    }, { passive: true });
    view().addEventListener('click', async (e) => {
      const libraryTab = e.target.closest('[data-library-tab]');
      if (libraryTab) {
        switchLibraryTab(libraryTab.dataset.libraryTab);
        return;
      }
      const likeTab = e.target.closest('[data-like-tab]');
      if (likeTab) {
        await switchLikesTab(likeTab.dataset.likeTab);
        return;
      }
      const act = e.target.closest('[data-act]');
      if (act) {
        const a = act.dataset.act;
        const songs = songsOf(act);
        if (a === 'play-card') {
          e.stopPropagation();
          await playCard(act.dataset.kind, act.dataset.id, act.dataset.platform);
          return;
        }
        if (a === 'like') { e.stopPropagation(); await toggleLike(act.dataset.id); return; }
        // 设置页
        if (a === 'check-update') { e.stopPropagation(); await checkUpdateNow(); return; }
        if (a === 'toggle-autoskip') {
          e.stopPropagation();
          const s = await updateUserSettings({ autoSkip: !state.settings.autoSkip });
          if (!s || !s.ok) {
            toast('设置保存失败');
            return;
          }
          act.textContent = state.settings.autoSkip ? '已开启' : '已关闭';
          toast(state.settings.autoSkip ? '已开启自动跳过' : '已关闭自动跳过');
          return;
        }
        if (a === 'clear-cache') { e.stopPropagation(); await clearAllCache(); return; }
        if (a === 'open-data') {
          e.stopPropagation();
          if (window.sonisleHost) await window.sonisleHost.openDataFolder();
          return;
        }
        if (a === 'open-log') {
          e.stopPropagation();
          if (window.sonisleHost) await window.sonisleHost.openLogFolder();
          return;
        }
        if (a === 'download') {
          e.stopPropagation();
          const s = songs[Number(act.dataset.index)];
          if (s) download(s);
          return;
        }
        if (a === 'swap-row') {
          e.stopPropagation();
          return;
        }
        if (a === 'add-queue') {
          e.stopPropagation();
          const s = songs[Number(act.dataset.index)];
          if (s) {
            state.queue.push(s);
            renderQueue();
            scheduleSavePlayback();
            toast('已加入播放列表');
          }
          return;
        }
        if (a === 'play-all') { playAll(songs); return; }
        if (a === 'queue-all') {
          songs.forEach((s) => state.queue.push(s));
          renderQueue();
          scheduleSavePlayback();
          toast('已加入 ' + songs.length + ' 首到播放列表');
          return;
        }
        if (a === 'open-login') { openLogin(act.dataset.platform || 'netease'); return; }
        if (a === 'logout') { await logout(act.dataset.platform); return; }
        if (a === 'search-platform') {
          const r = parseRoute();
          go('#/search?q=' + encodeURIComponent(r.params.get('q') || '') + '&p=' + act.dataset.platform);
          return;
        }
        if (a === 'top-platform') { go('#/toplist?p=' + act.dataset.platform); return; }
        if (a === 'more-bili') { await loadMoreBili(); return; }
        if (a === 'more-likes') { await loadMoreLikes(); return; }
        if (a === 'search-more') { await loadSearchPage(true); return; }
      }

      const row = e.target.closest('.track');
      if (row) {
        const songs = songsOf(row);
        const idx = Number(row.dataset.index);
        if (songs.length) {
          state.queue = songs.slice();
          playAt(idx);
        }
        return;
      }

      const card = e.target.closest('.card');
      if (card) {
        const kind = card.dataset.kind;
        const id = card.dataset.id;
        const p = card.dataset.platform || 'netease';
        if (kind === 'playlist') go('#/playlist/' + id + (p !== 'netease' ? '?p=' + p : ''));
        else if (kind === 'album') go('#/album/' + id);
        else if (kind === 'artist') go('#/artist/' + id);
        else if (kind === 'biliFolder') go('#/biliFolder/' + id + '?name=' + encodeURIComponent(card.dataset.name || '收藏夹'));
      }
    });

    // player controls
    $('#btnPlay').onclick = togglePlay;
    $('#npPlay').onclick = togglePlay;
    $('#btnNext').onclick = () => next();
    $('#npNext').onclick = () => next();
    $('#btnPrev').onclick = prev;
    $('#npPrev').onclick = prev;
    $('#npCover').onclick = openNowPlaying;
    const npMeta = document.querySelector('.np-meta');
    if (npMeta) npMeta.onclick = () => state.current && openNowPlaying();
    const npArt = $('#npArt');
    if (npArt) {
      npArt.addEventListener('click', toggleLyricsFocus);
      npArt.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggleLyricsFocus();
        }
      });
    }
    const btnLyricsBack = $('#btnLyricsBack');
    if (btnLyricsBack) btnLyricsBack.addEventListener('click', () => setLyricsFocus(false));
    const npQueue = $('#npQueue');
    if (npQueue)
      npQueue.onclick = () => {
        closeNowPlaying();
        $('#queueDrawer').classList.add('open');
      };
    const npLikeBig = $('#npLikeBig');
    if (npLikeBig) npLikeBig.onclick = () => state.current && platOf(state.current) === 'netease' && toggleLike(state.current.id);
    $('#btnCloseNP').onclick = closeNowPlaying;
    $('#btnLyric').onclick = openNowPlaying;
    $('#npLike').onclick = () => state.current && platOf(state.current) === 'netease' && toggleLike(state.current.id);
    $('#btnSwap').onclick = () => openSwap(state.current);
    $('#npSwap').onclick = () => openSwap(state.current);

    $('#btnShuffle').onclick = () => {
      state.shuffle = !state.shuffle;
      saveUiPreference({ shuffle: state.shuffle });
      $('#btnShuffle').classList.toggle('active', state.shuffle);
      toast(state.shuffle ? '随机播放已开启' : '随机播放已关闭');
    };
    $('#btnShuffle').classList.toggle('active', state.shuffle);

    function paintRepeat() {
      const btn = $('#btnRepeat');
      btn.innerHTML = '<svg><use href="' + (state.repeat === 'one' ? '#i-repeat-one' : '#i-repeat') + '"/></svg>';
      btn.classList.toggle('active', state.repeat !== 'off');
      btn.title = state.repeat === 'off' ? '列表循环：关' : state.repeat === 'all' ? '列表循环' : '单曲循环';
    }
    $('#btnRepeat').onclick = () => {
      state.repeat = state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off';
      saveUiPreference({ repeat: state.repeat });
      paintRepeat();
    };
    paintRepeat();

    const seek = $('#seek');
    const npSeek = $('#npSeek');
    const onSeek = (el) => () => {
      const dur = audio.duration && isFinite(audio.duration) ? audio.duration : 0;
      if (dur) audio.currentTime = (Number(el.value) / 1000) * dur;
    };
    seek.addEventListener('input', () => seek.style.setProperty('--p', Number(seek.value) / 10 + '%'));
    seek.addEventListener('change', onSeek(seek));
    npSeek.addEventListener('input', () => npSeek.style.setProperty('--p', Number(npSeek.value) / 10 + '%'));
    npSeek.addEventListener('change', onSeek(npSeek));

    const vol = $('#volume');
    vol.value = String(Math.round(state.volume * 100));
    vol.style.setProperty('--p', state.volume * 100 + '%');
    function paintVolumeIcon() {
      $('#btnVolume').innerHTML = '<svg><use href="' + (audio.muted || state.volume === 0 ? '#i-mute' : '#i-volume') + '"/></svg>';
    }
    vol.addEventListener('input', () => {
      state.volume = Number(vol.value) / 100;
      audio.volume = state.volume;
      audio.muted = state.volume === 0;
      saveUiPreference({ volume: state.volume });
      vol.style.setProperty('--p', state.volume * 100 + '%');
      paintVolumeIcon();
    });
    $('#btnVolume').onclick = () => { audio.muted = !audio.muted; paintVolumeIcon(); };
    paintVolumeIcon();

    const quality = $('#quality');
    quality.value = state.quality;
    quality.onchange = () => {
      state.quality = quality.value;
      saveUiPreference({ quality: state.quality });
      toast('音质已切换为 ' + QUALITY_LABEL[state.quality]);
      if (state.current) {
        const t = audio.currentTime;
        loadAndPlay(state.current).then(() => { if (t > 0) audio.currentTime = t; });
      }
    };

    $('#btnQueue').onclick = () => $('#queueDrawer').classList.toggle('open');
    $('#btnCloseQueue').onclick = () => $('#queueDrawer').classList.remove('open');
    $('#btnClearQueue').onclick = () => {
      state.queue = [];
      state.index = -1;
      state.queueSearch = '';
      const search = $('#queueSearch');
      if (search) search.value = '';
      renderQueue();
      scheduleSavePlayback();
    };
    $('#queueList').addEventListener('click', (e) => {
      const item = e.target.closest('.q-item');
      if (item) playAt(Number(item.dataset.qi));
    });
    const queueSearch = $('#queueSearch');
    if (queueSearch) {
      queueSearch.addEventListener('input', () => {
        state.queueSearch = queueSearch.value || '';
        renderQueue();
      });
    }
    const btnClearMatched = $('#btnClearMatched');
    if (btnClearMatched) btnClearMatched.addEventListener('click', clearQueueMatched);

    // 队列拖拽排序：拖拽项和目标项都使用队列原始下标，搜索过滤时也能正确换位。
    const queueList = $('#queueList');
    if (queueList) {
      let dragIndex = null;
      queueList.addEventListener('dragstart', (e) => {
        const item = e.target.closest('.q-item');
        if (!item) return;
        dragIndex = Number(item.dataset.qi);
        item.classList.add('dragging');
        try {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', String(dragIndex));
        } catch { /* ignore */ }
      });
      queueList.addEventListener('dragend', (e) => {
        const item = e.target.closest('.q-item');
        if (item) item.classList.remove('dragging');
        $$('.q-item', queueList).forEach((el) => el.classList.remove('drag-over'));
        dragIndex = null;
      });
      queueList.addEventListener('dragover', (e) => {
        if (dragIndex === null) return;
        const item = e.target.closest('.q-item');
        if (!item) return;
        e.preventDefault();
        try { e.dataTransfer.dropEffect = 'move'; } catch { /* ignore */ }
        if (Number(item.dataset.qi) !== dragIndex) item.classList.add('drag-over');
      });
      queueList.addEventListener('dragleave', (e) => {
        const item = e.target.closest('.q-item');
        if (item) item.classList.remove('drag-over');
      });
      queueList.addEventListener('drop', (e) => {
        if (dragIndex === null) return;
        const item = e.target.closest('.q-item');
        if (!item) return;
        e.preventDefault();
        const to = Number(item.dataset.qi);
        const from = dragIndex;
        dragIndex = null;
        if (!Number.isFinite(to) || to === from || from < 0 || from >= state.queue.length) return;
        if (to < 0 || to >= state.queue.length) return;
        const current = state.queue[state.index] || null;
        const [moved] = state.queue.splice(from, 1);
        state.queue.splice(to, 0, moved);
        state.index = current ? state.queue.indexOf(current) : -1;
        renderQueue();
        scheduleSavePlayback();
      });
    }

    $$('[data-close]').forEach((b) => { b.onclick = () => closeModal(b.dataset.close); });
    $$('#loginTabs .tab').forEach((t) => { t.onclick = () => switchLoginTab(t.dataset.plat); });
    $$('#neModes .subtab').forEach((t) => { t.onclick = () => switchNeMode(t.dataset.nemode); });
    $('#btnSendCode').onclick = sendCode;
    $('#btnSmsLogin').onclick = smsLogin;
    $('#btnPasswordLogin').onclick = passwordLogin;
    $$('[data-cookie]').forEach((b) => { b.onclick = () => cookieLogin(b.dataset.cookie); });
    $('#btnRefreshQr').onclick = refreshQr;
    $('#btnRefreshBiliQr').onclick = refreshBiliQr;
    const btnBrowserNetease = $('#btnBrowserLoginNetease');
    if (btnBrowserNetease) btnBrowserNetease.onclick = () => startCloudPlatformLogin('netease');
    const btnBrowserQq = $('#btnBrowserLoginQq');
    if (btnBrowserQq) btnBrowserQq.onclick = () => startCloudPlatformLogin('qq');
    bindBrowserLoginOverlay();
    const neLegacy = $('#neLegacyDetails');
    if (neLegacy) {
      neLegacy.open = false;
      neLegacy.addEventListener('toggle', () => {
        if (neLegacy.open) {
          switchNeMode(currentNeMode || 'qr');
        } else {
          clearInterval(qrTimer);
          qrTimer = null;
          qrKey = null;
        }
      });
    }
    const qqLegacy = $('#qqLegacyDetails');
    if (qqLegacy) qqLegacy.open = false;

    ['loginModal', 'sourceModal', 'sourceDialog'].forEach((id) => {
      $('#' + id).addEventListener('click', (e) => { if (e.target.id === id) closeModal(id); });
    });

    $('#sourceNotice').addEventListener('click', (e) => {
      if (e.target.closest('[data-act="open-swap"]')) openSwap();
    });

    $('#sourceList').addEventListener('click', (e) => {
      const item = e.target.closest('.source-item');
      if (!item) return;
      const list = JSON.parse($('#sourceList').dataset.list || '[]');
      applySwap(list[Number(item.dataset.si)]);
    });

    $('#sidePlatforms').addEventListener('click', (e) => {
      const row = e.target.closest('.sp-row');
      if (row) openLogin(row.dataset.platform);
    });

    // 更新提醒
    const ubDownload = $('#ubDownload');
    const ubRestart = $('#ubRestart');
    const ubClose = $('#ubClose');
    const ubPage = $('#ubPage');
    if (ubDownload) ubDownload.addEventListener('click', downloadUpdate);
    if (ubRestart) ubRestart.addEventListener('click', restartForUpdate);
    const ubResume = $('#ubResume');
    const ubRestartQueue = $('#ubRestartQueue');
    const ubDismissResume = $('#ubDismissResume');
    if (ubResume) ubResume.addEventListener('click', () => applySavedQueue('resume'));
    if (ubRestartQueue) ubRestartQueue.addEventListener('click', () => applySavedQueue('restart'));
    if (ubDismissResume) ubDismissResume.addEventListener('click', hideResumeBar);
    if (ubClose) ubClose.addEventListener('click', dismissUpdate);
    if (ubPage) {
      ubPage.addEventListener('click', () => {
        const url = (state.updateInfo && state.updateInfo.pageUrl) || '';
        if (url) window.open(url, '_blank');
      });
    }
    checkUpdate();

    // 歌词偏移微调：借来的歌词常与音频有偏差，按 0.25 秒调整
    // 睡眠定时菜单
    const npSleep = $('#npSleep');
    const sleepMenu = $('#sleepMenu');
    if (npSleep && sleepMenu) {
      npSleep.addEventListener('click', (e) => {
        e.stopPropagation();
        sleepMenu.hidden = !sleepMenu.hidden;
      });
      sleepMenu.addEventListener('click', (e) => {
        e.stopPropagation();
        const item = e.target.closest('.sm-item');
        if (!item) return;
        const minutes = Number(item.dataset.min);
        setSleepTimer(minutes);
        $$('.sm-item', sleepMenu).forEach((el) =>
          el.classList.toggle('sm-on', Number(el.dataset.min) === minutes)
        );
        sleepMenu.hidden = true;
      });
      document.addEventListener('click', () => {
        if (!sleepMenu.hidden) sleepMenu.hidden = true;
      });
    }
    paintSleepButton();
    initDesktopInfo();
    // 播放前就要知道 autoSkip，所以启动即加载，不能等打开设置页。
    loadUserSettings();

    // 歌曲操作菜单：添加到歌单 / 分享
    const npMore = $('#npMore');
    const songMenu = $('#songMenu');
    if (npMore && songMenu) {
      npMore.addEventListener('click', (e) => {
        e.stopPropagation();
        songMenu.hidden = !songMenu.hidden;
      });
      songMenu.addEventListener('click', (e) => {
        e.stopPropagation();
        const btn = e.target.closest('.sm-item');
        if (!btn) return;
        songMenu.hidden = true;
        if (btn.id === 'smAddToPlaylist') openPlaylistPicker();
        else if (btn.id === 'smShare') shareCurrent();
      });
      document.addEventListener('click', () => {
        if (!songMenu.hidden) songMenu.hidden = true;
      });
    }
    // 缓存上限用下拉框，走 change 而不是 click。
    document.addEventListener('change', async (e) => {
      const sel = e.target.closest ? e.target.closest('select[data-act="cache-limit"]') : null;
      if (!sel) return;
      const s = await updateUserSettings({ cacheLimit: Number(sel.value) });
      if (!s || !s.ok) {
        toast('设置保存失败');
        return;
      }
      // 上限变化会立刻裁剪已有缓存，直接把新数字显示出来。
      const el = $('#setCacheInfo');
      if (el) {
        el.textContent =
          '内存缓存 ' + ((s.responses) || 0) + ' 项 · 播放地址 ' + ((s.streams) || 0) + ' 项';
      }
      toast('缓存上限已设为 ' + state.settings.cacheLimit + ' 条');
    });

    const pickList = $('#pickList');
    if (pickList) {
      pickList.addEventListener('click', (e) => {
        const item = e.target.closest('.pk-item');
        if (!item) return;
        closeModal('playlistPicker');
        addCurrentToPlaylist(item.dataset.pid);
      });
    }

    const loMinus = $('#loMinus');
    const loPlus = $('#loPlus');
    const loReset = $('#loReset');
    if (loMinus) loMinus.addEventListener('click', () => nudgeLyricOffset(-LYRIC_OFFSET_STEP));
    if (loPlus) loPlus.addEventListener('click', () => nudgeLyricOffset(LYRIC_OFFSET_STEP));
    if (loReset) loReset.addEventListener('click', resetLyricOffset);
    paintLyricOffset();

    $('#lyricScroll').addEventListener('click', (e) => {
      const line = e.target.closest('.lyric-line');
      if (!line) return;
      const t = Number(line.dataset.t);
      if (isFinite(t)) audio.currentTime = Math.max(0, (t + state.lyricOffsetMs) / 1000);
    });

    audio.addEventListener('play', () => {
      state.playing = true;
      setPlayIcon();
      updateMediaSessionPlaybackState();
      scheduleSavePlayback();
    });
    audio.addEventListener('pause', () => {
      state.playing = false;
      setPlayIcon();
      updateMediaSessionPlaybackState();
      scheduleSavePlayback();
    });
    let lastPlaybackSaveAt = 0;
    audio.addEventListener('timeupdate', () => {
      setSeekProgress();
      syncLyric();
      updatePositionState();
      const now = Date.now();
      if (now - lastPlaybackSaveAt >= 5000) {
        lastPlaybackSaveAt = now;
        scheduleSavePlayback();
      }
    });
    audio.addEventListener('loadedmetadata', () => { setSeekProgress(); updatePositionState(); });
    window.addEventListener('pagehide', savePlaybackBeacon);
    window.addEventListener('beforeunload', savePlaybackBeacon);
    audio.addEventListener('ended', () => {
      // 「播完当前歌曲」模式：停在当前曲，不自动切下一首。
      if (state.sleepMode === 'song') {
        clearSleepTimer();
        toast('睡眠定时：当前歌曲已播完');
        return;
      }
      next(true);
    });
    audio.addEventListener('error', () => {
      if (state.loadingSong) return;
      toast('音频加载失败，尝试下一首');
      const now = Date.now();
      if (now - state.lastSkipGuard > 2500) {
        state.lastSkipGuard = now;
        setTimeout(() => next(true), 800);
      }
    });

    document.addEventListener('keydown', (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
      else if (e.code === 'ArrowRight' && e.altKey) next();
      else if (e.code === 'ArrowLeft' && e.altKey) prev();
      else if (e.key === 'Escape') {
        closeModal('loginModal');
        closeModal('sourceModal');
        closeNowPlaying();
        $('#queueDrawer').classList.remove('open');
      }
    });

    window.addEventListener('hashchange', render);
  }

  async function playCard(kind, id, platform) {
    try {
      if (kind === 'playlist') {
        const data = platform === 'qq'
          ? await api('/api/playlist?platform=qq&id=' + encodeURIComponent(id))
          : await api('/api/playlist?id=' + encodeURIComponent(id));
        playAll(data.playlist.tracks || []);
      } else if (kind === 'album') {
        const data = await api('/api/album?id=' + encodeURIComponent(id));
        playAll(data.songs || []);
      } else {
        go('#/artist/' + id);
      }
    } catch (e) {
      toast(e.message);
    }
  }

  /* ------------------------------ boot ------------------------------ */

  (async () => {
    // 桌面端把每次启动的随机令牌从 preload 取出来；纯网页版没有这一层。
    if (window.sonisleHost && typeof window.sonisleHost.getApiToken === 'function') {
      try {
        apiToken = (await window.sonisleHost.getApiToken()) || '';
      } catch {
        apiToken = '';
      }
    }
    await loadUserSettings();
    LIKES.tab = state.settings.ui.likesTab || 'netease';
    setInterval(tickScrobble, 1000);
    bind();
    await loadSavedPlayback();
    setPlayIcon();
    setSeekProgress();
    $('#quality').value = state.quality;
    window.__sonisle = { state, openSwap, showSourceDialog, playAll, loadAndPlay, paintPlayer, paintSubstitute, showSmsError };
    api('/api/health')
      .then((d) => { state.egressIp = (d && d.egressIp) || ''; })
      .catch(() => {});
    loadPlatforms().then(() => render());
  })();
})();
