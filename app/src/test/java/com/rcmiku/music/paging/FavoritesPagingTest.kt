package com.rcmiku.music.paging

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 「我喜欢」与收藏夹的分页续载。
 *
 * 旧实现固定 `favorites(platform, 0, 50)`，收藏超过 50 首后
 * 后面的歌永远看不到，也没有任何提示。
 */
class FavoritesPagingTest {

    private val favoritePage = 50
    private val folderPage = 40

    /** 模拟续页后的结束判定。 */
    private fun append(
        current: List<Int>,
        more: List<Int>,
        pageSize: Int,
    ): Pair<List<Int>, Boolean> {
        val before = current.size
        val merged = current + more.filter { it !in current }
        // 不足一页，或一条新的都没有，说明到底了。
        val end = more.size < pageSize || merged.size == before
        return merged to end
    }

    @Test
    fun fullPageMeansThereMayBeMore() {
        val (list, end) = append(emptyList(), (1..50).toList(), favoritePage)
        assertEquals(50, list.size)
        assertFalse(end)
    }

    @Test
    fun shortPageEndsPaging() {
        val (list, end) = append((1..50).toList(), (51..80).toList(), favoritePage)
        assertEquals(80, list.size)
        assertTrue(end)
    }

    @Test
    fun emptyPageEndsPaging() {
        val (list, end) = append((1..50).toList(), emptyList(), favoritePage)
        assertEquals(50, list.size)
        assertTrue(end)
    }

    @Test
    fun duplicatePageEndsPagingInsteadOfLooping() {
        // 接口重复返回同一页时必须停止，否则会无限续页。
        val current = (1..50).toList()
        val (list, end) = append(current, (1..50).toList(), favoritePage)
        assertEquals(50, list.size)
        assertTrue(end)
    }

    @Test
    fun threeHundredFavoritesAreAllReachable() {
        // 300 首收藏应能分 6 页全部取到。
        var list = emptyList<Int>()
        var end = false
        var guard = 0
        while (!end && guard < 100) {
            val offset = list.size
            val more = (offset + 1..minOf(offset + favoritePage, 300)).toList()
            val r = append(list, more, favoritePage)
            list = r.first
            end = r.second
            guard++
        }
        assertEquals(300, list.size)
        assertTrue(end)
    }

    @Test
    fun folderUsesItsOwnPageSize() {
        // B 站收藏夹单页上限 40，超过会报 -400。
        val (list, end) = append(emptyList(), (1..40).toList(), folderPage)
        assertEquals(40, list.size)
        assertFalse(end)
    }

    @Test
    fun folderBeyondOnePageContinues() {
        var list = emptyList<Int>()
        var end = false
        var guard = 0
        while (!end && guard < 100) {
            val offset = list.size
            val more = (offset + 1..minOf(offset + folderPage, 120)).toList()
            val r = append(list, more, folderPage)
            list = r.first
            end = r.second
            guard++
        }
        assertEquals(120, list.size)
        assertTrue(end)
    }
}
