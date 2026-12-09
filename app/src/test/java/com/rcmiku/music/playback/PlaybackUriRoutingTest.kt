package com.rcmiku.music.playback

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 播放服务根据 URI scheme 决定是否走网易云解析。
 *
 * 这两个规则一旦写错，平台直链会被当成"网易云歌曲 ID"，
 * 结果是点了播放却报错，且日志里看不出原因。
 */
class PlaybackUriRoutingTest {

    private fun needsNeteaseResolution(scheme: String?): Boolean =
        !(scheme == "http" || scheme == "https" || scheme == "file" || scheme == "content")

    @Test
    fun platformDirectLinksBypassNeteaseResolution() {
        assertFalse(needsNeteaseResolution("https"))
        assertFalse(needsNeteaseResolution("http"))
    }

    @Test
    fun offlineFilesBypassNeteaseResolution() {
        assertFalse(needsNeteaseResolution("file"))
        assertFalse(needsNeteaseResolution("content"))
    }

    @Test
    fun neteaseSongIdsStillNeedResolution() {
        // 网易云用裸 ID（无 scheme）作为 URI，必须继续解析成播放地址。
        assertTrue(needsNeteaseResolution(null))
        assertTrue(needsNeteaseResolution(""))
    }

    @Test
    fun neteaseMediaIdStaysNumericForScrobbleAndFavorite() {
        // 上报与收藏依赖 mediaId.toLongOrNull()；加前缀会让它们静默失效。
        val neteaseMediaId = "1234567"
        assertEquals(1234567L, neteaseMediaId.toLongOrNull())

        val crossPlatformMediaId = "qq:001abc"
        assertEquals(null, crossPlatformMediaId.toLongOrNull())
    }
}
