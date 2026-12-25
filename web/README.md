# Sonisle Web（云服务器网页端）

这是 Sonisle 的独立网页端源码，面向云服务器部署。它与仓库根目录下的 `Android/`、`PC/` 互相独立：

- `Android/`：Android 应用（Kotlin / Compose）
- `PC/`：Windows 便携版（Electron，内置自己的 `PC/web/` 网页层）
- `web/`：云服务器网页端（本目录）

本目录中的登录、界面和接口调整不会随 PC 端或 Android 端构建发布，反之亦然。

## 功能

- 三平台曲库：网易云音乐、QQ 音乐、哔哩哔哩
- 多平台搜索、播放、换源、歌词、收藏、歌单、听歌记录
- 手机端适配：全屏播放页、点封面进入全屏歌词、我的音乐平台标签
- 云端官方登录窗口：
  - 网易云：打开 `https://music.163.com/m/login` 官方手机 H5 登录页（扫码 / 手机号验证码 / 密码）
  - QQ 音乐：打开 QQ 互联 OAuth 官方授权页，授权成功后按 `QQConnectLogin.LoginServer/QQLogin` 换取音乐票据
  - 旧的接口扫码 / Cookie 导入仍保留在折叠的「旧版登录方式」中

## 快速开始

需要 Node.js 18+（推荐 22）和 Chromium/Chrome（只有官方登录窗口需要）。

```bash
cd web
npm install --omit=dev
SONISLE_MODE=web APP_VERSION=3.10.4 node server.js
```

默认监听 `0.0.0.0:8091`。

## 云服务器官方登录

官方登录窗口由 `lib/browser-login.js` 实现：

1. 用独立的无头 Chrome 打开官方登录页（独立临时 profile，每次登录清空）
2. 通过 CDP 截取 JPEG 画面，经 SSE 推送到浏览器
3. 前端把点击、拖动（触摸）、滚轮和键盘/输入栏文字转发给无头 Chrome
4. 登录成功后读取 Cookie；网易云校验 `MUSIC_U`，QQ 换取 `uin` / `qm_keyst` 后写入原有账号存储

相关接口：

```text
POST /api/login/browser/start
GET  /api/login/browser/events   (SSE)
POST /api/login/browser/input
POST /api/login/browser/cancel
```

服务器依赖：

```bash
# 以 /opt/google/chrome/google-chrome 为准；也可用 CHROME_BIN 指定
# 需要中文字体，否则登录页会显示方块
```

环境变量：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | `8091` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `DATA_DIR` | `./data` | 登录态、播放现场、设置存放目录 |
| `APP_VERSION` | `1.2.0` | 健康检查与更新检查显示的版本 |
| `SONISLE_MODE` | `web`（独立部署） | 独立网页模式隐藏桌面更新包下载入口 |
| `CHROME_BIN` | `/opt/google/chrome/google-chrome` | 无头 Chrome 路径 |

`data/` 目录保存 `cookie.json`、`sessions.json`、`device.json`、`settings.json`、`playback.json`，已经在 `.gitignore` 中排除，不要提交。

## 部署

```bash
sudo ./deploy/install.sh
sudo systemctl status sonisle-web
```

systemd 服务模板见 `deploy/sonisle-web.service`（已设置 `SONISLE_MODE=web`），反向代理示例见 `deploy/nginx.conf.example`。

## 安全提醒

云服务器当前的登录获取方式与 PC 端一致：登录页在服务器端 Chrome 中打开，Cookie 只写回服务器。请务必给公网页面增加访问控制（HTTPS + 密码/白名单），避免他人直接使用你的账号；`data/` 下的登录文件不要外泄。
