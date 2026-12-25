// 安卓端与桌面/网页端的功能对照。
//
// 目的不是"读 README 猜功能"，而是从源码里取出真实存在的接口与页面，
// 让缺口可以被逐条核对，而不是靠印象。
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const root = process.argv[2] || process.cwd()
const androidApi = join(root, 'Android/ncmapi/src/main/java/com/rcmiku/ncmapi/api/ApiClient.kt')
const androidScreens = join(root, 'Android/app/src/main/java/com/rcmiku/music/ui/screen')
const webServer = join(root, 'PC/web/server.js')

function routesFromAndroid() {
  const src = readFileSync(androidApi, 'utf8')
  const found = new Set()
  // 形如 "/song/url" -> Route( 或 "/v3/song/detail" -> Route(
  for (const m of src.matchAll(/"(\/[A-Za-z0-9/_\-]+)"\s*->/g)) {
    found.add(m[1])
  }
  return [...found].sort()
}

function routesFromWeb() {
  const src = readFileSync(webServer, 'utf8')
  const found = new Set()
  for (const m of src.matchAll(/case '(\/[a-z0-9/\-]*)':/g)) {
    found.add('/api' + m[1])
  }
  return [...found].sort()
}

function screens() {
  return readdirSync(androidScreens)
    .filter((f) => f.endsWith('.kt'))
    .map((f) => f.replace(/\.kt$/, ''))
    .sort()
}

const a = routesFromAndroid()
const w = routesFromWeb()
const s = screens()

console.log(`安卓端接口: ${a.length} 个`)
console.log(`web 端接口: ${w.length} 个`)
console.log(`安卓端页面: ${s.length} 个\n`)

// 安卓接口按语义归到功能名，便于人读
const featureOf = (route) => {
  if (/^(cloud|sc)\b|\/cloud/.test(route)) return '云盘'
  if (/\/(program|radio|dj)/.test(route)) return '电台/节目'
  if (/\/(record|scrobble|history)/.test(route)) return '听歌记录'
  if (/\/(album)/.test(route)) return '专辑'
  if (/\/(artist)/.test(route)) return '歌手'
  if (/\/(playlist)/.test(route)) return '歌单'
  if (/\/(search)/.test(route)) return '搜索'
  if (/\/(song|url)/.test(route)) return '播放'
  if (/\/(lyric)/.test(route)) return '歌词'
  if (/\/(like|star)/.test(route)) return '收藏'
  if (/\/(toplist|rank)/.test(route)) return '排行榜'
  if (/\/(recommend|daily|personalized)/.test(route)) return '推荐'
  return '其他'
}

const byFeature = new Map()
for (const r of a) {
  const f = featureOf(r)
  if (!byFeature.has(f)) byFeature.set(f, [])
  byFeature.get(f).push(r)
}

console.log('=== 安卓端接口按功能分组 ===')
for (const [f, list] of [...byFeature.entries()].sort()) {
  console.log(`${f} (${list.length}): ${list.join(', ')}`)
}

console.log('\n=== web 端接口 ===')
console.log(w.join('\n'))

console.log('\n=== 安卓端页面 ===')
console.log(s.join('\n'))
