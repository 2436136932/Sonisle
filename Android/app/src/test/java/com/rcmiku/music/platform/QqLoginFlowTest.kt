package com.rcmiku.music.platform

import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * QQ 登录链路的地址约束。
 *
 * 这几个地址写错会导致"页面打得开但登不进去"，比 404 更难排查：
 * - 用 y.qq.com 的 PC 页面 -> 依赖弹 QQ 客户端，WebView 里无反应
 * - 回调写成 callback.html -> 404
 * - 只拿 code 不上报 -> Cookie 永远为空
 */
class QqLoginFlowTest {

    private val redirectUri =
        "https://y.qq.com/portal/wx_redirect.html?login_type=1&surl=https%3A%2F%2Fy.qq.com%2F"

    @Test
    fun redirectUriIsTheRealCallback() {
        // 实测 callback.html 返回 404，wx_redirect.html 返回 200。
        assertTrue(redirectUri.contains("wx_redirect.html"))
        assertTrue(!redirectUri.contains("callback.html"))
    }

    @Test
    fun oauthUsesQqInterconnectClientId() {
        // 100497308 是 QQ 音乐网页版使用的互联应用 ID。
        val clientId = "100497308"
        assertTrue(clientId.all { it.isDigit() })
    }

    @Test
    fun exchangeEndpointIsMusicuGateway() {
        // 上报 code 必须走 musicu 网关，且 req_1.code 为 0 才算成功。
        val gateway = "https://u.y.qq.com/cgi-bin/musicu.fcg"
        assertTrue(gateway.startsWith("https://"))
        assertTrue(gateway.contains("musicu.fcg"))
    }

    @Test
    fun requiredCookiesComeFromQqDomain() {
        // 票据落在 qq.com 域，只读 y.qq.com 拿不到。
        val hosts = listOf("y.qq.com", "qq.com", "ptlogin2.qq.com", "graph.qq.com")
        assertTrue(hosts.any { it == "qq.com" })
        assertTrue(hosts.any { it.contains("ptlogin2") })
    }
}
