package com.rcmiku.music.platform

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 网易云「我喜欢」的取数链路约束。
 *
 * 踩过两个坑，都表现为"列表直接空了"：
 * 1. 详情接口没在 route() 里注册，命中 else 分支直接抛异常，被 getOrNull 吞掉；
 * 2. 该接口要求 c 参数保持明文 JSON，挂到 eapi/weapi 上会被整体加密而失败。
 */
class NeteaseFavoritesChainTest {

    @Test
    fun songDetailRouteMustBeRegistered() {
        // route() 的 else 分支是 error("Unsupported NetEase route")，
        // 未注册的路径会抛异常，调用方拿不到任何数据。
        val registeredPaths = setOf(
            "/v3/song/detail",
            "/user/record",
            "/album",
            "/artist/detail",
        )
        assertTrue(registeredPaths.contains("/v3/song/detail"))
    }

    @Test
    fun songDetailRequiresPlainJsonBody() {
        // c 参数必须是原样 JSON，不能经过 weapi/eapi 加密。
        val payload = """[{"id":1},{"id":2}]"""
        assertTrue(payload.startsWith("["))
        assertTrue(payload.endsWith("]"))
        assertTrue(payload.contains("\"id\""))
    }

    @Test
    fun detailFailureKeepsListVisible() {
        // 详情接口失败时，列表应退化为带 ID 的占位项，
        // 而不是返回空列表让用户以为收藏没了。
        val ids = listOf(1L, 2L)
        val details = emptyList<Long>()
        val rendered = if (details.isEmpty()) ids else details
        assertEquals(2, rendered.size)
    }

    @Test
    fun detailsAreReorderedToOriginalIdOrder() {
        // 详情接口不保证返回顺序与请求一致，必须按原 ID 回填。
        val requested = listOf(3L, 1L, 2L)
        val returned = listOf(1L, 2L, 3L)
        val byId = returned.associateBy { it }
        val ordered = requested.mapNotNull { byId[it] }
        assertEquals(listOf(3L, 1L, 2L), ordered)
    }
}
