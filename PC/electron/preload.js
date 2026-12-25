// 渲染进程与主进程之间的最小桥。
//
// 页面本身只与本地 HTTP 服务通信，这里只开放桌面端才有的能力：
// 打开日志/数据目录、清理浏览器缓存、取应用版本、打开平台官方登录窗口。
// 不暴露任何文件系统读写或 Node 接口。
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('sonisleHost', {
  /** 在资源管理器中打开日志目录。 */
  openLogFolder: () => ipcRenderer.invoke('open-log-folder'),
  /** 在资源管理器中打开数据目录。 */
  openDataFolder: () => ipcRenderer.invoke('open-data-folder'),
  /** 清理 Electron 的磁盘 HTTP 缓存（封面图等）。 */
  clearBrowserCache: () => ipcRenderer.invoke('clear-browser-cache'),
  /** 取应用版本（与手机端一致）。 */
  getVersion: () => ipcRenderer.invoke('app-version'),
  /** 取本次启动的本地接口令牌；只在本窗口的隔离上下文里可用。 */
  getApiToken: () => ipcRenderer.invoke('api-token'),
  /** 退出应用，让退出后的替换脚本应用已下载的更新并自动重启。 */
  restartForUpdate: () => ipcRenderer.invoke('restart-for-update'),
  /**
   * 打开平台官方登录窗口（网易云手机 H5 / QQ 音乐 OAuth）。
   * 登录窗口由主进程创建，Cookie 也只由主进程直接写入内置服务。
   */
  platformLogin: (platform) => ipcRenderer.invoke('platform-login', platform),
})
