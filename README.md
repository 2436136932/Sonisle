<div align="center">

<img src="design/sonisle-icon-round.png" width="120" height="120" alt="Sonisle" />

# Sonisle

**一个基于 Material 3 设计的网易云音乐客户端（Android + Windows）**

[![Latest release](https://img.shields.io/github/v/release/2436136932/Sonisle?include_prereleases&label=release)](https://github.com/2436136932/Sonisle/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/2436136932/Sonisle/total)](https://github.com/2436136932/Sonisle/releases)
[![License](https://img.shields.io/badge/license-GPLv3-blue.svg)](./LICENSE)
[![Min SDK](https://img.shields.io/badge/Android-8.0%2B%20(API%2026)-3ddc84.svg)](https://developer.android.com)

[下载 APK / EXE](https://github.com/2436136932/Sonisle/releases/latest) · [更新日志](https://github.com/2436136932/Sonisle/releases) · [问题反馈](https://github.com/2436136932/Sonisle/issues)

</div>

---

## 简介

Sonisle 是一个完全用 Kotlin + Jetpack Compose 编写的网易云音乐第三方客户端。界面遵循 Material 3 设计语言，支持动态取色，播放、歌词、搜索、账号等能力由 App 直连网易云接口完成，**无需另外部署 Node.js API 服务**。

> Sonisle 是非官方客户端。

## 仓库目录

从 3.9.0 起，每个版本同时发布 **Android APK** 与 **Windows 便携版 EXE**，版本号一致。仓库按端拆成三个互相独立的大目录：

- **`Android/`**：Kotlin + Jetpack Compose + Media3 的 Android 工程
- **`PC/`**：Electron 外壳 + 自带的网页层（`PC/web/`），构建 Windows 便携版
- **`web/`**：云服务器网页端源码，可独立部署到 `/opt/sonisle-web`，与 PC / Android 构建互不影响

> 云服务器官方登录（网易云官方手机登录页 / QQ 互联授权页）只位于 `web/lib/browser-login.js` 及云端的 `web/` 页面代码中，不会进入 PC 或 Android 构建。

#### Windows 便携版怎么用

下载后放在任意可写目录，双击即可。第一次运行会把应用本体解压到 exe 同级的 `Sonisle-app\`，
期间会显示一个进度窗，约十几秒；之后每次启动约 1 秒。

```
Sonisle-<版本>.exe      双击这个
Sonisle-app\           首次运行后自动生成（应用本体，约 274 MB）
data\                  账号、设置、日志
```

- **卸载**：删掉整个文件夹即可，不写注册表、不装服务
- **升级**：把新 exe 放进同一目录，首次运行会按版本号自动替换 `Sonisle-app\`
- 单独把 exe 移到别处，会在新位置重新解压一次
- 两端共用同一套换源与搜索逻辑，都能跨平台换源播放

### 关于网页层

PC 端内置网页层位于 `PC/web/`，云服务器网页端位于 `web/`。两套网页代码现在互相独立：

- 修改 `PC/web/` 只影响 PC 端下次构建
- 修改 `web/` 只影响云服务器网页端

网页层原先独立在 [Sonisle-web](https://github.com/2436136932/Sonisle-web)，历史来源见 [`PC/web/UPSTREAM.md`](PC/web/UPSTREAM.md)。原仓库建议保留为只读存档。

## 功能特性

- 🎵 **完整播放能力** — 支持标准、高、极高、无损和 Hi-Res 等多档音质
- 🔐 **多平台账号** — 网易云、QQ 音乐、哔哩哔哩，各自独立登录，退出一个不影响其他平台
- 🔍 **多平台搜索** — 一次输入并发查询全部平台，结果按平台分组并标注来源
- 🎚️ **音源透明** — 播放前显示实际来源平台、实际音质与码率；只有试听片段时会明确提示，不把用户选的档位当成实际音质
- 💾 **离线下载** — 完整音频可下载到本机，离线页可脱离网络播放；试听片段不会被存成"已下载"
- 📝 **同步歌词** — 播放时逐行显示同步歌词
- 🎨 **Material 3 设计** — 动态取色（Android 12+）与多套主题种子色
- 📻 **个性化推荐** — 每日推荐、推荐歌单、排行榜
- 🎧 **后台播放** — 基于 Media3 的 MediaSession 服务，支持系统媒体控件
- 💾 **音频缓存** — 可自定义缓存上限，支持一键清理
- 🔔 **应用内更新** — 启动时自动检查新版本，也可在设置中手动检查更新

### 各平台当前能力

登录入口在「设置 → 平台账号」，登录方式是**在这台手机上直接打开该平台官方登录页**，用手机号／短信或平台自带扫码完成，不需要第二台设备。

| 平台 | 搜索 | 播放 | 歌词 | 热门 | 收藏读取 | 收藏写入 |
| --- | --- | --- | --- | --- | --- | --- |
| 网易云音乐 | 支持 | 支持 | 支持 | 飙升榜 | 支持 | 支持 |
| QQ 音乐 | 支持 | 支持 | 支持 | 飙升榜 | 支持 | 暂不支持 |
| 哔哩哔哩 | 支持（视频音轨） | 支持 | 无 | 音乐区排行 | 支持（默认收藏夹） | 需登录态完整 |

**如实说明**：QQ 音乐的收藏写入需要平台侧签名，当前版本不做假成功，会直接提示暂不支持。各平台的会员歌曲、版权受限歌曲仍由平台决定能否播放，客户端不会绕过。接口随平台调整可能失效，以实际返回结果为准。

> 咪咕音乐已移除：其榜单接口返回错误码，登录链路也不稳定，保留会造成"能登录但用不了"的误导。

## 截图

<table>
  <tr>
    <td align="center"><img src="screenshot/01.jpg" width="240" /><br/><sub>主页 · 每日推荐</sub></td>
    <td align="center"><img src="screenshot/02.jpg" width="240" /><br/><sub>发现</sub></td>
    <td align="center"><img src="screenshot/04.jpg" width="240" /><br/><sub>播放页</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="screenshot/05.jpg" width="240" /><br/><sub>搜索</sub></td>
    <td align="center"><img src="screenshot/03.jpg" width="240" /><br/><sub>媒体库</sub></td>
    <td align="center"><img src="screenshot/06.jpg" width="240" /><br/><sub>歌单</sub></td>
  </tr>
</table>

## 下载与安装

1. 打开 [Releases](https://github.com/2436136932/Sonisle/releases/latest) 页面；
2. 下载最新版本的 `Sonisle-<版本号>.apk`；
3. 在手机上允许「安装未知来源应用」后安装即可。

**系统要求**：Android 8.0（API 26）及以上。

> Sonisle 的包名是 `com.sonisle.music`，可与旧版 Mooic / JetMelo 并存，但不会自动迁移其应用数据。

## 应用内更新

Sonisle 会读取本仓库的 GitHub Releases 来判断是否有新版本：

- **启动检查** — 启动时在后台检查，发现新版本时弹窗提示；关闭弹窗后不再自动提醒同一版本；
- **手动检查** — 进入「设置 → 检查更新」可随时检查，并显示当前版本与检查结果；
- **开关控制** — 「设置 → 启动时检查更新」可关闭启动时的自动检查。

发现更新后，点击「前往下载」可打开对应 Release 页面。应用不会自动下载安装，安装由 Android 确认。

### 如何发布后续版本

1. 修改仓库根目录的 [version.json](version.json)：提高 `versionCode`，并更新 `versionName`（例如从 `3.0.1` 更新到 `3.0.2`）；Android 与 PC 都从这一个文件读取版本号。
2. 使用**与已发布版本相同的签名密钥和包名**构建 Release APK。请离线备份密钥库和密码，不要上传到公开仓库。
3. 在 GitHub 创建正式 Release（非草稿、非预发布），标签与 `versionName` 一致并加上 `v` 前缀，例如 `v3.0.2`。上传 `Sonisle-3.0.2.apk`，填写更新说明并设为最新版本。旧版应用下次检查时即可发现它。

## 从源码构建

### 环境要求

| 项目 | 版本 |
| --- | --- |
| JDK | 21 |
| Android SDK | API 35（compileSdk / targetSdk） |
| Gradle | 8.11.1（随 Wrapper 提供） |
| Kotlin | 2.1.10 |

### 构建步骤

```bash
git clone https://github.com/2436136932/Sonisle.git
cd Sonisle
```

在 `Android/` 目录创建 `local.properties`，写入 SDK 路径与签名信息：

```properties
sdk.dir=/path/to/Android/Sdk

RELEASE_STORE_FILE=/path/to/sonisle-release.p12
RELEASE_STORE_PASSWORD=你的密码
RELEASE_KEY_ALIAS=sonisle
RELEASE_KEY_PASSWORD=你的密码
```

> 若只想构建未签名的包，可以省略 `RELEASE_*` 四项，此时 `assembleRelease` 会产出未签名 APK。

然后进入 `Android/` 执行：

```bash
cd Android

# 调试包
./gradlew :app:assembleDebug

# 发布包（需先配置签名）
./gradlew :app:assembleRelease
```

### 产物目录约定

安装包统一放在仓库根的 `dist/`，**只保留当前版本的安装包**：

```
dist/
  Sonisle-<版本>.apk  (+ .sha256)
  Sonisle-<版本>.exe  (+ .sha256)
```

每发一版都会多一个带版本号的文件，堆久了就分不清哪个是最新的，所以构建后会自动清理。
PC 端在 `PC/` 目录执行 `pnpm run dist`（会调用仓库根的清理脚本）；单独执行用 `pnpm run clean`，
或直接跑：

```bash
node tools/clean-artifacts.mjs
```

它会做三件事：删掉旧版本安装包、删除 `PC/dist` 里的构建中间件（`win-unpacked` 等，
随时可重建）、把最新产物复制到 `dist/` 并生成 SHA-256 校验文件。

APK 产物位于 `Android/app/build/outputs/apk/`；PC 打包输出位于 `PC/dist/`，最终统一复制到仓库根 `dist/`。

### 项目结构

```
Android/                # Android 工程（Gradle 根目录）
 ├─ app/                # UI、播放器、离线、更新
 ├─ ncmapi/             # 三平台接口层
 ├─ gradle/             # Wrapper 与版本目录
 └─ gradlew / gradlew.bat
PC/                     # Windows 便携版
 ├─ electron/           # 主进程、preload、官方登录窗口、更新替换
 ├─ web/                # PC 内置的网页层（独立于云端 web/）
 ├─ scripts/            # 打包、版本同步、便携 exe 生成
 ├─ build/              # 图标、启动器源码
 └─ test/
web/                    # 云服务器网页端（独立部署）
 ├─ server.js
 ├─ lib/                # 接口层与 browser-login.js（云端官方登录）
 ├─ public/             # 页面与静态资源
 ├─ deploy/             # systemd / nginx 示例
 └─ test/
shared/                 # 两端共用的匹配测试向量
design/                 # 图标源文件与导出资源
tools/                  # 发布与对照脚本
version.json            # Android / PC 共用版本号
```

### 扩展新平台

平台层用统一接口隔离差异，新增平台不需要改调用方：

1. 在 `ncmapi/platform/PlatformId` 增加枚举；
2. 实现 `MusicPlatform` 接口，`capabilities` 里如实声明支持范围；
3. 在 `PlatformManager` 注册。

界面的搜索、播放、收藏、离线都通过 `PlatformManager` 调用，会自动带上新平台。

## 应用图标

安装 Pillow 12.1 或更高版本后，可用 [图标生成脚本](tools/make_icons.py) 从 [原始图案](design/sonisle-icon.png) 生成启动图标，输出包括自适应图标前景、传统方形/圆形图标以及各密度 WebP：

```bash
python tools/make_icons.py
```

## 致谢

本项目在以下开源项目的基础上完成，在此表示感谢：

- [Mooic](https://github.com/kid-depress/Mooic) — Sonisle 的上游项目
- [JetMelo](https://github.com/rcmiku/JetMelo) — 界面与功能的主要参考
- [InnerTune](https://github.com/z-huang/InnerTune)
- [api-enhanced](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced) — 接口参考
- [Protobuf](https://github.com/protocolbuffers/protobuf)
- [Reorderable](https://github.com/Calvin-LL/Reorderable)
- [Ktor](https://github.com/ktorio/ktor)
- [Coil](https://github.com/coil-kt/coil)
- [KSP](https://github.com/google/ksp)

## 免责声明

本软件与网易云音乐、杭州网易云音乐科技有限公司及其任何关联公司不存在隶属、资助、授权或认可关系。

本软件为学习与交流而开发。请遵守适用法律及服务条款，尊重音乐版权。软件按现状提供。

## 许可证

[GNU General Public License v3](./LICENSE)
