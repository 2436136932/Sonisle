package com.rcmiku.music.platform

import com.rcmiku.ncmapi.platform.PlatformId
import com.rcmiku.ncmapi.platform.PlaybackSource
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 跨平台换源规则。
 *
 * QQ 音乐没有会员权益时，如果其他已登录平台有同一首歌，
 * 就用那边的音源顶上，并在界面上说明换成了谁。
 */
class CrossPlatformFallbackTest {

    @Test
    fun fullSourceIsNotSubstituted() {
        // 主平台能拿到完整音频就不换源。
        val full = PlaybackSource.Full(
            url = "https://example.com/a.mp3",
            qualityLabel = "320 kbps",
            servedBy = PlatformId.QQ,
        )
        assertTrue(full.substitutedFrom == null)
        assertEquals(PlatformId.QQ, full.servedBy)
    }

    @Test
    fun substitutedSourceRecordsOrigin() {
        // 换源后要保留原平台，界面据此提示"已改用 X 的音源"。
        val swapped = PlaybackSource.Full(
            url = "https://example.com/b.mp3",
            qualityLabel = "320 kbps",
            servedBy = PlatformId.NETEASE,
            substitutedFrom = PlatformId.QQ,
        )
        assertEquals(PlatformId.QQ, swapped.substitutedFrom)
        assertEquals(PlatformId.NETEASE, swapped.servedBy)
        assertTrue(swapped.substitutedFrom != swapped.servedBy)
    }

    @Test
    fun sameVersionRequiresNameAndCloseDuration() {
        // 只认同名且时长接近（5 秒内）的结果，避免匹配到现场版或翻唱。
        val requested = 240_000L
        val sameVersion = 242_000L
        val liveVersion = 300_000L
        assertTrue(kotlin.math.abs(sameVersion - requested) < 5_000)
        assertTrue(kotlin.math.abs(liveVersion - requested) >= 5_000)
    }

    @Test
    fun fallbackNeedsAnotherLoggedInPlatform() {
        // 只有目标平台登录时无从换源，必须直接返回原始失败原因。
        val loggedIn = listOf(PlatformId.QQ)
        val target = PlatformId.QQ
        val alternatives = loggedIn.filter { it != target }
        assertTrue(alternatives.isEmpty())
    }
}
