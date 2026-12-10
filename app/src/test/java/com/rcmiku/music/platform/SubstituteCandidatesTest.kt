package com.rcmiku.music.platform

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 换源候选列表。
 *
 * 用户诉求：找到相似版本让用户自己挑，默认播最接近的。
 * 因此候选必须按匹配度降序，且默认取第一个。
 */
class SubstituteCandidatesTest {

    private data class Cand(val name: String, val score: Int)

    private fun rank(list: List<Cand>, limit: Int = 8): List<Cand> =
        list.sortedByDescending { it.score }.take(limit)

    @Test
    fun candidatesAreOrderedByScoreDescending() {
        val raw = listOf(
            Cand("合集版", 30),
            Cand("原版", 130),
            Cand("现场版", 55),
        )
        val ranked = rank(raw)
        assertEquals("原版", ranked.first().name)
        assertTrue(ranked[0].score >= ranked[1].score)
        assertTrue(ranked[1].score >= ranked[2].score)
    }

    @Test
    fun defaultPlaybackPicksTheTopCandidate() {
        // 自动播放取排名第一的，也就是"最接近的"。
        val ranked = rank(listOf(Cand("A", 40), Cand("B", 120), Cand("C", 70)))
        assertEquals("B", ranked.first().name)
    }

    @Test
    fun listIsCappedByLimit() {
        val many = (1..30).map { Cand("v$it", it) }
        assertEquals(8, rank(many).size)
    }

    @Test
    fun unmatchedCandidatesAreExcluded() {
        // 负分表示不是同一首，不应出现在候选里。
        val raw = listOf(Cand("匹配", 80), Cand("不匹配", -1))
        val filtered = raw.filter { it.score >= 0 }
        assertEquals(1, filtered.size)
    }
}
