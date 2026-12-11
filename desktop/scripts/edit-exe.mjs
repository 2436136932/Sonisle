// 给打包出来的 exe 写入图标与版本信息。
//
// 为什么不用 electron-builder 内置的 signAndEditExecutable：
// 它会解压 winCodeSign 工具包，而那个包含 macOS 符号链接，
// 在没有"创建符号链接"权限的 Windows 账户上解压直接失败。
// rcedit 本身是独立的 Windows 程序，单独拿出来用即可。
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const desktopDir = dirname(here)
const rootDir = dirname(desktopDir)

const toolsDir = join(desktopDir, 'build/tools')
const rcedit = join(toolsDir, 'rcedit-x64.exe')
const icon = join(desktopDir, 'build/icon.ico')

/** 在 node_modules 里找 7za。 */
function find7za() {
  const pnpmDir = join(desktopDir, 'node_modules/.pnpm')
  if (!existsSync(pnpmDir)) return null
  for (const entry of readdirSync(pnpmDir)) {
    if (!entry.startsWith('7zip-bin')) continue
    const candidate = join(pnpmDir, entry, 'node_modules/7zip-bin/win/x64/7za.exe')
    if (existsSync(candidate)) return candidate
  }
  return null
}

/** 从 electron-builder 已缓存的 winCodeSign 包里只抽 rcedit 一个文件。 */
function provisionRcedit() {
  if (existsSync(rcedit)) return
  const sevenZip = find7za()
  if (!sevenZip) throw new Error('找不到 7za，无法准备 rcedit')

  const cacheRoot = join(
    process.env.LOCALAPPDATA || join(process.env.USERPROFILE || '.', 'AppData/Local'),
    'electron-builder/Cache/winCodeSign'
  )
  if (!existsSync(cacheRoot)) {
    throw new Error(`没有 winCodeSign 缓存（${cacheRoot}）`)
  }
  const archive = readdirSync(cacheRoot).find((f) => f.endsWith('.7z'))
  if (!archive) throw new Error('缓存里没有 winCodeSign 压缩包')

  mkdirSync(toolsDir, { recursive: true })
  const res = spawnSync(sevenZip, ['e', join(cacheRoot, archive), 'rcedit-x64.exe', `-o${toolsDir}`, '-y'], {
    encoding: 'utf8',
  })
  if (!existsSync(rcedit)) {
    throw new Error(`rcedit 抽取失败: ${res.stdout || ''} ${res.stderr || ''}`)
  }
}

export function editExe(exePath) {
  if (!existsSync(exePath)) throw new Error(`找不到 exe: ${exePath}`)
  if (!existsSync(icon)) throw new Error(`找不到图标: ${icon}`)
  provisionRcedit()

  const { versionName, versionCode } = JSON.parse(
    readFileSync(join(rootDir, 'version.json'), 'utf8')
  )
  const pkg = JSON.parse(readFileSync(join(desktopDir, 'package.json'), 'utf8'))

  // 版本号统一来自 version.json，exe 与 Android 必须一致。
  const args = [
    exePath,
    '--set-version-string', 'FileDescription', pkg.description || 'Sonisle',
    '--set-version-string', 'ProductName', 'Sonisle',
    '--set-version-string', 'CompanyName', '2436136932',
    '--set-version-string', 'LegalCopyright', 'Copyright © 2026 2436136932',
    '--set-version-string', 'InternalName', 'Sonisle',
    '--set-file-version', versionName,
    '--set-product-version', `${versionName}.0`,
    '--set-icon', icon,
  ]

  const res = spawnSync(rcedit, args, { encoding: 'utf8' })
  if (res.status !== 0) {
    throw new Error(`rcedit 失败: ${res.stdout || ''} ${res.stderr || ''}`)
  }
  console.log(`[rcedit] 已写入图标与版本 ${versionName} (${versionCode}): ${exePath}`)
}

// 命令行用法：node scripts/edit-exe.mjs <exe 路径>
if (process.argv[1] && process.argv[1].endsWith('edit-exe.mjs')) {
  const target = process.argv[2]
  if (!target) {
    console.error('用法: node scripts/edit-exe.mjs <exe 路径>')
    process.exit(1)
  }
  editExe(target)
}
