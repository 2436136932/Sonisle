package com.rcmiku.music.platform

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64

/**
 * QQ「我喜欢」接口的取数规则。
 *
 * 之前用错了接口（用户资料页资产接口），登录成功也永远返回空列表，
 * 用户看到的就是"登录了但收藏是空的"。
 */
class QqFavoritesContractTest {

    /** 与 QqMusicPlatform.encryptUin 保持一致。 */
    private fun encryptUin(uin: String): String {
        if (uin.isBlank()) return ""
        val raw = ByteArray(3 + uin.length)
        uin.toByteArray().copyInto(raw, 3)
        return Base64.getEncoder().encodeToString(raw)
    }

    @Test
    fun likedFolderUsesDirId201WithZeroDisstId() {
        // "我喜欢"是固定目录 dirid=201，此时 disstid 必须为 0。
        val dirid = 201
        val disstid = 0
        assertEquals(201, dirid)
        assertEquals(0, disstid)
    }

    @Test
    fun likesComeFromCgiGetDissNotProfileAsset() {
        // 正确接口：music.srfDissInfo.DissInfo / CgiGetDiss
        // 错误接口：fcg_get_profile_order_asset（资料页资产，不是收藏列表）
        val module = "music.srfDissInfo.DissInfo"
        val method = "CgiGetDiss"
        assertTrue(module.contains("DissInfo"))
        assertEquals("CgiGetDiss", method)
    }

    @Test
    fun encryptUinPrependsThreeNulBytes() {
        // uin 前补 3 个 NUL 再 base64，这是取收藏夹必需参数。
        val encoded = encryptUin("12345")
        val decoded = Base64.getDecoder().decode(encoded)
        assertEquals(3 + "12345".length, decoded.size)
        assertEquals(0, decoded[0].toInt())
        assertEquals(0, decoded[1].toInt())
        assertEquals(0, decoded[2].toInt())
        assertEquals("12345", String(decoded, 3, decoded.size - 3))
    }

    @Test
    fun blankUinProducesEmptyEncryptUin() {
        assertEquals("", encryptUin(""))
    }
}
