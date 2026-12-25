'use strict'

/**
 * 桌面端官方登录页配置与 Cookie 处理。
 *
 * 这里只放纯函数，方便单测；Electron 窗口、session 和 IPC 留在 main.js。
 * 网易云使用手机 H5 登录页（扫码 / 手机号验证码 / 密码），QQ 音乐走 QQ 互联
 * OAuth（扫码 / QQ 账号登录），两者都拿官方页面自己下发的 Cookie，不再由本地
 * 服务端伪造客户端指纹去调二维码接口。
 */

const QQ_REDIRECT_URI =
  'https://y.qq.com/portal/wx_redirect.html?login_type=1&surl=https%3A%2F%2Fy.qq.com%2F'

const QQ_OAUTH_URL =
  'https://graph.qq.com/oauth2.0/authorize' +
  '?response_type=code' +
  '&client_id=100497308' +
  '&redirect_uri=' +
  encodeURIComponent(QQ_REDIRECT_URI) +
  '&state=state' +
  '&display=pc' +
  '&scope=get_user_info%2Cget_app_friends'

const QQ_GATEWAY = 'https://u.y.qq.com/cgi-bin/musicu.fcg'
const QQ_APP_ID = '100497308'

const PLATFORM_CONFIG = {
  netease: {
    title: '网易云音乐 · 官方登录',
    url: 'https://music.163.com/m/login',
    width: 500,
    height: 820,
    minWidth: 400,
    minHeight: 620,
    mobile: true,
    importPath: '/api/login/cookie',
    cookieHosts: ['music.163.com', 'y.music.163.com'],
  },
  qq: {
    title: 'QQ 音乐 · 官方登录',
    url: QQ_OAUTH_URL,
    width: 1024,
    height: 780,
    minWidth: 780,
    minHeight: 620,
    mobile: false,
    importPath: '/api/login/qq',
    cookieHosts: ['y.qq.com', 'qq.com'],
  },
}

function browserUserAgent(platform, chromeVersion) {
  const config = PLATFORM_CONFIG[platform]
  if (!config) throw new Error(`unsupported login platform: ${platform}`)
  const chrome = String(chromeVersion || '130.0.6723.191').trim()
  if (config.mobile) {
    return (
      'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240805.005) ' +
      'AppleWebKit/537.36 (KHTML, like Gecko) ' +
      `Chrome/${chrome} Mobile Safari/537.36`
    )
  }
  return (
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ' +
    'AppleWebKit/537.36 (KHTML, like Gecko) ' +
    `Chrome/${chrome} Safari/537.36`
  )
}

function platformLoginOptions(platform, chromeVersion) {
  const config = PLATFORM_CONFIG[platform]
  if (!config) throw new Error(`unsupported login platform: ${platform}`)
  return Object.assign({}, config, {
    userAgent: browserUserAgent(platform, chromeVersion),
  })
}

/** 将 Electron cookies.get() 的结果整理成可写入本地 session 的键值表。 */
function cookieJarFromElectron(cookies) {
  const jar = {}
  const sorted = (cookies || [])
    .filter((c) => c && c.name && c.value !== undefined && c.value !== null && c.value !== '')
    .sort(
      (a, b) =>
        String(a.domain || '').length - String(b.domain || '').length ||
        String(a.path || '/').length - String(b.path || '/').length
    )
  for (const cookie of sorted) jar[cookie.name] = String(cookie.value)
  return jar
}

function cookieHeader(jar) {
  return Object.entries(jar || {})
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([name, value]) => `${name}=${value}`)
    .join('; ')
}

function loginCookiesReady(platform, jar) {
  const cookies = jar || {}
  if (platform === 'netease') return Boolean(String(cookies.MUSIC_U || '').trim())
  if (platform === 'qq') {
    const uin = String(cookies.uin || cookies.wxuin || '').trim()
    const key = String(cookies.qm_keyst || cookies.qqmusic_key || cookies.qqmusic_key_1 || '').trim()
    return Boolean(uin && uin !== '0' && key)
  }
  return false
}

/** QQ OAuth 登录后回调到 y.qq.com 时会带 code；返回 code 或 null。 */
function extractQqAuthCode(rawUrl) {
  let parsed
  try {
    parsed = new URL(String(rawUrl || ''))
  } catch {
    return null
  }
  if (!/(^|\.)y\.qq\.com$/i.test(parsed.hostname)) return null
  const code = parsed.searchParams.get('code')
  return code && code.trim() ? code.trim() : null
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
  })
}

function qqCookiesFromLoginData(data) {
  if (!data || typeof data !== 'object') return null
  const musickey = String(data.musickey || '').trim()
  const uin = String(data.str_musicid || data.strMusicId || data.musicid || '').trim()
  if (!musickey || !uin || uin === '0') return null
  const cookies = {
    login_type: '1',
    tmeLoginType: '2',
    uin,
    qqmusic_uin: uin,
    qm_keyst: musickey,
    qqmusic_key: musickey,
  }
  const copy = (name, value) => {
    if (value === undefined || value === null) return
    const text = String(value).trim()
    if (text && text !== '0') cookies[name] = text
  }
  copy('psrf_qqopenid', data.openid)
  copy('psrf_qqunionid', data.unionid)
  copy('psrf_qqaccess_token', data.access_token)
  copy('psrf_qqrefresh_token', data.refresh_token)
  copy('psrf_qqrefresh_key', data.refresh_key)
  copy('psrf_access_token_expiresAt', data.expired_at || data.expiredAt)
  copy('psrf_musickey_createtime', data.musickeyCreateTime)
  copy('euin', data.encryptUin)
  return cookies
}

function parseQqLoginResponse(bodyText, statusCode = 200) {
  if (statusCode < 200 || statusCode >= 300) {
    return { ok: false, code: statusCode, error: `HTTP ${statusCode}`, cookies: null }
  }
  try {
    const json = JSON.parse(bodyText)
    const result = json && json['QQConnectLogin.LoginServer']
    if (!result) return { ok: false, code: -1, error: 'missing QQConnectLogin.LoginServer', cookies: null }
    if (String(result.code) !== '0') {
      const data = result.data || {}
      return {
        ok: false,
        code: result.code,
        error: String(result.msg || result.message || data.errMsg || data.errtip || 'QQLogin rejected'),
        cookies: null,
      }
    }
    const cookies = qqCookiesFromLoginData(result.data)
    if (!cookies) return { ok: false, code: -1, error: 'missing musickey or uin', cookies: null }
    return { ok: true, code: 0, error: '', cookies }
  } catch {
    return { ok: false, code: -1, error: 'invalid JSON', cookies: null }
  }
}

function sameSiteForElectron(raw) {
  const value = String(raw || '').trim().toLowerCase()
  if (value === 'strict') return 'strict'
  if (value === 'lax') return 'lax'
  if (value === 'none') return 'no_restriction'
  return null
}

/**
 * 把 Set-Cookie 响应行转换为 Electron cookies.set 的 details。
 *
 * QQ 互联换取票据的网关可能通过 Set-Cookie 下发 qm_keyst；把响应头写回
 * 登录窗口的 session，后续还能由现有会话轮询统一收口。
 */
function parseSetCookie(line, fallbackHost = 'y.qq.com') {
  const parts = String(line || '').split(';')
  const pair = parts.shift() || ''
  const eq = pair.indexOf('=')
  if (eq <= 0) return null
  const name = pair.slice(0, eq).trim()
  const value = pair.slice(eq + 1).trim()
  if (!name || !value || value.toLowerCase() === 'deleted') return null

  let domain = ''
  let cookiePath = '/'
  let secure = false
  let httpOnly = false
  let maxAge = null
  let expires = null
  let sameSite = null
  for (const rawAttr of parts) {
    const attr = rawAttr.trim()
    if (!attr) continue
    const idx = attr.indexOf('=')
    const key = (idx < 0 ? attr : attr.slice(0, idx)).trim().toLowerCase()
    const val = idx < 0 ? '' : attr.slice(idx + 1).trim()
    if (key === 'domain') domain = val
    else if (key === 'path') cookiePath = val || '/'
    else if (key === 'secure') secure = true
    else if (key === 'httponly') httpOnly = true
    else if (key === 'max-age') maxAge = Number(val)
    else if (key === 'expires') expires = Date.parse(val)
    else if (key === 'samesite') sameSite = sameSiteForElectron(val)
  }
  const cleanDomain = domain.replace(/^\./, '') || fallbackHost
  const details = {
    url: `https://${cleanDomain}/`,
    name,
    value,
    path: cookiePath || '/',
    secure,
    httpOnly,
  }
  if (domain) details.domain = domain
  if (maxAge !== null && Number.isFinite(maxAge) && maxAge > 0) {
    details.expirationDate = Math.floor(Date.now() / 1000) + maxAge
  } else if (expires !== null && Number.isFinite(expires)) {
    details.expirationDate = Math.floor(expires / 1000)
  }
  if (sameSite) details.sameSite = sameSite
  return details
}

module.exports = {
  QQ_OAUTH_URL,
  QQ_GATEWAY,
  PLATFORM_CONFIG,
  browserUserAgent,
  platformLoginOptions,
  cookieJarFromElectron,
  cookieHeader,
  loginCookiesReady,
  extractQqAuthCode,
  buildQqExchangePayload,
  qqCookiesFromLoginData,
  parseQqLoginResponse,
  parseSetCookie,
}
