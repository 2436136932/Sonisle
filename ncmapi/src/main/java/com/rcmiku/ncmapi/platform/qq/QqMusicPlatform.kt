package com.rcmiku.ncmapi.platform.qq

import com.rcmiku.ncmapi.platform.MusicPlatform
import com.rcmiku.ncmapi.platform.PlatformAccountState
import com.rcmiku.ncmapi.platform.PlatformCapabilities
import com.rcmiku.ncmapi.platform.PlatformId
import com.rcmiku.ncmapi.platform.PlatformLyric
import com.rcmiku.ncmapi.platform.PlatformPlaylist
import com.rcmiku.ncmapi.platform.PlatformSessionStore
import com.rcmiku.ncmapi.platform.PlatformTrack
import com.rcmiku.ncmapi.platform.PlaybackSource
import com.rcmiku.ncmapi.platform.UnavailableReason
import com.rcmiku.ncmapi.utils.json
import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.defaultRequest
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.parameter
import io.ktor.client.statement.bodyAsText
import io.ktor.http.isSuccess
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

/**
 * QQ 音乐适配器。
 *
 * 使用 QQ 音乐公开的 Web 接口（u.y.qq.com），不需要自建服务端。
 * 登录依靠 WebView 保存的 QQ 会话 Cookie；未登录也能搜索与试听，
 * 但会员歌曲与个人收藏需要登录。
 */
class QqMusicPlatform(
    private val sessions: PlatformSessionStore,
) : MusicPlatform {

    override val id: PlatformId = PlatformId.QQ

    override val capabilities = PlatformCapabilities(
        search = true,
        searchPlaylist = true,
        favorites = true,
        writeFavorite = true,
        userPlaylists = true,
        lyrics = true,
        qualitySelection = true,
        charts = true,
        comments = true,
    )

    private val client by lazy {
        HttpClient(OkHttp) {
            install(HttpTimeout) {
                requestTimeoutMillis = 15_000
                connectTimeoutMillis = 10_000
                socketTimeoutMillis = 15_000
            }
            defaultRequest {
                header(
                    "User-Agent",
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
                        "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
                )
                header("Referer", "https://y.qq.com/")
            }
        }
    }

    /** QQ 音乐的登录凭证主要在 uin 与 qm_keyst 两个 Cookie 里。 */
    override fun isLoggedIn(): Boolean {
        val saved = sessions.get(id)
        return saved["uin"].orEmpty().let { it.isNotBlank() && it != "0" } &&
            saved["qm_keyst"].orEmpty().isNotBlank()
    }

    fun saveSession(cookies: Map<String, String>) {
        sessions.put(id, cookies)
    }

    override fun logout() {
        sessions.clear(id)
    }

    private fun cookieHeader(): String =
        sessions.get(id).entries.joinToString("; ") { "${it.key}=${it.value}" }

    override suspend fun account(): Result<PlatformAccountState> = withContext(Dispatchers.IO) {
        if (!isLoggedIn()) return@withContext Result.success(PlatformAccountState(id, false))
        runCatching {
            val saved = sessions.get(id)
            val uin = saved["uin"].orEmpty()
            val nickname = saved["qq_nickname"].orEmpty()
            // 昵称未必在 Cookie 里，取不到就显示 QQ 号，不编造。
            PlatformAccountState(
                platform = id,
                loggedIn = true,
                nickname = nickname.ifBlank { if (uin.isNotBlank()) "QQ $uin" else "已登录" },
                userId = uin,
            )
        }
    }

    override suspend fun searchTracks(
        keyword: String,
        offset: Int,
        limit: Int,
    ): Result<List<PlatformTrack>> = withContext(Dispatchers.IO) {
        runCatching {
            val body = requestJson(
                "https://u.y.qq.com/cgi-bin/musicu.fcg",
                mapOf(
                    "format" to "json",
                    "data" to """{"req_1":{"method":"DoSearchForQQMusicDesktop","module":"music.search.SearchCgiService","param":{"num_per_page":$limit,"page_num":${offset / limit + 1},"query":"$keyword","search_type":0}}}""",
                ),
            )
            val list = body.path("req_1", "data", "body", "song", "list")
            list.toTracks()
        }
    }

    override suspend fun searchPlaylists(
        keyword: String,
        offset: Int,
        limit: Int,
    ): Result<List<PlatformPlaylist>> = withContext(Dispatchers.IO) {
        runCatching {
            val body = requestJson(
                "https://u.y.qq.com/cgi-bin/musicu.fcg",
                mapOf(
                    "format" to "json",
                    "data" to """{"req_1":{"method":"DoSearchForQQMusicDesktop","module":"music.search.SearchCgiService","param":{"num_per_page":$limit,"page_num":${offset / limit + 1},"query":"$keyword","search_type":2}}}""",
                ),
            )
            val list = body.path("req_1", "data", "body", "songlist", "list")
            list.toPlaylists()
        }
    }

    override suspend fun resolvePlayback(
        track: PlatformTrack,
        preferredQuality: String,
    ): Result<PlaybackSource> = withContext(Dispatchers.IO) {
        runCatching {
            val mid = track.platformId
            val mediaMid = track.extra["mediaMid"] ?: mid
            val prefix = qualityPrefix(preferredQuality)
            val body = requestJson(
                "https://u.y.qq.com/cgi-bin/musicu.fcg",
                mapOf(
                    "format" to "json",
                    "data" to """{"req":{"module":"vkey.GetVkeyServer","method":"CgiGetVkey","param":{"guid":"10000","songmid":["$mid"],"songtype":[0],"uin":"0","loginflag":1,"platform":"20","filename":["$prefix$mediaMid$mid.mp3"]}}}""",
                ),
            )
            val data = body.path("req", "data")?.jsonObject
            val url = data?.get("midurlinfo")?.jsonArray?.firstOrNull()
                ?.jsonObject?.get("purl")?.jsonPrimitive?.contentOrNull.orEmpty()
            if (url.isBlank()) {
                return@runCatching PlaybackSource.Unavailable(
                    reason = if (track.isVip) UnavailableReason.VIP_REQUIRED else UnavailableReason.COPYRIGHT,
                    message = if (track.isVip) "QQ 音乐会员歌曲，需要登录且有对应权益" else "QQ 音乐未返回可播放地址",
                    platform = id,
                )
            }
            val sip = data?.get("sip")?.jsonArray?.firstOrNull()
                ?.jsonPrimitive?.contentOrNull.orEmpty()
            val fullUrl = if (url.startsWith("http")) url else sip + url
            PlaybackSource.Full(
                url = fullUrl,
                qualityLabel = qualityLabel(preferredQuality),
                servedBy = id,
            )
        }
    }

    override suspend fun lyrics(track: PlatformTrack): Result<PlatformLyric> =
        withContext(Dispatchers.IO) {
            runCatching {
                val body = requestJson(
                    "https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg",
                    mapOf(
                        "songmid" to track.platformId,
                        "format" to "json",
                        "nobase64" to "1",
                        "g_tk" to "5381",
                    ),
                )
                PlatformLyric(
                    platform = id,
                    raw = body["lyric"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                    translated = body["trans"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                )
            }
        }

    override suspend fun favoriteTracks(
        offset: Int,
        limit: Int,
    ): Result<List<PlatformTrack>> = withContext(Dispatchers.IO) {
        if (!isLoggedIn()) {
            return@withContext Result.failure(IllegalStateException("请先登录 QQ 音乐"))
        }
        runCatching {
            val uin = sessions.get(id)["uin"].orEmpty()
            val body = requestJson(
                "https://c.y.qq.com/fav/fcgi-bin/fcg_get_profile_order_asset.fcg",
                mapOf(
                    "ct" to "20",
                    "cid" to "205360956",
                    "userid" to uin,
                    "reqtype" to "3",
                    "sin" to offset.toString(),
                    "ein" to (offset + limit).toString(),
                ),
            )
            body.path("data", "songlist")?.toTracks().orEmpty()
        }
    }

    override suspend fun setFavorite(track: PlatformTrack, liked: Boolean): Result<Unit> =
        withContext(Dispatchers.IO) {
            if (!isLoggedIn()) {
                return@withContext Result.failure(IllegalStateException("请先登录 QQ 音乐"))
            }
            // QQ 音乐的收藏写入需要 g_tk 签名，缺签名时服务端会拒绝。
            // 这里明确报告不支持，而不是假装成功。
            Result.failure(
                UnsupportedOperationException(
                    "QQ 音乐暂不支持在客户端内写入收藏，请到 QQ 音乐 App 操作"
                )
            )
        }

    override suspend fun userPlaylists(
        offset: Int,
        limit: Int,
    ): Result<List<PlatformPlaylist>> = withContext(Dispatchers.IO) {
        if (!isLoggedIn()) {
            return@withContext Result.failure(IllegalStateException("请先登录 QQ 音乐"))
        }
        runCatching {
            val uin = sessions.get(id)["uin"].orEmpty()
            val body = requestJson(
                "https://c.y.qq.com/rsc/fcgi-bin/fcg_user_created_diss",
                mapOf(
                    "hostuin" to uin,
                    "sin" to offset.toString(),
                    "size" to limit.toString(),
                    "format" to "json",
                ),
            )
            body.path("data", "disslist")?.toPlaylists().orEmpty()
        }
    }

    override suspend fun playlistTracks(
        playlistId: String,
        offset: Int,
        limit: Int,
    ): Result<List<PlatformTrack>> = withContext(Dispatchers.IO) {
        runCatching {
            val body = requestJson(
                "https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg",
                mapOf(
                    "disstid" to playlistId,
                    "type" to "1",
                    "json" to "1",
                    "utf8" to "1",
                    "onlysong" to "0",
                    "format" to "json",
                ),
            )
            val cd = body.path("cdlist")?.jsonArray?.firstOrNull()?.jsonObject
            cd?.get("songlist")?.toTracks().orEmpty().drop(offset).take(limit)
        }
    }

    private suspend fun requestJson(
        url: String,
        params: Map<String, String>,
    ): JsonObject {
        val response = client.get(url) {
            params.forEach { (key, value) -> parameter(key, value) }
            val cookie = cookieHeader()
            if (cookie.isNotBlank()) header("Cookie", cookie)
        }
        val text = response.bodyAsText()
        check(response.status.isSuccess()) { "HTTP ${response.status.value}" }
        // 部分接口返回 JSONP 包裹，剥掉外层再解析。
        val jsonText = text.trim()
            .removePrefix("callback(")
            .removeSuffix(")")
            .let { if (it.startsWith("{")) it else it.substringAfter("(", it).substringBeforeLast(")") }
        return json.parseToJsonElement(jsonText).jsonObject
    }

    private fun JsonObject.path(vararg keys: String): JsonElement? {
        var current: JsonElement = this
        for (key in keys) {
            current = (current as? JsonObject)?.get(key) ?: return null
        }
        return current
    }

    private fun JsonElement?.toTracks(): List<PlatformTrack> {
        val array = this?.jsonArray ?: return emptyList()
        return array.mapNotNull { element ->
            val item = element as? JsonObject ?: return@mapNotNull null
            val mid = item["mid"]?.jsonPrimitive?.contentOrNull
                ?: item["songmid"]?.jsonPrimitive?.contentOrNull
                ?: return@mapNotNull null
            val singers = item["singer"]?.jsonArray
                ?.mapNotNull { it.jsonObject["name"]?.jsonPrimitive?.contentOrNull }
                .orEmpty()
                .joinToString("/")
                .ifBlank {
                    item["singername"]?.jsonPrimitive?.contentOrNull.orEmpty()
                }
            val albumObj = item["album"] as? JsonObject
            PlatformTrack(
                platform = id,
                platformId = mid,
                name = item["name"]?.jsonPrimitive?.contentOrNull
                    ?: item["songname"]?.jsonPrimitive?.contentOrNull
                    ?: "",
                artists = singers,
                album = albumObj?.get("name")?.jsonPrimitive?.contentOrNull
                    ?: item["albumname"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                albumId = albumObj?.get("mid")?.jsonPrimitive?.contentOrNull.orEmpty(),
                coverUrl = "",
                durationMs = (item["interval"]?.jsonPrimitive?.longOrNull ?: 0L) * 1000,
                isVip = item["pay"]?.jsonObject?.get("pay_play")?.jsonPrimitive?.intOrNull == 1,
                extra = buildMap {
                    item["file"]?.jsonObject?.get("media_mid")?.jsonPrimitive?.contentOrNull
                        ?.let { put("mediaMid", it) }
                },
            )
        }
    }

    private fun JsonElement?.toPlaylists(): List<PlatformPlaylist> {
        val array = this?.jsonArray ?: return emptyList()
        return array.mapNotNull { element ->
            val item = element as? JsonObject ?: return@mapNotNull null
            val dissId = item["dissid"]?.jsonPrimitive?.contentOrNull
                ?: item["disstid"]?.jsonPrimitive?.contentOrNull
                ?: return@mapNotNull null
            PlatformPlaylist(
                platform = id,
                platformId = dissId,
                name = item["dissname"]?.jsonPrimitive?.contentOrNull
                    ?: item["diss_name"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                coverUrl = item["imgurl"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                trackCount = item["song_count"]?.jsonPrimitive?.intOrNull ?: 0,
                isOwnedByUser = true,
            )
        }
    }

    /** QQ 音乐用文件名前缀区分音质档位。 */
    private fun qualityPrefix(quality: String): String = when (quality) {
        "lossless" -> "F000"
        "hires" -> "RS01"
        "exhigh" -> "M800"
        "higher" -> "M500"
        else -> "C400"
    }

    private fun qualityLabel(quality: String): String = when (quality) {
        "lossless" -> "无损"
        "hires" -> "Hi-Res"
        "exhigh" -> "320 kbps"
        "higher" -> "128 kbps"
        else -> "标准"
    }
}
