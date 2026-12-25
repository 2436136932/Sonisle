import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  QQ_OAUTH_URL,
  platformLoginOptions,
  browserUserAgent,
  cookieJarFromElectron,
  cookieHeader,
  loginCookiesReady,
  extractQqAuthCode,
  buildQqExchangePayload,
  qqCookiesFromLoginData,
  parseQqLoginResponse,
  parseSetCookie,
} = require('../electron/platform-login.js')

test('网易云官方登录页使用手机 UA，QQ 使用桌面 UA', () => {
  const ne = platformLoginOptions('netease', '130.0.6723.191')
  assert.equal(ne.url, 'https://music.163.com/m/login')
  assert.equal(ne.mobile, true)
  assert.ok(ne.userAgent.includes('Android'))
  assert.ok(ne.userAgent.includes('Chrome/130.0.6723.191'))
  assert.ok(ne.userAgent.includes('Mobile Safari'))

  const qq = platformLoginOptions('qq', '130.0.6723.191')
  assert.equal(qq.mobile, false)
  assert.ok(qq.url.startsWith('https://graph.qq.com/oauth2.0/authorize?'))
  assert.ok(qq.url.includes('client_id=100497308'))
  assert.ok(qq.url.includes('redirect_uri=https%3A%2F%2Fy.qq.com%2Fportal%2Fwx_redirect.html'))
  assert.ok(qq.userAgent.includes('Windows NT'))
  assert.equal(qq.userAgent.includes('Mobile'), false)
})

test('未知平台拒绝生成登录配置', () => {
  assert.throws(() => platformLoginOptions('unknown', '130.0.0.0'), /unsupported login platform/)
  assert.throws(() => browserUserAgent('bilibili', '130.0.0.0'), /unsupported login platform/)
})

test('Cookie 键值表按域名/路径从宽到窄合并，空值不进入', () => {
  const jar = cookieJarFromElectron([
    { name: 'MUSIC_U', value: 'specific', domain: '.music.163.com', path: '/m' },
    { name: 'MUSIC_U', value: 'broad', domain: '.163.com', path: '/' },
    { name: '__csrf', value: 'csrf-token', domain: '.music.163.com', path: '/' },
    { name: 'NMTID', value: '', domain: '.music.163.com', path: '/' },
  ])
  assert.equal(jar.MUSIC_U, 'specific')
  assert.equal(jar.__csrf, 'csrf-token')
  assert.equal('NMTID' in jar, false)
  assert.equal(cookieHeader(jar), 'MUSIC_U=specific; __csrf=csrf-token')
})

test('登录完成条件分别为 MUSIC_U 与 QQ uin + 音乐票据', () => {
  assert.equal(loginCookiesReady('netease', { NMTID: 'x' }), false)
  assert.equal(loginCookiesReady('netease', { MUSIC_U: 'token' }), true)
  assert.equal(loginCookiesReady('netease', { MUSIC_U: '   ' }), false)

  assert.equal(loginCookiesReady('qq', { uin: '12345' }), false)
  assert.equal(loginCookiesReady('qq', { uin: '12345', qm_keyst: 'key' }), true)
  assert.equal(loginCookiesReady('qq', { wxuin: '12345', qqmusic_key_1: 'key' }), true)
  assert.equal(loginCookiesReady('qq', { uin: '0', qqmusic_key: 'key' }), false)
  assert.equal(loginCookiesReady('qq', {}), false)
})

test('只从 y.qq.com 的 OAuth 回调中提取 code', () => {
  assert.equal(
    extractQqAuthCode('https://y.qq.com/portal/wx_redirect.html?code=abc123&state=state'),
    'abc123'
  )
  assert.equal(extractQqAuthCode('https://y.qq.com/portal/profile.html'), null)
  assert.equal(extractQqAuthCode('https://evil.example/?code=abc'), null)
  assert.equal(extractQqAuthCode('not a url'), null)
})

test('QQ 换票使用 QQConnectLogin.LoginServer / QQLogin 协议', () => {
  const payload = JSON.parse(buildQqExchangePayload('the-code'))
  assert.equal(payload.comm.tmeLoginType, '2')
  assert.equal(payload.comm.tmeAppID, 'qqmusic')
  assert.equal(payload.comm.uid, '0')
  assert.equal(payload['QQConnectLogin.LoginServer'].module, 'QQConnectLogin.LoginServer')
  assert.equal(payload['QQConnectLogin.LoginServer'].method, 'QQLogin')
  assert.deepEqual(payload['QQConnectLogin.LoginServer'].param, { code: 'the-code' })

  const loginJson = JSON.stringify({
    code: 0,
    'QQConnectLogin.LoginServer': {
      code: 0,
      data: {
        musicid: 123456789,
        str_musicid: '123456789',
        musickey: 'Q_H_L_test_key',
        refresh_token: 'refresh-token',
        access_token: 'access-token',
        openid: 'openid-value',
        unionid: 'unionid-value',
        expired_at: 1799999999,
        musickeyCreateTime: 1799900000,
      },
    },
  })
  const parsed = parseQqLoginResponse(loginJson, 200)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.cookies.uin, '123456789')
  assert.equal(parsed.cookies.qm_keyst, 'Q_H_L_test_key')
  assert.equal(parsed.cookies.qqmusic_key, 'Q_H_L_test_key')
  assert.equal(parsed.cookies['psrf_qqrefresh_token'], 'refresh-token')
  assert.equal(parsed.cookies['psrf_qqaccess_token'], 'access-token')
  assert.equal(parsed.cookies['psrf_qqopenid'], 'openid-value')
  assert.equal(parsed.cookies['psrf_qqunionid'], 'unionid-value')
  assert.equal(parsed.cookies.tmeLoginType, '2')

  const failed = parseQqLoginResponse(
    JSON.stringify({
      code: 0,
      'QQConnectLogin.LoginServer': { code: 1000, data: { errMsg: 'invalid code' } },
    }),
    200
  )
  assert.equal(failed.ok, false)
  assert.equal(failed.code, 1000)
  assert.equal(failed.error, 'invalid code')
  assert.equal(parseQqLoginResponse('not json', 200).ok, false)
  assert.equal(parseQqLoginResponse(loginJson, 500).ok, false)
  assert.equal(qqCookiesFromLoginData({ musicid: 123 }), null)
  assert.equal(qqCookiesFromLoginData({ musicid: 123, musickey: 'key' }).uin, '123')
})

test('Set-Cookie 解析为 Electron session.cookies.set 参数', () => {
  const cookie = parseSetCookie(
    'qm_keyst=abc%3D123; Domain=.qq.com; Path=/; Max-Age=3600; Secure; HttpOnly; SameSite=None',
    'y.qq.com'
  )
  assert.equal(cookie.url, 'https://qq.com/')
  assert.equal(cookie.name, 'qm_keyst')
  assert.equal(cookie.value, 'abc%3D123')
  assert.equal(cookie.domain, '.qq.com')
  assert.equal(cookie.path, '/')
  assert.equal(cookie.secure, true)
  assert.equal(cookie.httpOnly, true)
  assert.equal(cookie.sameSite, 'no_restriction')
  assert.ok(cookie.expirationDate > Date.now() / 1000 + 3000)

  const bare = parseSetCookie('uin=o123; Path=/', 'y.qq.com')
  assert.equal(bare.domain, undefined)
  assert.equal(bare.expirationDate, undefined)
  assert.equal(parseSetCookie('deleted=deleted; Path=/', 'y.qq.com'), null)
  assert.equal(parseSetCookie('bad-line'), null)
  assert.ok(QQ_OAUTH_URL.includes('display=pc'))
})
