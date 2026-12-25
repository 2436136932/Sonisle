// 更新检查的版本比较与语义。
//
// 关键区分：有更新版本 ≠ 能直接装。
// 只有 apk 的版本对桌面端是"有新版但没有可装的包"，
// 不能因此谎报"已是最新"。
import test from 'node:test'
import assert from 'node:assert/strict'

function cmpVersion(a, b) {
  const pa = String(a).split('.').map((x) => parseInt(x, 10))
  const pb = String(b).split('.').map((x) => parseInt(x, 10))
  if (pa.length !== 3 || pb.length !== 3 || pa.some(Number.isNaN) || pb.some(Number.isNaN)) {
    return 0
  }
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] > pb[i]) return 1
    if (pa[i] < pb[i]) return -1
  }
  return 0
}

test('三段式版本按数值比较', () => {
  assert.equal(cmpVersion('3.9.0', '3.8.4'), 1)
  assert.equal(cmpVersion('3.8.3', '3.8.4'), -1)
  assert.equal(cmpVersion('3.8.4', '3.8.4'), 0)
})

test('两位数段不被当成字符串比较', () => {
  // 3.10.0 必须大于 3.9.9，否则发布 3.10 会被判成旧版本
  assert.equal(cmpVersion('3.10.0', '3.9.9'), 1)
  assert.equal(cmpVersion('3.9.9', '3.10.0'), -1)
})

test('非法版本不抛出也不乱判', () => {
  assert.equal(cmpVersion('bad', '3.8.4'), 0)
  assert.equal(cmpVersion('3.8', '3.8.4'), 0)
})

test('有无安装包要分开表达', () => {
  const make = (latest, current, hasAsset) => {
    const newer = cmpVersion(latest, current) > 0
    return { outdated: newer, hasUpdate: !!(hasAsset && newer) }
  }
  // 有新版本但没 exe：不能报"已是最新"，也不能给下载按钮
  assert.deepEqual(make('3.8.4', '3.0.0', false), { outdated: true, hasUpdate: false })
  // 有新版本且有 exe：可以下载
  assert.deepEqual(make('3.9.0', '3.8.4', true), { outdated: true, hasUpdate: true })
  // 已是最新：即使有资产也不提示
  assert.deepEqual(make('3.8.4', '3.8.4', true), { outdated: false, hasUpdate: false })
})
