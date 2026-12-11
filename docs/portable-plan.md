# 便携版 EXE 规划

> 目标：Windows 便携版单文件 exe，功能与 Android 端一致，支持应用内更新提醒，版本号与手机端保持同步。

---

## 一、结论先行

**推荐路线：把 `Sonisle-web` 用 Electron 打包成便携 exe。**

理由不是"省事"，而是**避免同一套逻辑写第三遍**：

| 实现 | 语言 | 接口层状态 |
| --- | --- | --- |
| Android `ncmapi` | Kotlin | 第一遍 |
| `Sonisle-web` | JavaScript | 第二遍（已按浏览器重写） |
| Compose Desktop | Kotlin | 若选这条路 = 第三遍 |

`Sonisle-web` 的 README 明确写了它与 App 的同源约定只有三处（网易云加密、路由表、换源打分），说明**接口逻辑已经在 JS 侧独立成熟**。再写一遍 Kotlin 桌面版是重复劳动。

---

## 二、现状盘点（已核实）

### Android 端

- `app` 模块：150 个 Kotlin 文件（Compose UI、Media3 播放、DataStore、WebView 登录）
- `ncmapi` 模块：32 个文件，但**是 Android library**（依赖 `androidx.core`、`ktor-okhttp`），不能直接给 JVM 用
- 更新检查：`UpdateApi` 拉 `releases/latest`，**按 `.apk` 后缀筛选资产**

### Web 端（`2436136932/Sonisle-web`）

- JavaScript / Node.js，488 KB，只有一个运行依赖 `qrcode`
- 启动方式：`node server.js` → `http://localhost:8091`
- 已实现：三平台登录（扫码 / Cookie / 短信）、聚合搜索、跨平台换源、同平台换版本、音质透明、歌词（含 B 站字幕转 LRC）、收藏（含 B 站收藏夹分页）、播放队列 / 循环 / 进度、下载、MediaSession、移动端适配

**结论：Web 端已经覆盖手机端绝大部分功能，缺口集中在"桌面应用"这一层，而不是业务功能。**

---

## 三、功能对照与缺口

| 功能 | Android | Web | EXE 需补 |
| --- | --- | --- | --- |
| 三平台登录（扫码/Cookie/短信） | ✅ | ✅ | — |
| 聚合搜索 / 分组 | ✅ | ✅ | — |
| 播放、队列、随机、循环 | ✅ | ✅ | — |
| 跨平台换源 + 换版本 | ✅ | ✅ | — |
| 音质透明（实际码率/试听） | ✅ | ✅ | — |
| 歌词（含 B 站字幕） | ✅ | ✅ | — |
| **歌词偏移微调** | ✅ 3.8.2 | ❌ | **需补** |
| 收藏读取 + 分页 | ✅ | ✅ | — |
| 收藏写入 | 网易云 ✅ / QQ ❌ | 网易云 ✅ | 需保持同样的"如实说明" |
| **离线库（下载后可脱离网络播放）** | ✅ | 仅浏览器下载 | **需补** |
| **音频缓存管理（上限+一键清理）** | ✅ 3.8.3 | ❌ | **需补** |
| **应用内更新提醒** | ✅ | ❌ | **需补** |
| **系统媒体控件（SMTC）** | ✅ MediaSession | 浏览器 MediaSession | **需补** |
| **诊断日志（崩溃后可导出）** | ✅ | ❌ | **需补** |
| 主题种子色 | ✅ 动态取色 | 设计令牌 | 部分，不追求等价 |

### 缺口核实依据（代码级，非推测）

对 `Sonisle-web` 的 `public/app.js` 与 `server.js` 做了关键词核查：

| 关键词 | 命中 | 实际用途 | 结论 |
| --- | --- | --- | --- |
| `lyricOffset` / `偏移` | 0 | — | **无歌词偏移** |
| `offset` | 13 | SVG 渐变、`offsetTop`、搜索分页 | 与歌词无关 |
| `update` | 8 | `updateMediaSession`、`timeupdate` | **无应用更新检查** |
| `offline` / `离线` | 0 | — | **无离线库** |
| `cache` | 49 | `Cache-Control`、服务端响应缓存（`Map`，上限 400） | **无面向用户的缓存管理** |
| `download` | 8 | `/api/download` | 已有下载 |
| `MediaSession` | 8 | `updateMediaSession()` | 已有媒体会话 |


---

## 四、技术选型对比

| 方案 | 复用度 | 体积 | 工期 | 主要风险 |
| --- | --- | --- | --- | --- |
| **A. Electron 打包 Web** | **最高（直接复用 server.js + 前端）** | ~100–130 MB | 最短 | 体积大；需处理内置 Node 与数据目录 |
| B. WebView2 外壳 + 打包 Node | 高 | ~15 MB + 运行时 | 中 | WebView2 依赖；进程管理与打包更繁琐 |
| C. Compose Desktop + 改写 ncmapi | 低（接口与 UI 都要重写） | ~60 MB | 最长 | `ncmapi` 是 Android 库；播放引擎、WebView 登录全部重做 |

**选 A。** B 留作后续瘦身选项（A 跑通后，外壳可替换，前端与接口层不动）。

---

## 五、架构设计

### 进程模型

```
Sonisle.exe (Electron main)
  ├─ 启动内置 Node 服务（127.0.0.1，随机空闲端口）
  ├─ 轮询 GET /api/health 就绪后创建窗口
  ├─ 渲染进程加载 http://127.0.0.1:<port>
  └─ 退出时结束服务进程
```

- 复用 `ELECTRON_RUN_AS_NODE` 以 `process.execPath` 起 `server.js`，**不额外打包 Node**
- 端口随机分配而非固定 8091，避免与本机已运行的 web 服务冲突
- 单实例锁：便携版被双击两次时聚焦已有窗口

### 便携语义（关键）

便携版**不能**把数据写到 `%APPDATA%`，否则"便携"名不副实：

- `DATA_DIR` = `<exe 所在目录>\data`
- 会话、设备 ID、日志全部落在该目录
- exe 所在目录不可写时（如放在 `C:\Program Files`），回退到 `%LOCALAPPDATA%\Sonisle` 并在界面提示

### 媒体与下载

- 播放走 `/api/stream`（支持 Range），Chromium 原生解码，无需额外引擎
- 下载走 `/api/download`，保存到 `<exe 目录>\downloads`，并登记到离线库索引

---

## 六、版本与更新（重点）

### 单一版本源

每次发版在 **Sonisle 仓库**建一个 Release，同一版本号同时挂三类资产：

```
Sonisle-3.9.0.apk
Sonisle-3.9.0.apk.sha256
Sonisle-3.9.0.exe          ← 新增
Sonisle-3.9.0.exe.sha256   ← 新增
```

- **版本号完全一致**：`versionName`、`tag`、exe 的 `version` 三者由同一个变量生成
- Android 更新器已按 `.apk` 过滤，**新增 `.exe` 不会影响手机端**

### EXE 更新流程

1. 启动时（或设置里手动）请求 `releases/latest`
2. 过滤 `state=uploaded && name.endsWith(".exe")`
3. 用语义化版本比较，比当前新则提示：版本号、更新说明、体积
4. 用户确认 → 下载到临时目录 → 校验 SHA-256
5. **替换运行中的 exe**：Windows 不允许覆盖正在运行的 exe
   - 方案：下载为 `Sonisle-<ver>.new.exe`，退出时启动一个极小的替换脚本（等待进程结束 → 覆盖 → 拉起新版本）
   - 或：提示用户"已下载完成，退出后自动升级"，下次启动前完成替换
6. 校验失败/中断：保留原 exe，报告原因，不静默失败

### 版本同步机制

- 在仓库根维护 `version.json`（`versionName` / `versionCode`）
- Android `build.gradle.kts` 与 exe 打包配置都从它取值，避免两处手改不一致
- 发布脚本先读 `version.json`，再打 tag、上传资产

---

## 七、分阶段实施

| 阶段 | 内容 | 产出 | 预估 |
| --- | --- | --- | --- |
| P0 | 版本源头统一：`version.json` + 发布脚本改造 | 版本不再手改两处 | 0.5 天 |
| P1 | Electron 骨架：内置服务、随机端口、健康检查、单实例、便携数据目录 | 能启动、能播放的最小可用包 | 2–3 天 |
| P2 | 缺口补齐：歌词偏移、离线库、缓存管理、SMTC、诊断日志 | 功能对齐手机端 | 4–6 天 |
| P3 | 应用内更新：检查、提示、下载、校验、替换 | 更新链路闭环 | 2 天 |
| P4 | 打包与发布：portable 单文件、图标、首启、SHA-256、CI | 可发布的 exe | 2 天 |
| P5 | 验收：按对照表逐项测试 | 测试记录 | 2 天 |

**合计约 12–15 个工作日**（含自测；不含 QQ/网易云风控导致的联调反复）。

---

## 八、风险与对策

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| 体积 ~100 MB+ | 用户下载意愿 | 明示体积；后续可换 WebView2 外壳瘦身 |
| 网易云/QQ 登录风控（机房或代理 IP） | 登不上 | 沿用 Web 端成熟做法：优先 Cookie 导入；界面如实提示原因，不假装成功 |
| 便携目录不可写 | 数据丢失 | 检测写权限并回退 + 提示 |
| 覆盖运行中 exe 失败 | 更新卡住 | 退出后替换；失败保留原文件并报告 |
| 两端功能漂移 | "一模一样"失真 | 对照表进仓库，发版前逐项核对 |
| `ncmapi` 与 `lib/ncm.js` 逻辑分叉 | 行为不一致 | 沿用 `docs/api-parity.md`，三处约定同步改 |

---

## 九、交付物清单

1. `Sonisle-<ver>.exe` — 便携单文件
2. `Sonisle-<ver>.exe.sha256`
3. 与 APK 同版本的 GitHub Release
4. `docs/parity.md` — 功能对照表（发版核对用）
5. 更新链路自测记录（含替换失败场景）

---

## 十、已按推荐值设定的决策点

若下面任何一项要改，在 P1 之前提出成本最低：

1. **打包方式**：Electron portable 单文件（备选 WebView2 外壳）
2. **代码来源**：直接引用 `Sonisle-web` 的 `server.js` 与前端，不 fork
3. **数据目录**：`<exe 目录>\data`，不可写时回退 `%LOCALAPPDATA%`
4. **更新资产名**：`Sonisle-<ver>.exe`，与 APK 同一 Release
5. **不追求等价项**：Material You 动态取色（Windows 无对应概念，用主题种子色代替）

---

## 进度

| 阶段 | 状态 | 说明 |
| --- | --- | --- |
| P0 版本源头统一 | ✅ 完成 | `version.json` 驱动 Android `versionCode`/`versionName`；`tools/set_version.ps1` 改版本 |
| P1 Electron 骨架 | ✅ 完成 | 内置服务随机端口、健康检查、单实例、便携数据目录 |
| P2 缺口补齐 | 进行中 | ✅ 歌词偏移（已合入 web）；待做：离线库、缓存管理、SMTC、诊断日志 |
| P3 应用内更新 | 待开始 | 检查、下载、SHA-256 校验、退出后替换 |
| P4 打包与发布 | 部分完成 | 便携单文件已产出（74.8 MB），图标与版本信息已写入；CI 与发布脚本待做 |
| P5 验收 | 待开始 | |

### 打包遇到的环境问题（已解决，需在 CI 记录）

electron-builder 默认的 `signAndEditExecutable` 会解压 `winCodeSign` 工具包，
其中包含 macOS 符号链接，在没有「创建符号链接」权限的 Windows 账户上解压失败。

处理方式：

- 关闭该步骤（`win.signAndEditExecutable: false`）
- 用 `afterPack` 钩子直接调用独立的 `rcedit-x64.exe` 写图标与版本信息
- rcedit 从 electron-builder 已缓存的 winCodeSign 包中**只抽取该文件**，避开符号链接

### 已验证的运行事实

在 Windows 上实测便携包：

- 启动后拉起 5 个进程，内置服务监听随机端口（本次 55568）
- `GET /api/health` 返回 `version=3.8.4`，与手机端一致
- 页面与 `app.js` 均包含歌词偏移控件与逻辑
- 数据目录落在 exe 旁的 `data/`（`cookie.json`、`device.json`）

### 待优化：冷启动约 20 秒

portable 目标每次运行都要把约 71 MB 解压到 `%TEMP%\Sonisle-<版本>`，
因此冷启动约 20 秒。后续可选方案：

1. 改用 NSIS 安装版（安装一次，启动快），便携包仍保留供免安装场景
2. 或提供 `win-unpacked` 目录版 zip，直接运行解压后的 exe
