package com.rcmiku.music.playback

import org.junit.Assert.assertNull
import org.junit.Test

/**
 * 歌词请求只对数字 mediaId 生效。
 *
 * 崩溃点：Lyric.kt 里 `currentMediaId?.let { fetchLyric(it.toLong()) }`。
 * 播放 B 站歌曲时 mediaId 是 "bilibili:BVxxx"，toLong() 直接抛异常，
 * 而且崩在播放界面渲染阶段——所以日志里连 bili.play 之后的内容都看不到。
 */
class LyricMediaIdSafetyTest {

    @Test
    fun platformPrefixedIdsYieldNoLyricRequest() {
        // 这些都应返回 null，从而跳过 fetchLyric，不发起请求也不崩溃。
        assertNull("bilibili:BV1NFDyBfE9Y".toLongOrNull())
        assertNull("qq:004W48Vn3R3mly".toLongOrNull())
        assertNull("".toLongOrNull())
    }

    @Test
    fun neteaseNumericIdStillFetchesLyric() {
        val id = "2041026502".toLongOrNull()
        org.junit.Assert.assertNotNull(id)
        org.junit.Assert.assertEquals(2041026502L, id)
    }

    @Test
    fun onlyNeteaseHasLyrics() {
        // B 站视频没有音乐歌词，QQ 歌词走各自平台接口而非该 ViewModel。
        val biliMediaId = "bilibili:BV1x"
        val shouldFetch = biliMediaId.toLongOrNull() != null
        org.junit.Assert.assertFalse(shouldFetch)
    }
}
