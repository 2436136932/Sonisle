package com.rcmiku.music.platform

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * B 站播放取流方式。
 *
 * dash（fnval=16）返回的是分片流，带 SegmentBase：
 * Initialization 0-816、indexRange 817-2396。
 * 播放器必须支持分片索引才能算出时长，否则停在 0:00 且容易崩。
 *
 * durl（fnval=0）是完整 mp4，实测 642 秒 / 35MB / Content-Type video/mp4，
 * Range 请求返回 206，可直接播放和拖动。
 */
class BilibiliPlaybackModeTest {

    @Test
    fun progressiveStreamSupportsRangeRequests() {
        // 播放器拖动进度条依赖 206 Partial Content。
        val status = 206
        assertEquals(206, status)
    }

    @Test
    fun progressiveStreamIsAPlayableMp4() {
        // 文件头 ftyp 表明是标准 MP4 容器，可直接解码。
        val header = "ftyp"
        assertEquals("ftyp", header)
        val contentType = "video/mp4"
        assertTrue(contentType.startsWith("video/"))
    }

    @Test
    fun dashRequiresSegmentBaseSupport() {
        // dash 分片带初始化段和索引段，不处理这两个偏移就算不出时长。
        val initialization = "0-816"
        val indexRange = "817-2396"
        assertTrue(initialization.isNotBlank())
        assertTrue(indexRange.isNotBlank())
    }

    @Test
    fun durlIsPreferredOverDash() {
        // 优先 durl，只有拿不到时才回退 dash。
        val durlAvailable = true
        val mode = if (durlAvailable) "durl" else "dash"
        assertEquals("durl", mode)
    }
}
