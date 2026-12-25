// 清点 web 端界面与接口，用于与安卓端逐项对照。
import { readFileSync } from 'node:fs'

const html = readFileSync('public/index.html', 'utf8')
const app = readFileSync('public/app.js', 'utf8')

const navs = [...new Set([...html.matchAll(/data-nav="([a-z0-9-]+)"/g)].map((m) => m[1]))]
const views = [...new Set([...html.matchAll(/id="(view-[a-z0-9-]+)"/g)].map((m) => m[1]))]
const modals = [...new Set([...html.matchAll(/class="modal"[^>]*id="([A-Za-z0-9_-]+)"/g)].map((m) => m[1]))]
const ids = [...new Set([...html.matchAll(/id="([A-Za-z0-9_-]+)"/g)].map((m) => m[1]))]

console.log('=== 导航项 ===')
console.log(navs.join('\n') || '(无)')
console.log('\n=== 视图容器 ===')
console.log(views.join('\n') || '(无)')
console.log('\n=== 弹窗 ===')
console.log(modals.join('\n') || '(无)')

// 关键能力关键词：判断界面是否实现了这些功能
const probes = {
  '离线/下载库': /下载|download/i,
  '缓存管理': /缓存|cache/i,
  '更新检查': /检查更新|update/i,
  '聊天/命令按钮': /command|命令/i,
  '听歌记录': /record|记录/i,
  '电台/节目': /program|radio|电台/i,
  '云盘': /cloud|云盘/i,
  '歌单广场': /toplists|歌单广场|playlist/i,
  '艺术家页': /artist|歌手/i,
  '专辑页': /album|专辑/i,
  '歌词偏移': /lyricOffset|歌词偏移/,
  '换源选择': /substituteCandidates|换版本/,
  '音质选择': /quality|音质/i,
  '音量': /volume/i,
  '睡眠定时': /sleep|定时/i,
  '倍速': /playbackRate|倍速/i,
  '均衡器': /equalizer|均衡器/i,
}
console.log('\n=== 能力探测（html+js 全文匹配）===')
for (const [name, re] of Object.entries(probes)) {
  const hit = re.test(html) || re.test(app)
  console.log(`${hit ? '有' : '无'}  ${name}`)
}

console.log('\n=== 设置类入口 ===')
const settingish = ids.filter((i) => /setting|config|pref|quality|volume|about|update|cache/i.test(i))
console.log(settingish.join('\n') || '(无)')
