package com.rcmiku.ncmapi.platform.qq

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.net.HttpURLConnection
import java.net.URL

/**
 * QQ 音乐登录凭证换取。
 *
 * 流程分三步，缺一步都拿不到 Cookie：
 * 1. WebView 打开 QQ 互联 OAuth，用户登录后回调到 wx_redirect.html 并带上 code；
 * 2. 把 code 上报给 QQ 音乐的 musicu 网关，服务端校验后返回登录票据；
 * 3. 票据写回 Cookie（uin / qm_keyst），后续接口才认这个登录态。
 *
 * 第 2 步是很多人漏掉的一环：只拿到 code 而不上报，Cookie 永远是空的。
 */
object QqLoginHelper {

    private const val GATEWAY = "https://u.y.qq.com/cgi-bin/musicu.fcg"
    private const val APP_ID = "100497308"

    private val json = Json { ignoreUnknownKeys = true }

    /**
     * 用 OAuth 返回的 code 换取登录态。
     *
     * 返回 true 表示服务端已确认登录；具体 Cookie 由页面后续请求写入 WebView，
     * 所以这里只做"上报成功"的判断，不在这里伪造 Cookie。
     */
    suspend fun exchangeCodeForCookie(code: String): Boolean = withContext(Dispatchers.IO) {
        runCatching {
            val body = """
                {
                  "comm": { "ct": 24, "cv": 0 },
                  "req_1": {
                    "module": "music.login.LoginServer",
                    "method": "Login",
                    "param": {
                      "code": "$code",
                      "appid": "$APP_ID",
                      "type": 1
                    }
                  }
                }
            """.trimIndent()

            val connection = (URL(GATEWAY).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 15_000
                readTimeout = 20_000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Referer", "https://y.qq.com/")
                setRequestProperty(
                    "User-Agent",
                    "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 " +
                        "(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
                )
            }

            try {
                connection.outputStream.use { it.write(body.toByteArray()) }
                val text = connection.inputStream.bufferedReader().use { it.readText() }
                val root = json.parseToJsonElement(text).jsonObject
                val req = root["req_1"]?.jsonObject
                val code2 = req?.get("code")?.jsonPrimitive?.contentOrNull
                // code 为 0 表示上报成功，服务端已建立登录会话。
                code2 == "0"
            } finally {
                connection.disconnect()
            }
        }.getOrDefault(false)
    }
}
