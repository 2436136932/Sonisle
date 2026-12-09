package com.rcmiku.music.platform

import com.rcmiku.ncmapi.platform.PlatformId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 登录态判定与 Cookie 归属规则。
 *
 * 这些规则写错的直接后果是"明明登录成功了，界面仍显示未登录"，
 * 所以用测试把各平台实际使用的主凭证固定下来。
 */
class PlatformLoginRulesTest {

    /** 与 PlatformAccountsScreen 中的判定保持一致。 */
    private fun loggedIn(platform: PlatformId, cookies: Map<String, String>): Boolean = when (platform) {
        PlatformId.NETEASE -> cookies["MUSIC_U"].orEmpty().isNotBlank()
        PlatformId.QQ -> {
            val uin = cookies["uin"].orEmpty().ifBlank { cookies["wxuin"].orEmpty() }
            val key = cookies["qm_keyst"].orEmpty()
                .ifBlank { cookies["qqmusic_key"].orEmpty() }
                .ifBlank { cookies["qqmusic_key_1"].orEmpty() }
            uin.isNotBlank() && key.isNotBlank()
        }
        PlatformId.MIGU -> cookies["aversionid"].orEmpty().isNotBlank() ||
            cookies["migu_sso_token"].orEmpty().isNotBlank()
        PlatformId.BILIBILI -> cookies["SESSDATA"].orEmpty().isNotBlank()
    }

    @Test
    fun qqAcceptsEitherTicketName() {
        // 不同登录入口下发的票据名不同，只认一个会把已登录账号判成未登录。
        assertTrue(loggedIn(PlatformId.QQ, mapOf("uin" to "12345", "qm_keyst" to "abc")))
        assertTrue(loggedIn(PlatformId.QQ, mapOf("uin" to "12345", "qqmusic_key" to "abc")))
        assertTrue(loggedIn(PlatformId.QQ, mapOf("uin" to "12345", "qqmusic_key_1" to "abc")))
        // 微信登录用 wxuin 代替 uin。
        assertTrue(loggedIn(PlatformId.QQ, mapOf("wxuin" to "o123", "qm_keyst" to "abc")))
    }

    @Test
    fun qqRejectsMissingTicketOrUser() {
        assertTrue(!loggedIn(PlatformId.QQ, mapOf("uin" to "12345")))
        assertTrue(!loggedIn(PlatformId.QQ, mapOf("qm_keyst" to "abc")))
        assertTrue(!loggedIn(PlatformId.QQ, emptyMap()))
    }

    @Test
    fun miguUsesAversionIdNotUserId() {
        // 咪咕的主凭证是 aversionid；只给 userId 不算登录。
        assertTrue(loggedIn(PlatformId.MIGU, mapOf("aversionid" to "xyz")))
        assertTrue(!loggedIn(PlatformId.MIGU, mapOf("userId" to "123")))
    }

    @Test
    fun miguCookieHostsIncludePassport() {
        // 凭证由 passport.migu.cn 下发，不采集这个域就永远读不到。
        assertTrue(PlatformId.MIGU.cookieHosts.any { it.contains("passport") })
        assertTrue(PlatformId.QQ.cookieHosts.any { it == "qq.com" })
    }

    @Test
    fun everyPlatformHasAtLeastOneCookieHost() {
        PlatformId.entries.forEach { platform ->
            assertTrue("$platform has no cookie host", platform.cookieHosts.isNotEmpty())
        }
    }

    @Test
    fun bilibiliAndNeteaseUseTheirPrimarySessionCookie() {
        assertTrue(loggedIn(PlatformId.BILIBILI, mapOf("SESSDATA" to "x")))
        assertTrue(!loggedIn(PlatformId.BILIBILI, mapOf("bili_jct" to "x")))
        assertTrue(loggedIn(PlatformId.NETEASE, mapOf("MUSIC_U" to "x")))
        assertEquals(4, PlatformId.entries.size)
    }
}
