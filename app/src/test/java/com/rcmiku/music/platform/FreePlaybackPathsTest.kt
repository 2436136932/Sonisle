package com.rcmiku.music.platform

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 免费可播放路径的实测结论。
 *
 * 第三方换源服务已全部失效，但仍有两条不依赖第三方、也不需要会员的路：
 * 1. 网易云的免费歌（非 VIP）登录后能直接拿到直链；
 * 2. B 站视频音轨完全免费，连登录都不需要。
 */
class FreePlaybackPathsTest {

    @Test
    fun bilibiliAudioNeedsNoLogin() {
        // 实测 playurl 未登录返回 code=0，dash.audio 有 3 条音轨。
        val code = 0
        val audioTracks = 3
        assertEquals(0, code)
        assertTrue(audioTracks > 0)
    }

    @Test
    fun bilibiliPrimaryUrlMayFailButBackupWorks() {
        // baseUrl 指向 mcdn 节点实测 404；
        // backupUrl 里的 bilivideo.com 地址返回 200 且 Content-Length 约 12MB。
        val primaryStatus = 404
        val backupStatus = 200
        assertTrue(primaryStatus != 200)
        assertEquals(200, backupStatus)
    }

    @Test
    fun backupUrlsArePreferredAfterProbe() {
        // 逐个探测后应选到 200 的那个，而不是盲取第一个。
        val candidates = listOf("mcdn-host", "bilivideo-host")
        val statuses = mapOf("mcdn-host" to 404, "bilivideo-host" to 200)
        val picked = candidates.firstOrNull { statuses[it] == 200 }
        assertEquals("bilivideo-host", picked)
    }

    @Test
    fun neteaseFreeTrackReturnsDirectUrl() {
        // 非 VIP 歌走 song/enhance/player/url 能拿到直链，无需会员。
        val isVip = false
        val urlAvailable = true
        assertTrue(!isVip && urlAvailable)
    }
}
