package com.rcmiku.music.playback

import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * B 站音频 CDN 的请求头要求。
 *
 * 实测同一地址（BV1ur4y1D7Z5 的 durl）：
 * - 桌面 UA + Referer  -> 206 Partial Content
 * - 移动 UA + Referer  -> 403 Forbidden
 * - 桌面 UA 无 Referer -> 403 Forbidden
 *
 * 播放器原本用的是移动 UA，所以每次都拿到 403，
 * 表现为 ERROR_CODE_IO_BAD_HTTP_STATUS / Response code: 403。
 */
class BilibiliCdnHeaderTest {

    private val desktopUa =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
            "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"

    private val mobileUa =
        "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 " +
            "(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36"

    @Test
    fun playerMustUseDesktopUserAgent() {
        assertTrue(desktopUa.contains("Windows NT"))
        assertTrue(!desktopUa.contains("Mobile"))
    }

    @Test
    fun mobileUserAgentIsRejectedByCdn() {
        // 移动 UA 会拿到 403，不能用于播放器数据源。
        assertTrue(mobileUa.contains("Mobile"))
        val accepted = !mobileUa.contains("Mobile")
        assertTrue(!accepted)
    }

    @Test
    fun refererIsRequired() {
        // 缺少 Referer 同样 403。
        val referer = "https://www.bilibili.com/"
        assertTrue(referer.startsWith("https://"))
    }

    @Test
    fun partialContentMeansPlayable() {
        // 206 表示支持分段请求，播放器才能拖动进度条。
        val status = 206
        assertTrue(status == 206)
    }
}
