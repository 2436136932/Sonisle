// 把上游 Sonisle-web 取到 desktop/web。
//
// 不在本仓库复制一份网页代码：那会立刻分叉成两个版本，
// 换源打分、加密、路由表改一处就要同步两处。
// 这里只做"取指定提交"，取到什么由 UPSTREAM_COMMIT 决定。
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const desktopDir = dirname(here)
const webDir = join(desktopDir, 'web')
const pinFile = join(desktopDir, 'upstream.json')

const pin = JSON.parse(readFileSync(pinFile, 'utf8'))
const { repo, commit, branch } = pin

if (!repo) throw new Error('upstream.json 缺少 repo')

if (existsSync(webDir)) {
  console.log(`[web] 已存在，跳过获取: ${webDir}`)
} else {
  const ref = commit || branch || 'main'
  console.log(`[web] 获取 ${repo} @ ${ref}`)
  // --depth 1 + 指定分支：只拿需要的那一层，避免整仓历史。
  const args = ['clone', '--depth', '1']
  if (commit) {
    // 指定提交时不能直接用 --branch，先浅克隆分支再切。
    args.push('--branch', branch || 'main')
  } else {
    args.push('--branch', ref)
  }
  execFileSync('git', [...args, repo, webDir], { stdio: 'inherit' })

  if (commit) {
    execFileSync('git', ['-C', webDir, 'fetch', '--depth', '1', 'origin', commit], {
      stdio: 'inherit',
    })
    execFileSync('git', ['-C', webDir, 'checkout', '--detach', commit], { stdio: 'inherit' })
  }
}

// 记录实际取到的提交，方便排查"包里到底是哪版网页"。
let actual = ''
try {
  actual = execFileSync('git', ['-C', webDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
} catch {
  actual = 'unknown'
}
mkdirSync(desktopDir, { recursive: true })
writeFileSync(
  join(desktopDir, 'web-revision.json'),
  JSON.stringify({ repo, requested: commit || branch || 'main', actual }, null, 2) + '\n',
  'utf8'
)
console.log(`[web] 实际提交: ${actual}`)
