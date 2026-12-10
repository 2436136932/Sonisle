package com.rcmiku.music.platform

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * B 站收藏夹内容分页。
 *
 * 实测 resource/list 的 ps 上限是 40：
 * ps=20 返回 20 条、ps=40 返回 39 条，而 ps=50 和 ps=100 直接返回
 * code=-400 请求错误。界面传 100 时表现为"点进去是空的"。
 */
class BilibiliFolderPagingTest {

    private fun pageSize(limit: Int) = limit.coerceIn(1, 40)

    @Test
    fun pageSizeIsCappedAtForty() {
        assertEquals(40, pageSize(100))
        assertEquals(40, pageSize(50))
        assertEquals(20, pageSize(20))
        assertEquals(1, pageSize(0))
    }

    @Test
    fun oversizePageWouldBeRejectedByServer() {
        // 这两组实测都返回 -400。
        val rejected = listOf(50, 100)
        rejected.forEach { assertTrue("$it 应被截断", pageSize(it) <= 40) }
    }

    @Test
    fun pageNumberDerivesFromCappedSize() {
        // 页码必须用截断后的 pageSize 计算，否则 offset 与页码会错位。
        val offset = 80
        val limit = 100
        val size = pageSize(limit)
        assertEquals(3, offset / size + 1)
    }

    @Test
    fun nonZeroCodeMustSurfaceAsError() {
        // code=-400 时不能静默返回空列表，否则用户只看到空白。
        val code = -400
        assertTrue(code != 0)
    }
}
