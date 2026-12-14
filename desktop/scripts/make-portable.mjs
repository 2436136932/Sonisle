// 合成便携版 exe：解包目录 + 自定义引导器。
//
// electron-builder 的 portable 目标每次运行都把整包解到 %TEMP% 再删掉，
// 实测首启 13-14 秒、期间没有任何界面，用户会以为没打开而重复双击。
// 这里改成"解压一次、长期复用"：
//
//   Sonisle-<ver>.exe            引导器（内置载荷）
//     └─ 首次运行解出 Sonisle-app\  ← 之后就启动这里，1-2 秒
//
// 引导器源码见 build/launcher/SonisleLauncher.cs，用系统自带的 csc 编译。
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const here = dirname(fileURLToPath(import.meta.url))
const desktopDir = dirname(here)
const require = createRequire(import.meta.url)

const version = JSON.parse(readFileSync(join(desktopDir, '..', 'version.json'), 'utf8')).versionName
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`版本号不合法: ${version}`)

const unpacked = join(desktopDir, 'dist', 'win-unpacked')
const appExe = join(unpacked, 'Sonisle.exe')
if (!existsSync(appExe)) {
  throw new Error(`缺少解包目录 ${unpacked}，先运行 electron-builder --win dir`)
}

// 便携包里的网页层会被打进 ZIP 再解压，重解析点（pnpm 的 junction）在这个过程里会失效：
// 解出来只是一个指向目标路径的普通文件，require 直接失败。
// 曾经因此让"登录二维码全部渲染失败"——因为 qrcode 正是通过 junction 链接的。
// 这里在打包前直接拦下来，而不是等用户遇到怪问题。
function assertNoReparsePoints(root) {
  const stack = [root]
  const found = []
  while (stack.length) {
    const dir = stack.pop()
    let entries = []
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      const full = join(dir, e.name)
      let stat = null
      try {
        stat = lstatSync(full)
      } catch {
        continue
      }
      // Windows 上 junction 表现为目录 + 重解析点
      if (stat.isSymbolicLink()) {
        found.push(full)
      } else if (stat.isDirectory()) {
        stack.push(full)
      }
    }
  }
  return found
}

const webDir = join(unpacked, 'resources', 'web')
if (existsSync(webDir)) {
  const links = assertNoReparsePoints(webDir)
  if (links.length) {
    throw new Error(
      `网页层里有 ${links.length} 个符号链接/junction，打包后会失效。\n` +
        `请改用扁平安装：cd desktop/web && npm install --omit=dev\n` +
        `前几个：${links.slice(0, 3).join(', ')}`
    )
  }
}

const buildDir = join(desktopDir, 'build')
const payload = join(buildDir, 'payload.zip')
const launcherSrc = join(buildDir, 'launcher', 'SonisleLauncher.cs')
const icon = join(buildDir, 'icon.ico')
const outExe = join(desktopDir, 'dist', `Sonisle-${version}.exe`)

// 1. 打包载荷。用 electron-builder 自带的 7za，避免额外依赖。
function find7za() {
  const base = join(desktopDir, 'node_modules', '.pnpm')
  if (!existsSync(base)) throw new Error('找不到 7zip-bin，先安装依赖')
  const dirs = require('node:fs').readdirSync(base).filter((d) => d.startsWith('7zip-bin@'))
  for (const d of dirs) {
    const candidate = join(base, d, 'node_modules', '7zip-bin', 'win', 'x64', '7za.exe')
    if (existsSync(candidate)) return candidate
  }
  throw new Error('找不到 7za.exe')
}

if (existsSync(payload)) rmSync(payload, { force: true })
console.log('[portable] 打包载荷…')
execFileSync(find7za(), ['a', '-tzip', '-mx=5', payload, '.\\*'], {
  cwd: unpacked,
  stdio: 'inherit',
})
const payloadMb = (statSync(payload).size / (1024 * 1024)).toFixed(1)
console.log(`[portable] 载荷 ${payloadMb} MB`)

// 2. 编译引导器。用系统自带的 .NET Framework csc，不需要装 SDK。
const csc = [
  'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
  'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'.replace('Framework64', 'Framework'),
].find((p) => existsSync(p))
if (!csc) throw new Error('找不到 csc.exe（.NET Framework 编译器）')

mkdirSync(dirname(outExe), { recursive: true })

// 旧版 csc 没有 /version 选项，版本信息必须写成程序集特性。
const asmInfo = join(buildDir, 'launcher', 'AssemblyInfo.generated.cs')
writeFileSync(
  asmInfo,
  [
    'using System.Reflection;',
    `[assembly: AssemblyTitle("Sonisle")]`,
    `[assembly: AssemblyProduct("Sonisle")]`,
    `[assembly: AssemblyCompany("2436136932")]`,
    `[assembly: AssemblyCopyright("GPL-3.0")]`,
    `[assembly: AssemblyDescription("Sonisle 便携版引导器")]`,
    `[assembly: AssemblyVersion("${version}.0")]`,
    `[assembly: AssemblyFileVersion("${version}.0")]`,
    `[assembly: AssemblyInformationalVersion("${version}")]`,
    '',
  ].join('\n'),
  'utf8'
)

console.log('[portable] 编译引导器…')
const args = [
  '/nologo',
  '/target:winexe',
  '/platform:x64',
  '/optimize+',
  '/codepage:65001',
  `/win32icon:${icon}`,
  `/out:${outExe}`,
  `/resource:${payload},payload.zip`,
  launcherSrc,
  asmInfo,
  '/r:System.IO.Compression.dll',
  '/r:System.IO.Compression.FileSystem.dll',
  '/r:System.Windows.Forms.dll',
  '/r:System.Drawing.dll',
]
const out = execFileSync(csc, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
if (out.trim()) console.log(out.trim())

const exeMb = (statSync(outExe).size / (1024 * 1024)).toFixed(1)
console.log(`[portable] 完成: ${outExe}  ${exeMb} MB`)

// 载荷是中间产物，留着只会占空间。
rmSync(payload, { force: true })
