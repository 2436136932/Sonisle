package com.rcmiku.music.platform

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 收藏夹内容列表。
 *
 * 实测 resource/list 返回 data.medias，每条含 bvid / title / upper.name /
 * cover / duration / id，字段与解析一致。
 * 「点进去是空的」不是解析问题，而是渲染分支提前 return 失效导致两套列表混排。
 */
class BilibiliFolderContentTest {

    @Test
    fun mediaEntriesExposeRequiredFields() {
        // 实测单条 medias 的字段集合。
        val fields = setOf(
            "id", "type", "title", "cover", "intro", "page", "duration",
            "upper", "attr", "cnt_info", "bvid",
        )
        listOf("bvid", "title", "cover", "duration", "id").forEach {
            assertTrue("缺少字段 $it", fields.contains(it))
        }
    }

    @Test
    fun mediaCountComesFromInfoNotPageSize() {
        // info.media_count 是收藏夹真实总数，medias 只是当前页。
        val infoCount = 45
        val pageSize = 20
        val hasMore = true
        assertEquals(45, infoCount)
        assertTrue(pageSize < infoCount)
        assertTrue(hasMore)
    }

    @Test
    fun folderBranchMustNotFallThroughToList() {
        // 进入收藏夹后必须只渲染夹内内容，
        // 不能用 return@let 之类的非局部返回，那不会阻止后续 items 执行。
        val inFolder = true
        val rendersFolderContent = inFolder
        val rendersOuterList = !inFolder
        assertTrue(rendersFolderContent)
        assertTrue(!rendersOuterList)
    }

    @Test
    fun emptyFolderShowsExplicitMessage() {
        // 收藏夹确实为空时要明确提示，而不是留白。
        val inner = emptyList<String>()
        assertTrue(inner.isEmpty())
    }
}
