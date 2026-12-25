# Sonisle Web

**Sonisle 的网页版**：把 Android 客户端 [Sonisle](https://github.com/2436136932/Sonisle) 的接口层搬到浏览器里，
一个页面同时用网易云音乐、QQ 音乐、哔哩哔哩三个平台的曲库，支持扫码 / Cookie 登录、跨平台换源、同步歌词与音质透明。

不需要安装 App，不需要官方客户端，一条 `node server.js` 起一个自己的音乐站点。

![发现页](docs/screenshots/01-discover.jpg)

## 功能

- **三平台聚合**：网易云、QQ 音乐、哔哩哔哩各自独立的账号体系，登录一个不影响另一个
- **一次搜索三个平台**：默认「全部平台」，结果按平台分组并标注来源
- **三平台换源**：首选平台只给试听 / 版权受限 / 取不到地址时，到三个平台一起找同版本，
  服务端先探测每个候选能否完整播放，自动挑「最相似且可播放」的那个；播放器上的「换源」可手动挑任意候选
- **音质透明**：显示实际来源平台、实际音质与码率（如「极高 · 320kbps」），试听片段单独标注
- **歌词**：网易云 LRC、QQ LRC、B 站视频字幕（转 LRC），逐行高亮、点击跳转
- **收藏**：网易云红心可读写、QQ「我喜欢」、B 站收藏夹（分页）
- **播放**：队列、随机、单曲/列表循环、拖动进度、音量、五档音质、系统媒体键（MediaSession）
- **下载**：一键把完整音频存到本地
- **移动端适配**：桌面与手机共用一套设计令牌；窄屏切换为底部导航 + 迷你播放条，点封面展开全屏播放页

<p>
  <img src="docs/screenshots/02-search.jpg" width="45%" />
  <img src="docs/screenshots/03-nowplaying.jpg" width="45%" />
</p>

<p>
  <img src="docs/screenshots/04-mobile.jpg" width="24%" />
</p>

## 与 Android 端的关系

本项目不是把 App 打包成网页，而是**用 JavaScript 重写了接口层**，与 App 同源的部分只有三处约定：

| 约定 | Android | Web |
| --- | --- | --- |
| 网易云加密 | `ncmapi/api/NeteaseCrypto.kt` | `lib/ncm.js` |
| 接口路由表 | `ncmapi/api/ApiClient.kt` | `lib/ncm.js` |
| 换源打分 | `platform/PlatformManager.kt` | `server.js` 的 `/api/match` |

改这三处时需要两边对照，见 [docs/api-parity.md](docs/api-parity.md)。

## 快速开始

需要 Node.js 18+。

```bash
git clone https://github.com/2436136932/Sonisle-web.git
cd Sonisle-web
npm install            # 只有一个依赖：qrcode（渲染登录二维码）
node server.js         # 默认监听 0.0.0.0:8091
```

打开 `http://localhost:8091` 即可。

## 配置

全部通过环境变量，都有默认值：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | `8091` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `DATA_DIR` | `./data` | 会话与设备 ID 存放目录 |
| `NCM_PROXY` | 空 | 网易云请求的出站代理，如 `http://user:pass@host:7890`；也可写到 `data/proxy.txt` |

`data/` 目录下是登录态（`cookie.json`、`sessions.json`、`device.json`），**已在 .gitignore 中排除，不要提交**。

## 部署

```bash
sudo ./deploy/install.sh          # 复制到 /opt/sonisle-web 并安装 systemd 服务
sudo systemctl status sonisle-web
```

脚本内容见 `deploy/install.sh`，服务单元见 `deploy/sonisle-web.service`。
反向代理示例见 `deploy/nginx.conf.example`（记得放行 WebSocket 之外的长连接与 `Range` 请求头）。

## 接口

| 接口 | 说明 |
| --- | --- |
| `GET /api/health` | 健康检查，返回登录状态与出口 IP |
| `GET /api/platforms` | 三平台登录状态 |
| `GET /api/search?platform=all\|netease\|qq\|bilibili&keywords=` | 搜索，`all` 并发查询并按平台分组 |
| `GET /api/song/url?platform=&id=&level=&mediaMid=` | 解析播放地址（含音质、码率、试听信息） |
| `GET /api/stream?platform=&id=&level=` | 音频代理，支持 Range |
| `GET /api/lyric?platform=&id=` | 歌词 |
| `GET /api/match?name=&artists=&duration=&exclude=&only=&relaxed=&probe=1` | 换源候选（`probe=1` 时附带可播探测） |
| `GET /api/download?platform=&id=` | 下载音频 |
| `GET /api/playlist` `album` `artist` `toplists` `personalized` `daily` | 网易云资源 |
| `GET /api/hot?platform=qq\|bilibili` | QQ 热歌榜 / B 站音乐区排行 |
| `GET /api/favorites?platform=` | 三平台收藏 |
| `GET /api/login/qr` `/api/login/qr/check` | 网易云扫码登录 |
| `GET /api/login/bili/qr` `/api/login/bili/check` | 哔哩哔哩扫码登录 |
| `POST /api/login/cookie` `/api/login/qq` `/api/login/bili/cookie` | Cookie 导入 |
| `POST /api/login/sms/send` `/api/login/sms` `/api/login/password` | 网易云手机号登录 |
| `POST /api/logout?platform=` | 退出指定平台 |

## 平台差异与已知限制

如实说明，不把做不到的事包装成「支持」：

- **网易云**：扫码、Cookie、手机号（验证码/密码）都实现了。但手机号与扫码登录**在机房 IP 上会被风控**
  （返回 `8810 您当前的网络环境存在安全风险`，App 侧提示「设备环境异常」）。可靠的两种做法：
  ① 在你自己设备登录 music.163.com 后把 `MUSIC_U` 粘到 Cookie 页签（只需这一个值，`__csrf` 会自动补）；
  ② 给服务端配一个住宅/家庭网络出口代理（`NCM_PROXY`）。
- **QQ 音乐**：未登录时官方桌面搜索接口返回空列表，已降级为联想接口 + 单曲详情补全，能搜但结果条数少；
  会员歌曲需要 y.qq.com 的登录 Cookie（`uin` + `qm_keyst`）才能取到 vkey。收藏写入需要平台签名，不提供。
- **哔哩哔哩**：按「视频音轨」处理，优先 dash 纯音频、回退 durl；歌词来自视频字幕，需登录；
  收藏夹只读，单页上限 40 条（已做分页）。接口需要 `buvid3` 指纹，服务端自动获取。
- 各平台的会员歌曲、版权受限歌曲能否播放由平台决定，本项目不做绕过。

## 换源

打分规则与 Android 端 `PlatformManager.matchScore` 一致，但网页版把「能不能播」也算进排序：

1. 首选平台拿到**完整音频**才算成功；试听、不可用、请求失败都进入换源。
2. 候选来自**三个平台**（含当前平台的其它版本）：歌名归一化后完全相同 +100、包含 +50，否则丢弃；
   双方时长都已知时相差 ≥5 秒丢弃；标题含歌手名 +30；标题越长（多为合集/教程）按长度扣分，最多 -15；
   按分数降序取前 8。
3. 服务端对每个候选**实际解析一次播放地址**（`/api/match?probe=1`），标注 可播放 / 需会员 / 需登录 / 仅试听 / 已失效。
4. **自动换源**：可播放的排在最前（同档内再按相似度），直接播第一个可播放的，提示「已改用 X 的音源」。
5. **手动换源**：播放器上的「换源」按钮列出三平台全部候选、时长与可播放状态，点哪个播哪个。
6. 三家都拿不到完整音频时弹窗说明原因，不把试听片段当正常播放。
7. 严格匹配为空时启用宽松兜底（双向包含、时长 ±90 秒）。

> 与安卓端的差异：App 只查「本平台之外」，换个平台后「换版本」也只列同平台的其他投稿；
> 网页版按需求改成三平台统一候选 + 服务端探测可播性，选源更直观，但打分本身仍与 App 一致。

## 目录结构

```
server.js               HTTP 服务、API 路由、音频/图片代理
lib/ncm.js              网易云 weapi/eapi 加密与路由
lib/http.js             通用 HTTP 客户端（支持出站代理）
lib/session.js          QQ / B 站 Cookie 会话
lib/platforms/qq.js     QQ 音乐
lib/platforms/bilibili.js  哔哩哔哩（wbi 签名、playurl、扫码登录）
public/                 单页前端（无构建步骤）
deploy/                 systemd 单元、安装脚本、nginx 示例
docs/                   截图与接口对齐说明
```

## 许可

[GNU General Public License v3](LICENSE)。

本项目基于 [Sonisle](https://github.com/2436136932/Sonisle)（其上游为 [Mooic](https://github.com/kid-depress/Mooic)、
[JetMelo](https://github.com/rcmiku/JetMelo)）的接口实现思路重写，遵循同样的 GPLv3 协议。

## 免责声明

本项目仅供学习与技术交流，与网易云音乐、腾讯音乐、哔哩哔哩及其关联公司无任何隶属或授权关系。
请遵守各平台服务条款与当地法律，尊重音乐版权。软件按现状提供，接口随平台调整可能失效。
