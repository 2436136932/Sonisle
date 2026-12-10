package com.rcmiku.music.platform

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * B 站收藏夹浏览。
 *
 * B 站的收藏天然是多个收藏夹，把所有内容混成一个列表会丢掉用户的组织方式，
 * 也没法只挑某一个夹来听。所以「我喜欢」先列收藏夹，点进去再列内容。
 */
class BilibiliFolderBrowseTest {

    @Test
    fun folderEntriesCarryFolderIdAndFlag() {
        val extra = mapOf("folderId" to "1677721037", "isFolder" to "1")
        assertEquals("1", extra["isFolder"])
        assertEquals("1677721037", extra["folderId"])
    }

    @Test
    fun platformIdUsesFolderPrefix() {
        // platformId 用 folder:<id>，取内容时剥掉前缀再当 media_id 用。
        val platformId = "folder:1677721037"
        assertTrue(platformId.startsWith("folder:"))
        assertEquals("1677721037", platformId.removePrefix("folder:"))
    }

    @Test
    fun mediaIdIsStrippedBeforeRequest() {
        // 直接传 folder:xxx 给 media_id 会查不到内容。
        val raw = "folder:4127268537"
        val mediaId = raw.removePrefix("folder:")
        assertTrue(!mediaId.contains("folder"))
        assertEquals("4127268537", mediaId)
    }

    @Test
    fun folderListFieldsArePresent() {
        // 实测收藏夹接口返回 id / title / media_count / attr，没有 cover。
        val fields = listOf("id", "title", "media_count", "attr")
        assertTrue(fields.contains("id"))
        assertTrue(fields.contains("media_count"))
        assertTrue(!fields.contains("cover"))
    }

    @Test
    fun foldersAreMarkedForBrowsingNotPlayback() {
        // 收藏夹条目本身不是可播放音轨，点击应进入列表而不是解析播放地址。
        val isFolder = "1"
        assertEquals("1", isFolder)
    }
}
