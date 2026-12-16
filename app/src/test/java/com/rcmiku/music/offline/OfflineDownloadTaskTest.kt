package com.rcmiku.music.offline

import com.rcmiku.ncmapi.platform.PlatformId
import com.rcmiku.ncmapi.platform.PlatformTrack
import com.rcmiku.ncmapi.utils.json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test

class OfflineDownloadTaskTest {

    @Test
    fun roundTripsTrackFieldsThroughJson() {
        val track = PlatformTrack(
            platform = PlatformId.QQ,
            platformId = "001abc",
            name = "晴天",
            artists = "周杰伦",
            album = "叶惠美",
            albumId = "42",
            coverUrl = "https://example.invalid/cover.jpg",
            durationMs = 269_000,
            isVip = true,
            extra = mapOf("mid" to "001abc"),
        )
        val encoded = json.encodeToString(OfflineDownloadTask.serializer(), track.toDownloadTask())
        val decoded = json.decodeFromString(OfflineDownloadTask.serializer(), encoded)
        val restored = decoded.toTrack()
        assertNotNull(restored)
        assertEquals(track.platform, restored!!.platform)
        assertEquals(track.platformId, restored.platformId)
        assertEquals(track.name, restored.name)
        assertEquals(track.artists, restored.artists)
        assertEquals(track.durationMs, restored.durationMs)
        assertEquals(track.isVip, restored.isVip)
        assertEquals(track.extra, restored.extra)
        assertEquals("qq:001abc", decoded.key)
    }

    @Test
    fun unknownPlatformReturnsNullTrack() {
        val task = OfflineDownloadTask(
            platformKey = "unknown",
            platformId = "1",
            name = "n",
            artists = "a",
        )
        assertEquals(null, task.toTrack())
    }
}
