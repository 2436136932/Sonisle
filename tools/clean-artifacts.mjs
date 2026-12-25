// 只保留最新版本的安装包。
//
// 每发一版就往 dist 里丢一个带版本号的文件，很快就堆成几十个旧包。
// 这个脚本把两个平台的产物统一到仓库根的 dist：
//
//   dist/Sonisle-<ver>.apk (+ .sha256)
//   dist/Sonisle-<ver>.exe (+ .sha256)
//
// desktop/dist 是 electron-builder 的输出目录，这里只留最新那个 exe，
// 其余构建中间件（win-unpacked、builder-debug.yml、测试残留的 data）一并清掉。
// 中间件随时能重建，留着只会让"最新是哪个"变得难以辨认。
import { existsSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { copyFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = dirname(here)

const version = JSON.parse(readFileSync(join(root, 'version.json'), 'utf8')).versionName
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error(`version.json 里的版本号不合法: ${version}`)
}

const distRoot = join(root, 'dist')
const distDesktop = join(root, 'desktop', 'dist')

// 判断某个文件名是否属于"安装包/校验文件"，且是否是最新那一版。
// 同时识别历史遗留的形态：安装版 Setup.exe、NSIS 中间产物、blockmap。
function classify(name) {
  const pkg = /^Sonisle-(\d+\.\d+\.\d+)(-Setup)?\.(apk|exe)(\.sha256|\.blockmap)?$/.exec(name)
  if (pkg) return { version: pkg[1], current: pkg[1] === version }
  // 这些只在构建目录里出现，一律视为可删
  if (/^sonisle-desktop-.*\.nsis\.7z$/.test(name)) return { version: '0.0.0', current: false }
  if (/^__uninstaller-.*\.exe$/.test(name)) return { version: '0.0.0', current: false }
  return null
}

function prune(dir, label) {
  if (!existsSync(dir)) {
    console.log(`[clean] ${label}: 目录不存在，跳过`)
    return { removed: [], kept: [] }
  }
  const removed = []
  const kept = []
  for (const name of readdirSync(dir)) {
    const info = classify(name)
    if (!info) continue // 不属于本脚本管的文件，不碰
    if (info.current) {
      kept.push(name)
      continue
    }
    const full = join(dir, name)
    if (statSync(full).isDirectory()) continue
    unlinkSync(full)
    removed.push(name)
  }
  console.log(`[clean] ${label}: 删除旧包 ${removed.length} 个，保留 ${kept.length} 个`)
  return { removed, kept }
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex').toUpperCase()
}

function publish(source, targetName) {
  if (!existsSync(source)) {
    console.log(`[clean] 缺少产物，跳过: ${source}`)
    return null
  }
  const target = join(distRoot, targetName)
  copyFileSync(source, target)
  const sum = sha256(target)
  writeFileSync(target + '.sha256', `${sum}  ${targetName}\n`, 'utf8')
  const mb = (statSync(target).size / (1024 * 1024)).toFixed(2)
  console.log(`[clean] ${targetName}  ${mb} MB  SHA256=${sum}`)
  return { targetName, sum }
}

// 1. 清掉仓库根 dist 里的旧安装包
prune(distRoot, 'dist')
// 便携版把数据写在 exe 同目录，从 dist 里试运行一次就会留下 data/。
// 那是运行痕迹不是产物，一并清掉；下次运行会重新生成。
for (const trace of ['data', 'Sonisle-app', 'Sonisle-app.old', 'Sonisle-app.new']) {
  const p = join(distRoot, trace)
  if (existsSync(p)) {
    rmSync(p, { recursive: true, force: true })
    console.log(`[clean] dist: 移除运行痕迹 ${trace}`)
  }
}
// 2. 清掉桌面端输出目录里的旧安装包与中间件
prune(distDesktop, 'desktop/dist')
// 安装版已不再产出；历史构建可能留下 Setup.exe / blockmap / NSIS 中间产物。
if (existsSync(distDesktop)) {
  for (const name of readdirSync(distDesktop)) {
    if (/(^Sonisle-.*-Setup\.exe(\.blockmap)?$)|(\.nsis\.7z$)|(^__uninstaller-)/.test(name)) {
      rmSync(join(distDesktop, name), { recursive: true, force: true })
      console.log(`[clean] desktop/dist: 移除安装版残留 ${name}`)
    }
  }
}
for (const junk of [
  'win-unpacked',
  'builder-debug.yml',
  'builder-effective-config.yaml',
  'data',
  'Sonisle-app',
  'Sonisle-app.old',
  'Sonisle-app.new',
]) {
  const p = join(distDesktop, junk)
  if (existsSync(p)) {
    rmSync(p, { recursive: true, force: true })
    console.log(`[clean] desktop/dist: 移除中间件 ${junk}`)
  }
}

// 3. 把最新产物统一放到仓库根 dist
publish(join(root, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk'), `Sonisle-${version}.apk`)
publish(join(distDesktop, `Sonisle-${version}.exe`), `Sonisle-${version}.exe`)

console.log(`[clean] 完成：dist 只保留 ${version} 的安装包`)
