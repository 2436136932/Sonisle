// 歌曲操作的规则：分享链接与"加入歌单"的适用范围。
//
// 歌单属于网易云账号，QQ 与 B 站的曲目没有对应歌单体系，
// 只能如实拒绝，不能假装成功。
import test from 'node:test'
import assert from 'node:assert/strict'

function shareUrlFor(song) {
  if (!song || !song.id) return ''
  const platform = song.platform || 'netease'
  if (platform === 'qq') return 'https://y.qq.com/n/ryqq/songDetail/' + song.id
  if (platform === 'bilibili') return 'https://www.bilibili.com/video/' + song.id
  return 'https://music.163.com/song?id=' + song.id
}

function canAddToPlaylist(song) {
  if (!song || !song.id) return false
  return (song.platform || 'netease') === 'netease'
}

test('分享链接按平台生成', () => {
  assert.equal(shareUrlFor({ id: 123, platform: 'netease' }), 'https://music.163.com/song?id=123')
  assert.equal(shareUrlFor({ id: '004abc', platform: 'qq' }), 'https://y.qq.com/n/ryqq/songDetail/004abc')
  assert.equal(shareUrlFor({ id: 'BV1xx', platform: 'bilibili' }), 'https://www.bilibili.com/video/BV1xx')
})

test('缺 id 时不给链接', () => {
  assert.equal(shareUrlFor(null), '')
  assert.equal(shareUrlFor({}), '')
  assert.equal(shareUrlFor({ name: '无 id' }), '')
})

test('缺 platform 字段时按网易云处理', () => {
  // 网易云的曲目历史上不带 platform 字段，不能因此生成空链接。
  assert.equal(shareUrlFor({ id: 9 }), 'https://music.163.com/song?id=9')
})

test('只有网易云歌曲能加入歌单', () => {
  assert.equal(canAddToPlaylist({ id: 1, platform: 'netease' }), true)
  assert.equal(canAddToPlaylist({ id: 1 }), true)
  assert.equal(canAddToPlaylist({ id: 'x', platform: 'qq' }), false)
  assert.equal(canAddToPlaylist({ id: 'x', platform: 'bilibili' }), false)
})

test('没有歌曲时不声称能加入', () => {
  assert.equal(canAddToPlaylist(null), false)
  assert.equal(canAddToPlaylist({}), false)
})
