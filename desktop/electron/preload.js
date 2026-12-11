// 渲染进程与主进程之间的最小桥。
//
// 页面本身只与本地 HTTP 服务通信，这里只开放两个桌面端才有的能力：
// 打开日志目录、以及取应用版本。不暴露任何文件系统或 Node 接口。
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('sonisleHost', {
  /** 在资源管理器中打开日志目录。 */
  openLogFolder: () => ipcRenderer.invoke('open-log-folder'),
  /** 取应用版本（与手机端一致）。 */
  getVersion: () => ipcRenderer.invoke('app-version'),
})
