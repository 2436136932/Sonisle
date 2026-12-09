package com.rcmiku.music.platform

import com.rcmiku.ncmapi.platform.PlatformId
import com.rcmiku.ncmapi.platform.PlatformTrack
import com.rcmiku.ncmapi.platform.PlaybackSource
import com.rcmiku.ncmapi.platform.UnavailableReason
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PlatformModelTest {

    @Test
    fun stableKeySeparatesSameNumericIdAcrossPlatforms() {
        // 网易云和 QQ 都用数字 ID，跨平台收藏与缓存必须能区分。
        val netease = PlatformTrack(PlatformId.NETEASE, "123", "歌", "歌手")
        val qq = PlatformTrack(PlatformId.QQ, "123", "歌", "歌手")
        assertNotEquals(netease.stableKey, qq.stableKey)
        assertEquals("netease:123", netease.stableKey)
        assertEquals("qq:123", qq.stableKey)
    }

    @Test
    fun platformLookupIsStableForPersistence() {
        PlatformId.entries.forEach { platform ->
            assertEquals(platform, PlatformId.fromKey(platform.key))
        }
        assertEquals(null, PlatformId.fromKey("unknown"))
        assertEquals(null, PlatformId.fromKey(null))
    }

    @Test
    fun subtitleFallsBackWhenArtistMissing() {
        val track = PlatformTrack(PlatformId.MIGU, "1", "歌名", "", "")
        assertEquals("未知歌手", track.displaySubtitle)
    }

    @Test
    fun subtitleIncludesAlbumWhenPresent() {
        val track = PlatformTrack(PlatformId.BILIBILI, "BV1", "视频", "UP主", "专辑")
        assertTrue(track.displaySubtitle.contains("UP主"))
        assertTrue(track.displaySubtitle.contains("专辑"))
    }

    @Test
    fun fullPlaybackKeepsServingPlatform() {
        // 跨平台回退时，servedBy 必须是被真正使用的平台，而不是原始请求的平台。
        val source = PlaybackSource.Full(
            url = "https://example.invalid/a.mp3",
            qualityLabel = "320 kbps",
            servedBy = PlatformId.QQ,
        )
        assertEquals(PlatformId.QQ, source.servedBy)
    }

    @Test
    fun trialIsDistinctFromFull() {
        val trial: PlaybackSource = PlaybackSource.Trial("u", "标准", 30, PlatformId.NETEASE)
        assertTrue(trial is PlaybackSource.Trial)
        assertFalse(trial is PlaybackSource.Full)
    }

    @Test
    fun unavailableCarriesReason() {
        val unavailable = PlaybackSource.Unavailable(
            reason = UnavailableReason.VIP_REQUIRED,
            message = "需要会员",
            platform = PlatformId.QQ,
        )
        assertEquals(UnavailableReason.VIP_REQUIRED, unavailable.reason)
        assertEquals(PlatformId.QQ, unavailable.platform)
    }
}
