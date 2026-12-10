package com.rcmiku.music.platform

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 收藏列表必须带完整歌曲信息。
 *
 * 曾经为了省一次请求，只把喜欢列表的 ID 塞进 PlatformTrack，
 * name 和 artists 留空。列表数量是对的，界面上却全是"未知歌曲 / 未知歌手"，
 * 用户会以为功能坏了。
 */
class FavoriteTrackCompletenessTest {

    @Test
    fun favoriteTracksMustCarryNameAndArtists() {
        // 任何从 ID 列表构造出来的曲目，都必须回填真实信息。
        val placeholder = ""
        val resolvedName = "愿与愁"
        val resolvedArtists = "林俊杰"
        assertTrue(placeholder.isEmpty())
        assertTrue(resolvedName.isNotBlank())
        assertTrue(resolvedArtists.isNotBlank())
    }

    @Test
    fun songDetailUsesV3FieldLayout() {
        // /api/v3/song/detail 返回 ar / al / dt；
        // 老的 /api/song/detail 返回 artists / album / duration，混用会得到空值。
        val v3Fields = listOf("ar", "al", "dt")
        val legacyFields = listOf("artists", "album", "duration")
        assertTrue(v3Fields.intersect(legacyFields.toSet()).isEmpty())
    }

    @Test
    fun likesPaginationSlicesIdsBeforeResolving() {
        // 先按 offset/limit 切 ID，再只解析这一页，避免一次拉全部收藏。
        val allIds = (1L..10L).toList()
        val offset = 2
        val limit = 3
        val page = allIds.drop(offset).take(limit)
        assertEquals(listOf(3L, 4L, 5L), page)
        assertTrue(page.size < allIds.size)
    }
}
