// 睡眠定时的判定规则。
//
// 两个模式行为不同：
// - duration：到点暂停播放，不切换歌曲
// - song：播完当前歌曲就停，不能自动跳到下一首
// 后者最容易写错——一旦误走 next(true) 就会整夜播放。
import test from 'node:test'
import assert from 'node:assert/strict'

/** 与 app.js 中 ended 处理一致。 */
function onEnded(mode) {
  return mode === 'song' ? 'stop' : 'next'
}

/** 与 app.js 中 setSleepTimer 一致。 */
function plan(minutes, now = 0) {
  if (minutes === 0) return { mode: 'off', endsAt: 0 }
  if (minutes < 0) return { mode: 'song', endsAt: 0 }
  return { mode: 'duration', endsAt: now + minutes * 60000 }
}

test('关闭定时后播完照常切歌', () => {
  assert.equal(onEnded('off'), 'next')
})

test('按分钟模式播完仍切歌，靠计时暂停', () => {
  // 这是关键区分：duration 不应该拦截歌曲结束
  assert.equal(onEnded('duration'), 'next')
})

test('播完当前歌曲模式必须停止', () => {
  assert.equal(onEnded('song'), 'stop')
})

test('时长换算为毫秒', () => {
  assert.deepEqual(plan(15, 1000), { mode: 'duration', endsAt: 1000 + 900000 })
  assert.deepEqual(plan(60), { mode: 'duration', endsAt: 3600000 })
})

test('关闭与播完当前歌曲都不设到期时间', () => {
  assert.deepEqual(plan(0), { mode: 'off', endsAt: 0 })
  assert.deepEqual(plan(-1), { mode: 'song', endsAt: 0 })
})
