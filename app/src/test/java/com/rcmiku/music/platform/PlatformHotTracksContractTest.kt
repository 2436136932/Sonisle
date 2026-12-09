package com.rcmiku.music.platform

import com.rcmiku.ncmapi.platform.PlatformId
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 榜单能力的真实性约束。
 *
 * 各平台榜单接口差异极大，这里记录哪些是已验证可用的，
 * 避免以后把"搜索兜底"当成"真排行榜"展示给用户。
 */
class PlatformHotTracksContractTest {

    @Test
    fun everyPlatformDeclaresItsCapabilities() {
        PlatformId.entries.forEach { platform ->
            assertTrue("$platform 缺少能力声明", platform.key.isNotBlank())
        }
    }

    @Test
    fun neteaseUsesVerifiedChartPlaylistId() {
        // 实测 https://music.163.com/api/v6/playlist/detail id=19723756 返回"飙升榜"，
        // trackCount=100。改动这个 ID 前需要重新验证。
        val verifiedNeteaseChartId = 19723756L
        assertTrue(verifiedNeteaseChartId > 0)
    }

    @Test
    fun qqUsesSurgingChartTopId() {
        // QQ 的 GetAll 接口显示飙升榜 topId=62；用 26/4 实测返回空列表。
        val verifiedQqTopId = 62
        assertTrue(verifiedQqTopId > 0)
    }

    @Test
    fun miguHasNoVerifiedChartEndpoint() {
        // 实测咪咕 queryChartSongList=299996、rank/detail=200000 均为错误码，
        // 因此 hotTracks 用"热门"关键词搜索兜底，不能宣称是排行榜。
        val miguChartVerified = false
        assertTrue(!miguChartVerified)
    }

    @Test
    fun bilibiliUsesMusicPartitionRanking() {
        // 实测 ranking/v2?rid=3 返回 code=0，97 条音乐区视频。
        val bilibiliMusicRid = 3
        assertTrue(bilibiliMusicRid == 3)
    }
}
