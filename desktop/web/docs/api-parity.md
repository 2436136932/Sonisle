# 与 Android 端的接口对齐说明

网页版不是把 App 翻译了一遍，但有三处逻辑必须和 Android 端保持一致，
否则会出现「App 能播、网页播不了」这类问题。改动其中任意一处时，请对照检查另一边。

| # | 内容 | Android 端 | 网页版 |
| --- | --- | --- | --- |
| 1 | 网易云加密与域名 | `ncmapi/src/main/java/com/rcmiku/ncmapi/api/NeteaseCrypto.kt` | `lib/ncm.js` |
| 2 | 接口路由表 | `ncmapi/src/main/java/com/rcmiku/ncmapi/api/ApiClient.kt` | `lib/ncm.js` 的 `buildRoute()` |
| 3 | 换源打分 | `app/src/main/java/com/rcmiku/music/platform/PlatformManager.kt` | `server.js` 的 `/api/match` |

## 1. 加密

两端都要维护同一组常量：

- `presetKey = 0CoJUm6Qyw8W8jud`
- `eapiKey = e82ckenh8dichen8`
- `iv = 0102030405060708`
- RSA 公钥（weapi 的 `encSecKey`）

网页版额外要求：`NeteaseClientConfig` 里的 UA、`appver`、`channel`、`versioncode`、`resolution`
这几个 Cookie 覆盖项必须和 App 一致，否则接口会返回空数据。

## 2. 路由表

App 的 `route(path, params)` 把「业务路径 → 真实 uri + 加密方式 + 参数」写死在一处，
网页版 `buildRoute()` 照抄了同样的映射。新增接口时两边都要加：

| 业务路径 | uri | 加密 |
| --- | --- | --- |
| `/cloudsearch` | `/api/cloudsearch/pc` | eapi |
| `/song/url/v1` | `/api/song/enhance/player/url/v1` | eapi |
| `/lyric` | `/api/song/lyric` | eapi |
| `/playlist/detail` | `/api/v6/playlist/detail` | eapi |
| `/login/qr/key` | `/api/login/qrcode/unikey` | weapi |
| `/login/cellphone` | `/api/login/cellphone` | weapi / eapi |

## 3. 换源打分

`PlatformManager.matchScore()` 与 `server.js` 中 `/api/match` 的 `strictScore()` 必须一致：

```
歌名归一化（去标点、括号内容、空白，转小写）
完全相同            +100
包含                +50，两者都不满足直接丢弃
时长差 >= 5 秒      丢弃（双方时长都已知时）
标题含歌手名        +30
标题长度惩罚        -min(len/20, 15)
按分数降序，取前 8
```

网页版在此之上加了两级兜底（宽松匹配、同平台其他投稿），但**严格匹配必须与 App 完全一致**，
否则同一次播放请求在两端会得到不同的候选顺序。

## 其他差异

| 项 | Android | Web |
| --- | --- | --- |
| 登录 | 系统 WebView 打开官方登录页 | 扫码 / Cookie / 手机号（受机房 IP 风控影响） |
| 播放 | Media3 + MediaSessionService | `<audio>` + MediaSession API |
| 离线 | 下载到本机文件 | `/api/download` 直接保存 |
| 缓存 | 可配置上限 | 依赖浏览器缓存 |
