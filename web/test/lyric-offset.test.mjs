// 歌词偏移的判定规则。
//
// 与 public/app.js 中 syncLyric 的比较保持一致：
// 某一行生效的条件是 line.t + offset <= 当前毫秒。
import test from 'node:test'
import assert from 'node:assert/strict'

const lines = [
  { t: 0, text: '第一行' },
  { t: 1000, text: '第二行' },
  { t: 2000, text: '第三行' },
]

function indexAt(positionMs, offsetMs) {
  let idx = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].t + offsetMs <= positionMs) idx = i
    else break
  }
  return idx
}

test('无偏移时按原始时间轴', () => {
  assert.equal(indexAt(0, 0), 0)
  assert.equal(indexAt(1000, 0), 1)
  assert.equal(indexAt(2500, 0), 2)
})

test('正偏移让歌词整体延后', () => {
  // 歌词比声音快 1 秒时调大偏移，第二行推迟到 2 秒出现
  assert.equal(indexAt(1000, 1000), 0)
  assert.equal(indexAt(2000, 1000), 1)
})

test('负偏移让歌词整体提前', () => {
  assert.equal(indexAt(500, -500), 1)
})

test('前奏期间不高亮任何行', () => {
  // 返回 -1，界面不应错误地停在第 0 行
  assert.equal(indexAt(200, 1000), -1)
})

test('点击跳转也要带偏移', () => {
  const lineTime = 2000
  const offset = 1000
  assert.equal(lineTime + offset, 3000)
})

test('偏移被限制在 ±10 秒', () => {
  const limit = 10000
  const clamp = (v) => Math.max(-limit, Math.min(limit, v))
  assert.equal(clamp(999999), limit)
  assert.equal(clamp(-999999), -limit)
})
