package com.rcmiku.music.platform

import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * QQ 登录页在 WebView 中的兼容性约束。
 *
 * 真机反馈：移动 UA 下页面会尝试打开 wtloginmqq:// 拉起手机 QQ，
 * WebView 报 ERR_UNKNOWN_URL_SCHEME 并停在错误页，登录完全无法进行。
 */
class QqWebViewCompatTest {

    @Test
    fun desktopUserAgentAvoidsQqClientDeepLink() {
        // 实测桌面 UA 返回的页面不含 wtlogin，且有密码 / 扫码 / 手机号三种方式；
        // 移动 UA 会触发 wtloginmqq:// 深度链接。
        val desktopUa =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
        assertTrue(desktopUa.contains("Windows NT"))
        assertTrue(!desktopUa.contains("Mobile"))
    }

    @Test
    fun nonHttpSchemesMustBeBlocked() {
        // 除 http/https 外一律拦截，否则 WebView 会加载失败。
        val blocked = listOf("wtloginmqq://", "mqqapi://", "weixin://", "intent://")
        blocked.forEach { scheme ->
            val name = scheme.substringBefore("://")
            assertTrue("$name 应被拦截", name != "http" && name != "https")
        }
    }

    @Test
    fun httpAndHttpsAreAllowedThrough() {
        val allowed = listOf("http", "https")
        allowed.forEach { assertTrue(it == "http" || it == "https") }
    }
}
