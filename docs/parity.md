# 功能对照（安卓端 ↔ Windows 便携版）

> 依据：两端**源码**中真实存在的接口与页面，不依据 README 描述。
> 复核方式：`node tools/audit-parity.mjs E:\Sonisle`
>
> 状态口径：
> - ✅ 一致
> - 🟡 有对应能力，但实现方式或入口不同（需复核细节）
> - ❌ 桌面端缺失
> - ➖ 平台差异，不追求等价

---

## 一、总览

| 项 | 安卓端 | 桌面端（Electron） |
| --- | --- | --- |
| 接口数量 | 28（网易云为主） | 38（含三平台登录与换源） |
| 页面数量 | 20 | 单页应用，视图内切换 |
| 登录方式 | WebView 官方页 / 扫码 | 扫码 / Cookie / 短信 / 密码 |
| 换源 | 有 | 有（另有手动换版本） |

---

## 二、接口层对照

### 安卓端接口按功能

| 功能 | 安卓接口 | 桌面端 |
| --- | --- | --- |
| 专辑 | `/album` `/album/detail/dynamic` `/album/new` `/album/sub` `/album/sublist` `/artist/album` | 🟡 仅 `/api/album`、`/api/album/new`；**缺收藏专辑（sub/sublist）** |
| 云盘 | `/cloudsearch` `/user/cloud` | ❌ 无 |
| 电台/节目 | `/dj/detail` `/dj/program` | ❌ 无 |
| 听歌记录 | `/user/record` | 🟡 `/api/record` 存在，需核实是上报还是读取 |
| 排行榜 | `/toplist` | ✅ `/api/toplists` `/api/hot` |
| 推荐 | `/personalized` `/recommend/songs` | ✅ `/api/personalized` `/api/daily` |
| 搜索 | `/search/suggest` | ✅ `/api/search` `/api/search/suggest` |
| 播放 | `/song/url/v1` `/v3/song/detail` | ✅ `/api/song/url` `/api/song/detail` `/api/stream` |
| 歌词 | `/lyric` | ✅ `/api/lyric` |
| 收藏 | `/likelist` `/song/like` | ✅ `/api/likelist` `/api/like` `/api/favorites` |
| 歌单 | `/playlist/detail` `/playlist/subscribe` `/playlist/track/delete` `/user/playlist` | 🟡 有 `/api/playlist` `/api/user/playlists`；**缺订阅与删歌** |
| 歌手 | `/artist/detail` `/artist/top/song` | 🟡 `/api/artist` |
| 账号 | `/user/account` | ✅ `/api/account` |
| 换源 | 客户端侧打分 | ✅ `/api/match` |
| 下载 | 应用内离线库 | 🟡 仅 `/api/download`（浏览器下载，无离线库） |

### 桌面端独有（安卓端没有）

| 能力 | 说明 |
| --- | --- |
| `/api/match` + 手动换版本 | 安卓端有等价逻辑，形态一致 |
| `/api/stream` | 音频代理，支持 Range |
| 三平台独立登录（扫码/Cookie/短信/密码） | 安卓端是 WebView 登录，形态不同 |
| `/api/report` | 播放上报 |

---

## 三、页面/入口对照

| 安卓页面 | 桌面端 | 状态 |
| --- | --- | --- |
| HomeScreen 首页 | 发现页 | 🟡 待逐项比对内容（推荐/新歌/榜单入口） |
| ExploreScreen 发现 | 发现页 | ✅ |
| SearchScreen 搜索 | 搜索 | ✅ |
| MultiPlatformSearchScreen 多平台搜索 | 搜索（平台可选） | 🟡 需确认分组与来源标注 |
| PlaylistScreen 歌单详情 | 歌单 | ✅ |
| UserPlaylistScreen 我的歌单 | 我的歌单 | ✅ |
| AlbumScreen 专辑详情 | 专辑 | ✅ |
| AlbumSublistScreen 收藏的专辑 | — | ❌ |
| ArtistScreen 歌手 | 歌手 | 🟡 |
| CloudSongScreen 云盘 | — | ❌ |
| ProgramRadioScreen 电台 | — | ❌ |
| RecordScreen 听歌排行 | 听歌记录页 | ✅ 最近一周 / 所有时间 |
| OfflineScreen 离线 | — | ⏸ 用户暂不需要，延后 |
| LibraryScreen 音乐库 | — | ❌ 无独立"库"页 |
| LoginScreen / PlatformAccountsScreen | 登录弹窗 | 🟡 形态不同，能力覆盖 |
| SettingsScreen 设置 | 设置 | ❌ 见下节 |
| ListScreen / PlayerTransform | — | ➖ 纯结构性页面 |

---

## 四、设置项对照

| 安卓设置项 | 桌面端 | 状态 |
| --- | --- | --- |
| 外观设置（动态取色/主题种子） | — | ➖ Windows 无 Material You；可用主题色替代 |
| 平台账号 | 登录弹窗 | ✅ |
| 音质 | 音质选择 | ✅ |
| 音量 | 音量 | ✅ |
| 缓存管理（上限） | 100/200/400/800/1600 条可选 | ✅ 调小立即裁剪 |
| 清理缓存 | 内存缓存 + Chromium 磁盘缓存 | ✅ 不清登录态 |
| 自动跳过失败曲目 | 可开关 | ✅ 单曲循环不跳、连续失败 5 次停下 |
| Unblock 服务地址 | — | ➖ 桌面端换源算法在服务端，不依赖该设置 |
| **检查更新** | 启动自动检查 + 定时提示 | 🟡 已实现检查与下载；**自动替换待做** |
| **更新自动检查** | — | 🟡 启动即检查，可忽略该版本 |
| 离线管理 | — | ❌ |
| 多平台搜索入口 | 搜索页内 | 🟡 |
| 复制诊断日志 | — | 🟡 侧边栏「诊断日志」打开日志目录（含主进程/服务/渲染三层） |
| 作者/联系/源码 | — | ✅ 设置页提供源码与反馈入口 |
| 导出调试日志 | — | 🟡 已落盘到 `data/logs/sonisle-desktop.log`，未做一键导出 |

---

## 五、播放器能力对照

| 能力 | 安卓端 | 桌面端 |
| --- | --- | --- |
| 播放/暂停/上下曲 | ✅ | ✅ |
| 队列、随机、循环 | ✅ | ✅ |
| 进度拖动 | ✅ | ✅ |
| 音量 | ✅ | ✅ |
| 五档音质 | ✅ | ✅ |
| 歌词逐行高亮 + 点击跳转 | ✅ | ✅ |
| 歌词偏移微调 | ✅ 3.8.2 | ✅ 本轮已补 |
| 换源提示 + 换版本 | ✅ | ✅ |
| 音质透明（实际来源/码率/试听） | ✅ | ✅ |
| **睡眠定时** | ✅ `PlayerState.isSleepTimerSet` | ✅ 15/30/60 分钟与"播完当前歌曲" |
| 分享 | ✅ | ✅ 复制链接（按平台生成） |
| 添加到歌单 | ✅ | ✅ 网易云歌单；QQ/B 站如实拒绝 |
| 系统媒体控件 | MediaSession（Android） | 🟡 Chromium MediaSession 可能已接入 Windows SMTC，**待实测** |
| 后台播放 | 前台服务 | ➖ 桌面无需 |

---

## 六、优先级建议

按"影响核心体验"排序：

1. **应用内更新提醒**（硬性要求）
2. **离线库**（下载后可脱网播放）
3. **诊断日志导出**（出问题能定位，对后续联调价值最大）
4. **缓存管理 + 清理**
5. **睡眠定时**（小改动）
6. 云盘 / 电台 / 收藏专辑 / 听歌记录（内容型页面，工作量大）

---

## 七、已修正的"假成功"

| 位置 | 原状 | 现状 |
| --- | --- | --- |
| `/api/report` 播放上报 | 直接返回 `ok:true`，实际什么都没做 | 返回 `501 not_implemented`，如实说明 |
| 页面安全策略 | 没有 CSP，Electron 启动即告警 | 已加 CSP，仅允许 `'self'` 的脚本与媒体，告警消失 |
| 更新替换 | 下载后无后续动作 | 退出时用批处理替换并重启；被强杀时界面提示"重启即可完成更新" |

安卓端有真实的 scrobble 逻辑；桌面端尚未实现，宁可报"未实现"也不假装成功。

---

## 八、复核备注

- "web 端有 `/api/record`"：需确认是**上报**（scrobble）还是**读取**排行；安卓端 `/user/record` 是读取。
- "系统媒体控件"：桌面端页面使用了 MediaSession API，Windows 是否显示媒体浮层需实机确认。
- 本表由 `tools/audit-parity.mjs` 生成的接口/页面清单推导，**页面级细节（如首页板块构成）仍需逐屏比对**。
