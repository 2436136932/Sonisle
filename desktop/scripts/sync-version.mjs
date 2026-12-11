// 让 desktop/package.json 的 version 与仓库根 version.json 一致。
//
// 手机端与便携版必须同版本发布，两边各写一遍必然会漂移。
// electron-builder 从 package.json 读版本，所以打包前先同步到这里。
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const desktopDir = dirname(here)
const rootDir = dirname(desktopDir)

const versionFile = join(rootDir, 'version.json')
const pkgFile = join(desktopDir, 'package.json')

const { versionName, versionCode } = JSON.parse(readFileSync(versionFile, 'utf8'))
if (!/^\d+\.\d+\.\d+$/.test(versionName)) {
  throw new Error(`version.json 的 versionName 不是 x.y.z: ${versionName}`)
}

const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'))
const changed = pkg.version !== versionName
pkg.version = versionName
// 把 Android 的 versionCode 一并留档，便于核对两端是否同一构建。
pkg.buildNumber = versionCode

writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
console.log(
  changed
    ? `[version] 已同步为 ${versionName} (${versionCode})`
    : `[version] 已是 ${versionName} (${versionCode})`
)
