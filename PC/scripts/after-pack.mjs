// electron-builder afterPack 钩子：在打出 win-unpacked 之后、
// 打包成 portable 之前，把图标和版本信息写进 exe。
import { join } from 'node:path'
import { editExe } from './edit-exe.mjs'

export default async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return
  const exe = join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`)
  editExe(exe)
}
