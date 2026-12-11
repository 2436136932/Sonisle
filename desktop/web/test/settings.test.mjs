// 缓存上限与自动跳过的规则。
//
// 自动跳过的判定最容易写错：条件少了会在整张歌单全挂时空转，
// 条件多了会让单曲循环原地打转。这里把每条约束单独钉住。
import test from 'node:test'
import assert from 'node:assert/strict'

const CACHE_LIMIT_CHOICES = [100, 200, 400, 800, 1600]
const MAX_AUTO_SKIP = 5

function shouldAutoSkip({ autoSkip, queueLength, repeat, failStreak }) {
  return (
    Boolean(autoSkip) &&
    queueLength > 1 &&
    repeat !== 'one' &&
    failStreak < MAX_AUTO_SKIP
  )
}

function normaliseLimit(value, fallback = 400) {
  return CACHE_LIMIT_CHOICES.includes(value) ? value : fallback
}

/** 与 server.js 的 cacheSet 淘汰规则一致：超出上限时删除最旧的。 */
function trimMap(map, limit) {
  while (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
  return map
}

test('开关关闭时一定不跳过', () => {
  assert.equal(
    shouldAutoSkip({ autoSkip: false, queueLength: 20, repeat: 'list', failStreak: 0 }),
    false
  )
})

test('单曲队列不跳过，否则只会反复重播同一首', () => {
  assert.equal(
    shouldAutoSkip({ autoSkip: true, queueLength: 1, repeat: 'list', failStreak: 0 }),
    false
  )
})

test('单曲循环不跳过', () => {
  assert.equal(
    shouldAutoSkip({ autoSkip: true, queueLength: 10, repeat: 'one', failStreak: 0 }),
    false
  )
})

test('连续失败达到上限就停下来弹窗', () => {
  assert.equal(shouldAutoSkip({ autoSkip: true, queueLength: 10, repeat: 'list', failStreak: 4 }), true)
  assert.equal(shouldAutoSkip({ autoSkip: true, queueLength: 10, repeat: 'list', failStreak: 5 }), false)
})

test('只在确实有下一首时跳过', () => {
  assert.equal(shouldAutoSkip({ autoSkip: true, queueLength: 2, repeat: 'list', failStreak: 0 }), true)
})

test('缓存上限只接受给定档位', () => {
  assert.equal(normaliseLimit(200), 200)
  assert.equal(normaliseLimit(1600), 1600)
  // 非法值不能静默生效，退回默认 400
  assert.equal(normaliseLimit(999), 400)
  assert.equal(normaliseLimit(0), 400)
  assert.equal(normaliseLimit(NaN), 400)
})

test('超出上限时淘汰最旧的条目', () => {
  const map = new Map()
  for (let i = 0; i < 10; i += 1) map.set('k' + i, i)
  trimMap(map, 4)
  assert.equal(map.size, 4)
  // 保留的是最新的四个
  assert.deepEqual([...map.keys()], ['k6', 'k7', 'k8', 'k9'])
})

test('未超上限时不误删', () => {
  const map = new Map([['a', 1], ['b', 2]])
  trimMap(map, 4)
  assert.equal(map.size, 2)
})
