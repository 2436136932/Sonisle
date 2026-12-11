// 网页层已并入本仓库（desktop/web），不再从远端克隆。
//
// 之前是 git ignore 掉 desktop/web、打包前从 Sonisle-web 浅克隆。
// 那样有两个问题：一是构建必须联网；二是本地克隆一旦落后，改动上传就会
// 覆盖别人刚推的提交（本仓库真实踩过这个坑）。并入后只有一个源。
//
// 这个脚本负责：确认网页层存在、记录它的来源信息，供排查"包里到底是哪一版网页"。
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const desktopDir = dirname(here)
const webDir = join(desktopDir, 'web')

const required = ['server.js', 'package.json', join('public', 'index.html'), join('public', 'app.js')]
const missing = required.filter((rel) => !existsSync(join(webDir, rel)))
if (missing.length) {
  throw new Error(
    `网页层不完整，缺少: ${missing.join(', ')}\n` +
      '它应该是本仓库的一部分（desktop/web）；如果目录被删掉了，从仓库重新检出即可。'
  )
}

// 来源信息写在 UPSTREAM.md 的 front matter 里，随代码一起进版本库。
let origin = { repo: '', commit: '' }
const upstreamFile = join(webDir, 'UPSTREAM.md')
if (existsSync(upstreamFile)) {
  const text = readFileSync(upstreamFile, 'utf8')
  const repo = /repo:\s*(\S+)/.exec(text)
  const commit = /commit:\s*(\S+)/.exec(text)
  if (repo) origin.repo = repo[1]
  if (commit) origin.commit = commit[1]
}

writeFileSync(
  join(desktopDir, 'web-revision.json'),
  JSON.stringify({ vendored: true, ...origin, checked: required.length }, null, 2) + '\n',
  'utf8'
)
console.log(`[web] 使用仓库内置网页层: ${webDir}`)
if (origin.repo) console.log(`[web] 合并来源: ${origin.repo} @ ${origin.commit || 'unknown'}`)
