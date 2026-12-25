package com.rcmiku.music.playback

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 播放队列窗口。
 *
 * 每条 MediaItem 都带完整歌曲 JSON；上千首整表进入播放器会拖慢主线程，
 * 旧版 Media3 或部分 ROM 还会触发 Binder 限制，所以只取当前曲目附近一段。
 */
class PlaybackQueueWindowTest {

    @Test
    fun smallQueueIsKeptWhole() {
        val window = queueWindow(total = 30, anchorIndex = 12)

        assertEquals(0, window.start)
        assertEquals(30, window.endExclusive)
        assertEquals(12, window.anchorOffset)
        assertTrue(window.endExclusive - window.start <= SAFE_PLAYER_QUEUE_SIZE)
    }

    @Test
    fun largeQueueKeepsAnchorInsideASafeWindow() {
        val window = queueWindow(total = 1200, anchorIndex = 900, maxSize = 100)

        assertEquals(100, window.endExclusive - window.start)
        assertTrue(window.start >= 0)
        assertTrue(window.endExclusive <= 1200)
        // 窗口默认让点击曲目居中：900 - 50 = 850 起，锚点位于窗口内第 50 首。
        assertEquals(50, window.anchorOffset)
        assertEquals(850, window.start)
        assertEquals(900, window.start + window.anchorOffset)
    }

    @Test
    fun anchorAtEdgesClampsWindow() {
        val first = queueWindow(total = 1200, anchorIndex = 0, maxSize = 100)
        assertEquals(0, first.start)
        assertEquals(100, first.endExclusive)
        assertEquals(0, first.anchorOffset)

        val last = queueWindow(total = 1200, anchorIndex = 1199, maxSize = 100)
        assertEquals(1100, last.start)
        assertEquals(1200, last.endExclusive)
        assertEquals(99, last.anchorOffset)
    }

    @Test
    fun outOfRangeAnchorIsCoerced() {
        assertEquals(0, queueWindow(total = 500, anchorIndex = -3).anchorOffset)
        val window = queueWindow(total = 500, anchorIndex = 9999)
        assertEquals(499, window.start + window.anchorOffset)
        assertTrue(window.endExclusive <= 500)
    }

    @Test
    fun emptyQueueDoesNotCrash() {
        val window = queueWindow(total = 0, anchorIndex = 0)
        assertEquals(0, window.start)
        assertEquals(0, window.endExclusive)
    }

    @Test
    fun defaultLimitKeepsQueueSmallEnoughForMainThreadBundling() {
        // 100 首带完整 JSON 的 MediaItem 仍远低于 Binder 体积限制，主线程打包也够快。
        assertTrue(SAFE_PLAYER_QUEUE_SIZE in 20..150)
    }
}
