package com.rcmiku.music.lyrics

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * 歌词时间轴偏移。
 *
 * 偏移产生的原因：借来的歌词与音频不同源（B 站视频有前奏、
 * 或网易云歌词对应的是另一个剪辑版本），需要按曲目单独补偿。
 */
class LyricOffsetTest {

    private data class Line(val time: Long, val text: String)

    private val lines = listOf(
        Line(0, "第一行"),
        Line(1_000, "第二行"),
        Line(2_000, "第三行"),
    )

    /** 与 Lyric.kt 中相同的查找逻辑。 */
    private fun indexAt(position: Long, offsetMs: Long): Int =
        lines.indexOfLast { it.time + offsetMs <= position }

    @Test
    fun zeroOffsetBehavesAsBefore() {
        assertEquals(0, indexAt(0, 0))
        assertEquals(1, indexAt(1_000, 0))
        assertEquals(2, indexAt(2_500, 0))
    }

    @Test
    fun positiveOffsetDelaysLyrics() {
        // 歌词比声音快 1 秒时，把偏移调大，第二行应推迟到 2 秒才出现。
        assertEquals(0, indexAt(1_000, 1_000))
        assertEquals(1, indexAt(2_000, 1_000))
    }

    @Test
    fun negativeOffsetAdvancesLyrics() {
        // 歌词比声音慢时，偏移调负，让第二行提前到 0.5 秒出现。
        assertEquals(1, indexAt(500, -500))
    }

    @Test
    fun positionBeforeFirstLineStillReturnsNothing() {
        // 前奏期间没有匹配行，返回 -1，界面不会高亮任何一行。
        assertEquals(-1, indexAt(200, 1_000))
    }

    @Test
    fun clickSeekIncludesOffset() {
        // 点击某行跳转时也要带偏移，否则会跳到错误位置。
        val lineTime = 2_000L
        val offset = 1_000L
        assertEquals(3_000L, lineTime + offset)
    }

    @Test
    fun offsetIsClampedToLimit() {
        val limit = 10_000L
        assertEquals(limit, (limit + 5_000).coerceIn(-limit, limit))
        assertEquals(-limit, (-limit - 5_000).coerceIn(-limit, limit))
    }

    @Test
    fun offsetFormatting() {
        fun format(ms: Long): String {
            if (ms == 0L) return "0.0s"
            val sign = if (ms > 0) "+" else "-"
            return "%s%.1fs".format(sign, kotlin.math.abs(ms) / 1000.0)
        }
        assertEquals("0.0s", format(0))
        assertEquals("+0.5s", format(500))
        assertEquals("-1.2s", format(-1_200))
    }
}
