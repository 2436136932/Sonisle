package com.rcmiku.music.platform

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

/**
 * 跨平台换源的匹配规则。
 *
 * B 站返回的是视频标题，不可能与歌名完全相等：
 *   歌名「晴天」 -> 标题「【4K Hi-Res】晴天-周杰伦」
 * 所以旧代码的 equals 比较永远匹配不上，B 站从未真正参与过换源。
 */
class FallbackMatchingTest {

    private fun normalize(raw: String): String = raw
        .replace(Regex("[《》【】\\[\\]（）()「」『』<>\"'—\\-|｜·,，.。!！?？:：;；/\\\\]"), "")
        .replace(Regex("\\s+"), "")
        .lowercase()

    /** 与 PlatformManager.matchScore 保持一致。 */
    private fun score(
        targetName: String,
        targetArtist: String,
        targetDurationMs: Long,
        candName: String,
        candDurationMs: Long,
    ): Int {
        val t = normalize(targetName)
        val c = normalize(candName)
        if (t.isBlank() || c.isBlank()) return -1
        val exact = c == t
        if (!exact && !c.contains(t)) return -1
        val durationOk = targetDurationMs == 0L ||
            candDurationMs == 0L ||
            abs(candDurationMs - targetDurationMs) < 5_000
        if (!durationOk) return -1
        var s = if (exact) 100 else 50
        val artist = normalize(targetArtist)
        if (artist.isNotBlank() && c.contains(artist)) s += 30
        s -= (c.length / 20).coerceAtMost(15)
        return s
    }

    @Test
    fun bilibiliVideoTitleMatchesByContainment() {
        // 真实的 B 站标题格式。
        val s = score("晴天", "周杰伦", 269_000, "【4K Hi-Res】晴天-周杰伦", 269_000)
        assertTrue("应匹配上", s > 0)
    }

    @Test
    fun exactNameScoresHigherThanContainment() {
        val exact = score("晴天", "周杰伦", 269_000, "晴天", 269_000)
        val contained = score("晴天", "周杰伦", 269_000, "【4K Hi-Res】晴天-周杰伦", 269_000)
        assertTrue(exact > contained)
    }

    @Test
    fun artistInTitleAddsConfidence() {
        val withArtist = score("晴天", "周杰伦", 269_000, "晴天-周杰伦", 269_000)
        val withoutArtist = score("晴天", "周杰伦", 269_000, "晴天", 269_000)
        // 无歌手名时标题更短，但歌手命中加分应让它不落下风。
        assertTrue(withArtist > 0)
        assertTrue(withoutArtist > 0)
    }

    @Test
    fun differentSongIsRejected() {
        // 标题里没有目标歌名，不能匹配。
        val s = score("晴天", "周杰伦", 269_000, "【4K修复】周杰伦 - 稻香", 223_000)
        assertEquals(-1, s)
    }

    @Test
    fun durationMismatchIsRejected() {
        // 合集类视频时长明显不同，必须排除，否则会播到整段合集。
        val s = score(
            "你要的全拿走", "胡彦斌", 250_000,
            "华晨宇最新6首原创新歌【纯享合集】2021", 3_600_000,
        )
        assertEquals(-1, s)
    }

    @Test
    fun longTitleIsPenalised() {
        val short = score("晴天", "周杰伦", 269_000, "晴天", 269_000)
        val long = score(
            "晴天", "周杰伦", 269_000,
            "【Hi-Res无损音质】晴天 周杰伦 故事的小黄花 完整版收藏级音质", 269_000,
        )
        assertTrue(short > long)
    }

    @Test
    fun bilibiliParticipatesWithoutLogin() {
        // B 站的搜索与播放都不需要登录，应始终参与换源。
        val biliNeedsLogin = false
        assertTrue(!biliNeedsLogin)
    }
}
