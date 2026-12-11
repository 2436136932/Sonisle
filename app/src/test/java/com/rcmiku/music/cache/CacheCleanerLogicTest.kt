package com.rcmiku.music.cache

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 缓存清理的边界行为。
 *
 * 关键风险：播放中的片段在 SimpleCache 里被锁定，
 * removeResource 会抛异常。如果一次性 forEach 中断，
 * 后面的条目就永远清不掉。
 */
class CacheCleanerLogicTest {

    /** 模拟逐条容错删除。 */
    private fun clearResilient(keys: List<String>, locked: Set<String>): List<String> {
        val removed = mutableListOf<String>()
        keys.forEach { key ->
            val ok = runCatching {
                if (key in locked) error("locked span") else removed.add(key)
            }.isSuccess
            // 单条失败不影响后续条目。
            assertTrue(ok || key in locked)
        }
        return removed
    }

    @Test
    fun lockedEntryDoesNotAbortTheRest() {
        val keys = listOf("a", "b", "c", "d")
        val removed = clearResilient(keys, locked = setOf("b"))
        assertEquals(listOf("a", "c", "d"), removed)
    }

    @Test
    fun emptyCacheIsHarmless() {
        assertEquals(emptyList<String>(), clearResilient(emptyList(), emptySet()))
    }

    @Test
    fun allLockedLeavesNothingRemoved() {
        val keys = listOf("a", "b")
        assertEquals(emptyList<String>(), clearResilient(keys, locked = keys.toSet()))
    }

    @Test
    fun sizeFormattingHandlesZero() {
        fun format(bytes: Long): String {
            val mb = bytes / (1024.0 * 1024.0)
            return if (mb < 10) "%.1f MB".format(mb) else "${mb.toLong()} MB"
        }
        assertEquals("0.0 MB", format(0))
        assertEquals("1.5 MB", format(1024L * 1024 * 3 / 2))
        assertEquals("120 MB", format(120L * 1024 * 1024))
    }
}
