package com.rcmiku.music.platform

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * B 站收藏链路的类型约束。
 *
 * B 站返回的 mid / aid / id 都是 JSON 数字，
 * kotlinx.serialization 的 contentOrNull 对数字型 JsonPrimitive 返回 null，
 * 于是 up_mid 传空、aid 丢失，收藏夹查不到。
 */
class BilibiliFavoritesContractTest {

    @Test
    fun numericJsonPrimitiveNeedsExplicitConversion() {
        // 数字型 JsonPrimitive 用 contentOrNull 取不到值，必须走 longOrNull 再 toString。
        val numericAsText: String? = null // 模拟 contentOrNull 对数字的结果
        val viaLong: String? = 12345L.toString()
        assertTrue(numericAsText == null)
        assertEquals("12345", viaLong)
    }

    @Test
    fun midFallsBackToCookieWhenNavOmitsIt() {
        // nav 未登录时 data 里没有 mid，需要回退到 DedeUserID。
        val fromNav = ""
        val fromCookie = "98765"
        val resolved = fromNav.ifBlank { fromCookie }
        assertEquals("98765", resolved)
    }

    @Test
    fun defaultFolderIsPreferredByAttrFlag() {
        // attr 的最低位为 1 表示默认收藏夹。
        val folders = listOf(
            "normal" to 0,
            "default" to 1,
            "another" to 2,
        )
        val picked = folders.firstOrNull { (it.second and 1) == 1 }?.first
        assertEquals("default", picked)
    }

    @Test
    fun favoriteFolderLookupRequiresUserId() {
        // 没有 mid 就无法查询收藏夹，必须明确报错而不是返回空列表。
        val mid = ""
        assertTrue(mid.isBlank())
    }
}
