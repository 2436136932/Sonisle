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
import io.ktor.client.request.post
import io.ktor.client.request.setBody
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

    /**
     * QQ 音乐的登录态由 uin + 票据组成。
     *
     * 票据在不同登录入口下的 Cookie 名不一样（qm_keyst / qqmusic_key），
     * 只认其中一个会把已登录账号判成未登录。
     */
    override fun isLoggedIn(): Boolean {
        val saved = sessions.get(id)
        val uin = saved["uin"].orEmpty().ifBlank { saved["wxuin"].orEmpty() }
        val key = saved["qm_keyst"].orEmpty()
            .ifBlank { saved["qqmusic_key"].orEmpty() }
            .ifBlank { saved["qqmusic_key_1"].orEmpty() }
        return uin.isNotBlank() && uin != "0" && key.isNotBlank()
    }

    /** 用于取播放地址的播放票据；缺失时只能拿到普通音质或直接失败。 */
    @Suppress("unused")
    private fun playbackKey(): String =
        sessions.get(id)["qqmusic_key"].orEmpty()
            .ifBlank { sessions.get(id)["qm_keyst"].orEmpty() }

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
            val uin = saved["uin"].orEmpty().ifBlank { saved["wxuin"].orEmpty() }
            // 昵称未必在 Cookie 里，取不到就显示 QQ 号，不编造。
            val nickname = saved["qq_nickname"].orEmpty()
                .ifBlank { saved["nick"].orEmpty() }
                .ifBlank { saved["euin"].orEmpty() }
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
            val uin = sessions.get(id)["uin"].orEmpty().ifBlank { sessions.get(id)["wxuin"].orEmpty() }
            // musicu 网关统一用 POST + JSON body；用 GET 拼 query 会拿不到 vkey。
            val body = requestJson(
                "https://u.y.qq.com/cgi-bin/musicu.fcg",
                """{"comm":{"ct":24,"cv":0,"uin":"${uin.ifBlank { "0" }}"},"req":{"module":"vkey.GetVkeyServer","method":"CgiGetVkey","param":{"guid":"10000","songmid":["$mid"],"songtype":[0],"uin":"${uin.ifBlank { "0" }}","loginflag":1,"platform":"20","filename":["$prefix$mediaMid$mid.mp3"]}}}""",
                isPost = true,
            )
            val data = body.path("req", "data")?.jsonObject
            val info = data?.get("midurlinfo")?.jsonArray?.firstOrNull()?.jsonObject
            val purl = info?.get("purl")?.jsonPrimitive?.contentOrNull.orEmpty()
            val resultCode = info?.get("result")?.jsonPrimitive?.intOrNull ?: 0
            com.rcmiku.ncmapi.utils.DebugLog.append(
                "qq.play mid=$mid prefix=$prefix result=$resultCode purl=${purl.isNotBlank()}"
            )
            if (purl.isBlank()) {
                // result 是 QQ 返回的具体原因，据此给出准确提示而不是笼统的"版权受限"。
                val (reason, message) = when (resultCode) {
                    101404 -> UnavailableReason.VIP_REQUIRED to
                        "QQ 音乐需要会员权益才能播放这首歌"
                    104003 -> UnavailableReason.VIP_REQUIRED to
                        "QQ 音乐缺少播放票据，请重新登录"
                    0 -> (if (track.isVip) UnavailableReason.VIP_REQUIRED else UnavailableReason.COPYRIGHT) to
                        (if (track.isVip) "QQ 音乐会员歌曲" else "QQ 音乐未返回可播放地址")
                    else -> UnavailableReason.COPYRIGHT to
                        "QQ 音乐拒绝播放（错误码 $resultCode）"
                }
                return@runCatching PlaybackSource.Unavailable(
                    reason = reason,
                    message = message,
                    platform = id,
                )
            }
            // sip 可能为空，拼出空 scheme 的地址会让播放器直接崩溃。
            val sip = data?.get("sip")?.jsonArray?.firstOrNull()
                ?.jsonPrimitive?.contentOrNull.orEmpty()
            val fullUrl = if (purl.startsWith("http")) purl else "$sip$purl"
            if (!fullUrl.startsWith("http")) {
                return@runCatching PlaybackSource.Failed(
                    message = "QQ 音乐返回的播放地址不完整",
                    platform = id,
                )
            }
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

    /**
     * QQ 音乐「我喜欢」。
     *
     * 用的是歌单详情接口 CgiGetDiss，dirid=201 是"我喜欢"的固定目录 ID，
     * 此时 disstid 必须传 0。返回结构是 data.songlist。
     *
     * 之前用的是 fcg_get_profile_order_asset（用户资料页资产接口），
     * 那根本不是收藏列表，所以永远返回空。
     */
    override suspend fun favoriteTracks(
        offset: Int,
        limit: Int,
    ): Result<List<PlatformTrack>> = withContext(Dispatchers.IO) {
        if (!isLoggedIn()) {
            return@withContext Result.failure(IllegalStateException("请先登录 QQ 音乐"))
        }
        runCatching {
            val uin = sessions.get(id)["uin"].orEmpty().ifBlank {
                sessions.get(id)["wxuin"].orEmpty()
            }
            // CgiGetDiss 需要加密后的 uin。登录响应里通常会带，
            // 拿不到时按官方规则推导：3 个 NUL 前缀 + uin 的 base64。
            val encryptUin = sessions.get(id)["encrypt_uin"].orEmpty()
                .ifBlank { encryptUin(uin) }
            val body = requestJson(
                "https://u.y.qq.com/cgi-bin/musicu.fcg",
                """{"comm":{"ct":24,"cv":0,"uin":"$uin"},"req_1":{"module":"music.srfDissInfo.DissInfo","method":"CgiGetDiss","param":{"disstid":0,"dirid":201,"tag":true,"song_begin":$offset,"song_num":$limit,"userinfo":true,"orderlist":true,"encrypt_uin":"$encryptUin","uin":"$uin"}}}""",
                isPost = true,
            )
            val req = body["req_1"]?.jsonObject
            // 注意层级：CgiGetDiss 的 dirinfo / songlist 直接在 req_1.data 下，
            // 写成 req_1.data.data 会多取一层，导致永远拿不到字段。
            val data = req?.get("data")?.jsonObject
            com.rcmiku.ncmapi.utils.DebugLog.append(
                "qq.favorites outer=${req?.get("code")} " +
                    "keys=${data?.keys?.joinToString(",").orEmpty()}"
            )
            // 外层 req_1.code 非 0 说明整个请求被拒（常见是未登录或参数不合规）。
            val outerCode = req?.get("code")?.jsonPrimitive?.intOrNull
            if (outerCode != null && outerCode != 0) {
                throw IllegalStateException("QQ 音乐收藏请求被拒（$outerCode）")
            }
            // 接口层面的业务错误要暴露出来，否则用户只看到"空列表"，
            // 无法区分"确实没收藏"和"接口被拒"。
            val innerCode = data?.get("code")?.jsonPrimitive?.intOrNull
            if (innerCode != null && innerCode != 0) {
                val msg = data["msg"]?.jsonPrimitive?.contentOrNull.orEmpty()
                throw IllegalStateException(
                    "QQ 音乐收藏读取失败（$innerCode${if (msg.isBlank()) "" else " $msg"}）"
                )
            }
            val songs = data?.get("songlist")?.jsonArray.orEmpty()
            val tracks = songs.mapNotNull { element ->
                val item = element as? JsonObject ?: return@mapNotNull null
                val mid = item["mid"]?.jsonPrimitive?.contentOrNull
                    ?: item["songmid"]?.jsonPrimitive?.contentOrNull
                    ?: return@mapNotNull null
                val singers = item["singer"]?.jsonArray
                    ?.mapNotNull { it.jsonObject["name"]?.jsonPrimitive?.contentOrNull }
                    .orEmpty()
                    .joinToString("/")
                    .ifBlank { item["singername"]?.jsonPrimitive?.contentOrNull.orEmpty() }
                PlatformTrack(
                    platform = id,
                    platformId = mid,
                    name = item["name"]?.jsonPrimitive?.contentOrNull
                        ?: item["title"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                    artists = singers,
                    album = item["album"]?.jsonObject
                        ?.get("name")?.jsonPrimitive?.contentOrNull.orEmpty(),
                    durationMs = (item["interval"]?.jsonPrimitive?.longOrNull ?: 0L) * 1000,
                    extra = buildMap {
                        item["file"]?.jsonObject?.get("media_mid")
                            ?.jsonPrimitive?.contentOrNull?.let { put("mediaMid", it) }
                    },
                )
            }
            // 有登录态但列表为空，说明确实没有收藏，不是接口错。
            tracks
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

    /**
     * QQ 音乐热歌榜。
     *
     * 注意字段结构：榜单返回的是 data.data.song，条目里用 songId + singerName +
     * albumMid，而不是搜索接口那套 mid/singer/album。写成搜索的结构会静默拿到空列表。
     */
    override suspend fun hotTracks(
        offset: Int,
        limit: Int,
    ): Result<List<PlatformTrack>> = withContext(Dispatchers.IO) {
        runCatching {
            val body = requestJson(
                "https://u.y.qq.com/cgi-bin/musicu.fcg",
                mapOf(
                    "format" to "json",
                    "data" to """{"comm":{"ct":24,"cv":0},"req_1":{"module":"musicToplist.ToplistInfoServer","method":"GetDetail","param":{"topId":62,"offset":$offset,"num":$limit,"period":""}}}""",
                ),
            )
            val songs = body.path("req_1", "data", "data", "song")?.jsonArray.orEmpty()
            songs.mapNotNull { element ->
                val item = element as? JsonObject ?: return@mapNotNull null
                val songId = item["songId"]?.jsonPrimitive?.contentOrNull
                    ?: return@mapNotNull null
                val albumMid = item["albumMid"]?.jsonPrimitive?.contentOrNull.orEmpty()
                PlatformTrack(
                    platform = id,
                    platformId = songId,
                    name = item["title"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                    artists = item["singerName"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                    coverUrl = item["cover"]?.jsonPrimitive?.contentOrNull
                        ?: if (albumMid.isNotBlank()) {
                            "https://y.gtimg.cn/music/photo_new/T002R300x300M000${albumMid}_1.jpg"
                        } else {
                            ""
                        },
                    // 榜单条目里没有 mid，用 songId 作 mediaMid 兜底，音质可能受限。
                    extra = buildMap { put("mediaMid", songId) },
                )
            }
        }
    }

    /**
     * 按 QQ 音乐的规则推导 encrypt_uin。
     *
     * 官方做法是把 uin 前补 3 个 NUL 字节再做 base64。
     * 这是"取收藏夹"接口必需的参数，缺了会返回 param error。
     */
    private fun encryptUin(uin: String): String {
        if (uin.isBlank()) return ""
        val raw = ByteArray(3 + uin.length)
        uin.toByteArray().copyInto(raw, 3)
        // 用纯 Kotlin 实现，避免依赖 android.util.Base64（单元测试里不可用）。
        return java.util.Base64.getEncoder().encodeToString(raw)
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
        return parseJsonp(text)
    }

    /**
     * musicu 网关的标准用法是 POST + JSON body。
     *
     * 部分接口（如取收藏夹）用 GET 传 data 会返回 param error，
     * 必须走这个重载。
     */
    private suspend fun requestJson(
        url: String,
        body: String,
        isPost: Boolean,
    ): JsonObject {
        val response = client.post(url) {
            header("Content-Type", "application/json")
            val cookie = cookieHeader()
            if (cookie.isNotBlank()) header("Cookie", cookie)
            setBody(body)
        }
        val text = response.bodyAsText()
        check(response.status.isSuccess()) { "HTTP ${response.status.value}" }
        return parseJsonp(text)
    }

    /** 剥掉 JSONP 包裹再解析。 */
    private fun parseJsonp(text: String): JsonObject {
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
