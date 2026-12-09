<div align="center">

<img src="design/sonisle-icon-round.png" width="120" height="120" alt="Sonisle" />

# Sonisle

**一个基于 Material 3 设计的 Android 网易云音乐客户端**

[![Latest release](https://img.shields.io/github/v/release/2436136932/Sonisle?include_prereleases&label=release)](https://github.com/2436136932/Sonisle/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/2436136932/Sonisle/total)](https://github.com/2436136932/Sonisle/releases)
[![License](https://img.shields.io/badge/license-GPLv3-blue.svg)](./LICENSE)
[![Min SDK](https://img.shields.io/badge/Android-8.0%2B%20(API%2026)-3ddc84.svg)](https://developer.android.com)

[下载 APK](https://github.com/2436136932/Sonisle/releases/latest) · [更新日志](https://github.com/2436136932/Sonisle/releases) · [问题反馈](https://github.com/2436136932/Sonisle/issues)

</div>

---

## 简介

Sonisle 是一个完全用 Kotlin + Jetpack Compose 编写的网易云音乐第三方客户端。界面遵循 Material 3 设计语言，支持动态取色，播放、歌词、搜索、账号等能力由 App 直连网易云接口完成，**无需另外部署 Node.js API 服务**。

> Sonisle 是非官方客户端。

## 功能特性

- 🎵 **完整播放能力** — 支持标准、高、极高、无损和 Hi-Res 等多档音质
- 🔐 **账号登录** — 内置登录页，登录后可同步「我喜欢的音乐」、收藏歌单与播放记录
- 🔍 **搜索** — 歌曲、专辑、歌单、歌手一站式搜索，支持搜索历史
- 📝 **同步歌词** — 播放时逐行显示同步歌词
- 🎨 **Material 3 设计** — 动态取色（Android 12+）与多套主题种子色
- 📻 **个性化推荐** — 每日推荐、推荐歌单、排行榜、新碟上架
- ☁️ **云盘音乐** — 播放网易云音乐云盘中的歌曲
- 🎧 **后台播放** — 基于 Media3 的 MediaSession 服务，支持系统媒体控件
- 💾 **音频缓存** — 可自定义缓存上限，支持一键清理
- 🔔 **应用内更新** — 启动时自动检查新版本，也可在设置中手动检查更新

## 截图

<table>
  <tr>
    <td align="center"><img src="screenshot/01.jpg" width="240" /><br/><sub>主页 · 每日推荐</sub></td>
    <td align="center"><img src="screenshot/02.jpg" width="240" /><br/><sub>发现</sub></td>
    <td align="center"><img src="screenshot/03.jpg" width="240" /><br/><sub>播放页</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="screenshot/04.jpg" width="240" /><br/><sub>歌词</sub></td>
    <td align="center"><img src="screenshot/05.jpg" width="240" /><br/><sub>媒体库</sub></td>
    <td align="center"><img src="screenshot/06.jpg" width="240" /><br/><sub>设置</sub></td>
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

1. 修改 [应用构建配置](app/build.gradle.kts)：提高 `versionCode`，并更新 `versionName`（例如从 `3.0.1` 更新到 `3.0.2`）。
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

在项目根目录创建 `local.properties`，写入 SDK 路径与签名信息：

```properties
sdk.dir=/path/to/Android/Sdk

RELEASE_STORE_FILE=/path/to/sonisle-release.p12
RELEASE_STORE_PASSWORD=你的密码
RELEASE_KEY_ALIAS=sonisle
RELEASE_KEY_PASSWORD=你的密码
```

> 若只想构建未签名的包，可以省略 `RELEASE_*` 四项，此时 `assembleRelease` 会产出未签名 APK。

然后执行：

```bash
# 调试包
./gradlew :app:assembleDebug

# 发布包（需先配置签名）
./gradlew :app:assembleRelease
```

产物位于 `app/build/outputs/apk/`。

### 项目结构

```
app/                    # UI 层：Compose 界面、播放器、ViewModel
 └─ src/main/java/com/rcmiku/music
     ├─ ui/            # 屏幕、组件、主题、图标
     ├─ playback/      # Media3 播放服务与播放状态
     ├─ update/        # 应用内更新检查
     └─ utils/         # DataStore、缓存等工具
ncmapi/                 # 网易云接口层（WEAPI / EAPI 加密、Ktor 客户端）
design/                 # 图标源文件与导出资源
tools/make_icons.py     # 由 design/sonisle-icon.png 生成各密度启动图标
```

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
