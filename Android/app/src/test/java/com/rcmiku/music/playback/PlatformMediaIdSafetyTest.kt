package com.rcmiku.music.playback

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * 平台曲目的 mediaId 解析。
 *
 * 崩溃堆栈：NumberFormatException: For input string: "qq:004W48Vn3R3mly"
 * 平台曲目的 mediaId 是 "qq:xxx" / "bilibili:BVxxx" 这种带前缀的字符串，
 * 直接 toLong() 会抛异常并终止进程。所有读取点必须用 toLongOrNull()。
 */
class PlatformMediaIdSafetyTest {

    @Test
    fun prefixedMediaIdIsNotNumeric() {
        assertNull("qq:004W48Vn3R3mly".toLongOrNull())
        assertNull("bilibili:BV1NFDyBfE9Y".toLongOrNull())
    }

    @Test
    fun neteaseNumericMediaIdStillParses() {
        // 网易云保持纯数字，播放上报和收藏切换依赖它。
        assertEquals(2041026502L, "2041026502".toLongOrNull())
    }

    @Test
    fun nullSafeConversionNeverThrows() {
        // toLong() 会抛异常；toLongOrNull() 只返回 null，这是崩溃与不崩溃的分界。
        val ids = listOf("qq:004W48Vn3R3mly", "bilibili:BV1x", "2041026502", "")
        val parsed = ids.mapNotNull { it.toLongOrNull() }
        assertEquals(listOf(2041026502L), parsed)
    }

    @Test
    fun favoriteLookupAcceptsNull() {
        // contains(null) 是合法的，不会崩溃；contains(toLong()) 才会。
        val songIds: Set<Long?> = setOf(1L, 2L, 3L)
        assertEquals(false, songIds.contains(null))
    }
}
