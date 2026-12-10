package com.rcmiku.ncmapi.platform.bilibili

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
import io.ktor.client.request.head
import io.ktor.client.request.header
import io.ktor.client.request.parameter
import io.ktor.client.statement.bodyAsText
import io.ktor.http.isSuccess
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

/**
 * 哔哩哔哩适配器。
 *
 * B 站没有独立音乐库，这里按"视频 / 音轨"处理：
 * 搜索视频，播放时取音频流。收藏夹作为歌单视图，写入收藏使用默认收藏夹。
 * 需要登录才能拿到高音质音频地址。
 */
class BilibiliPlatform(
    private val sessions: PlatformSessionStore,
) : MusicPlatform {

    override val id: PlatformId = PlatformId.BILIBILI

    override val capabilities = PlatformCapabilities(
        search = true,
        searchPlaylist = false,
        favorites = true,
        writeFavorite = true,
        userPlaylists = true,
        lyrics = false,
        qualitySelection = true,
        charts = false,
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
                header("Referer", "https://www.bilibili.com/")
            }
        }
    }

    override fun isLoggedIn(): Boolean =
        sessions.get(id)["SESSDATA"].orEmpty().isNotBlank()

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
            val body = requestJson("https://api.bilibili.com/x/web-interface/nav")
            val data = body["data"]?.jsonObject
            // isLogin 是 JSON 布尔值，contentOrNull 对它返回 null，
            // 用 == "true" 比较会永远得到 false，登录态被误判为失效。
            val isLogin = data?.get("isLogin")?.jsonPrimitive?.booleanOrNull == true ||
                data?.get("isLogin")?.jsonPrimitive?.contentOrNull == "true"
            PlatformAccountState(
                platform = id,
                loggedIn = isLogin,
                nickname = data?.get("uname")?.jsonPrimitive?.contentOrNull.orEmpty(),
                avatarUrl = data?.get("face")?.jsonPrimitive?.contentOrNull.orEmpty(),
                userId = data?.get("mid")?.let {
                    // mid 是数字型 JsonPrimitive，contentOrNull 会返回 null。
                    it.jsonPrimitive.contentOrNull ?: it.jsonPrimitive.intOrNull?.toString()
                        ?: it.jsonPrimitive.longOrNull?.toString()
                }.orEmpty(),
                vipLabel = if (data?.get("vipStatus")?.jsonPrimitive?.intOrNull == 1) "大会员" else "",
                errorMessage = if (isLogin) "" else "B 站登录状态已失效",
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
                "https://api.bilibili.com/x/web-interface/search/type",
                mapOf(
                    "search_type" to "video",
                    "keyword" to keyword,
                    "page" to (offset / limit + 1).toString(),
                    "page_size" to limit.toString(),
                ),
            )
            val list = body["data"]?.jsonObject?.get("result")?.jsonArray.orEmpty()
            list.mapNotNull { element ->
                val item = element as? JsonObject ?: return@mapNotNull null
                val bvid = item["bvid"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
                PlatformTrack(
                    platform = id,
                    platformId = bvid,
                    // B 站标题带 <em> 高亮标签，去掉再展示。
                    name = item["title"]?.jsonPrimitive?.contentOrNull
                        .orEmpty()
                        .replace(Regex("<[^>]+>"), ""),
                    artists = item["author"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                    coverUrl = item["pic"]?.jsonPrimitive?.contentOrNull
                        .orEmpty()
                        .let { if (it.startsWith("//")) "https:$it" else it },
                    durationMs = parseDuration(item["duration"]?.jsonPrimitive?.contentOrNull),
                    extra = buildMap {
                        item["aid"]?.jsonPrimitive?.contentOrNull?.let { put("aid", it) }
                    },
                )
            }
        }
    }

    override suspend fun searchPlaylists(
        keyword: String,
        offset: Int,
        limit: Int,
    ): Result<List<PlatformPlaylist>> =
        Result.failure(UnsupportedOperationException("B 站没有音乐歌单搜索，请在账号收藏夹中查看"))

    override suspend fun resolvePlayback(
        track: PlatformTrack,
        preferredQuality: String,
    ): Result<PlaybackSource> = withContext(Dispatchers.IO) {
        runCatching {
            val bvid = track.platformId
            val view = requestJson(
                "https://api.bilibili.com/x/web-interface/view",
                mapOf("bvid" to bvid),
            )
            val cid = view["data"]?.jsonObject?.get("cid")?.jsonPrimitive?.longOrNull
            val aid = view["data"]?.jsonObject?.get("aid")?.jsonPrimitive?.longOrNull
            if (cid == null || aid == null) {
                return@runCatching PlaybackSource.Unavailable(
                    reason = UnavailableReason.NOT_FOUND,
                    message = "无法获取该视频信息",
                    platform = id,
                )
            }
            // 优先取 durl 整段流（fnval=0）。
            //
            // 不用 dash（fnval=16）的原因：dash 返回的是分片流，带 SegmentBase
            // （Initialization 0-816、indexRange 817-2396），播放器必须支持分片索引
            // 才能算出时长，否则一直停在 0:00 且容易崩。
            // durl 是完整的 mp4 文件，直接可播，实测 642 秒、35MB、Content-Type video/mp4。
            val progressive = requestJson(
                "https://api.bilibili.com/x/player/playurl",
                mapOf(
                    "bvid" to bvid,
                    "cid" to cid.toString(),
                    "avid" to aid.toString(),
                    "fnval" to "0",
                    "fnver" to "0",
                    "qn" to "64",
                ),
            )
            val durlList = progressive["data"]?.jsonObject?.get("durl")?.jsonArray
            val durlUrl = durlList?.firstOrNull()
                ?.jsonObject?.get("url")?.jsonPrimitive?.contentOrNull
            if (!durlUrl.isNullOrBlank()) {
                com.rcmiku.ncmapi.utils.DebugLog.append(
                    "bili.play bvid=$bvid mode=durl size=${
                        durlList.firstOrNull()?.jsonObject
                            ?.get("size")?.jsonPrimitive?.longOrNull ?: 0
                    }"
                )
                return@runCatching PlaybackSource.Full(
                    url = durlUrl,
                    qualityLabel = "B 站音轨",
                    servedBy = id,
                    // 不指定 MIME：durl 是 video/mp4 容器，而本应用只有音频渲染器。
                    // 显式声明视频类型可能让播放器找不到匹配的渲染器而不出声；
                    // 交给播放器嗅探容器（读取 ftyp）更稳。
                    mimeType = "",
                )
            }

            // 兜底：部分视频只有 dash，这时仍尝试取音频分片。
            val body = requestJson(
                "https://api.bilibili.com/x/player/playurl",
                mapOf(
                    "bvid" to bvid,
                    "cid" to cid.toString(),
                    "avid" to aid.toString(),
                    "qn" to "64",
                    "fnval" to "16",
                    "fourk" to "1",
                ),
            )
            val durl = body["data"]?.jsonObject?.get("durl")?.jsonArray
            val audio = body["data"]?.jsonObject?.get("dash")?.jsonObject
                ?.get("audio")?.jsonArray
                ?.maxByOrNull {
                    it.jsonObject["bandwidth"]?.jsonPrimitive?.longOrNull ?: 0L
                }
            // 优先用 dash.audio 的 baseUrl；部分视频只有 durl（整段视频流）。
            // backupUrl 很关键：baseUrl 常指向 mcdn 节点，实测会返回 404，
            // 而备用地址（bilivideo.com）才是可用的。
            val audioItem = body["data"]?.jsonObject?.get("dash")?.jsonObject
                ?.get("audio")?.jsonArray
                ?.maxByOrNull {
                    it.jsonObject["bandwidth"]?.jsonPrimitive?.longOrNull ?: 0L
                }
            val audioObj = audioItem?.jsonObject
            val primary = audioObj?.get("baseUrl")?.jsonPrimitive?.contentOrNull
                ?: audioObj?.get("base_url")?.jsonPrimitive?.contentOrNull
            val backups = audioObj?.get("backupUrl")?.jsonArray
                ?.mapNotNull { it.jsonPrimitive.contentOrNull }
                ?: audioObj?.get("backup_url")?.jsonArray
                    ?.mapNotNull { it.jsonPrimitive.contentOrNull }
                ?: emptyList()
            val url = (listOfNotNull(primary) + backups)
                .firstOrNull { it.isNotBlank() }
                ?: durl?.firstOrNull()?.jsonObject?.get("url")?.jsonPrimitive?.contentOrNull
            // baseUrl 指向的 mcdn 节点经常 404，逐个探测选出真正可用的地址。
            val usable = pickPlayableUrl(listOfNotNull(primary) + backups)
                ?: url
            com.rcmiku.ncmapi.utils.DebugLog.append(
                "bili.play bvid=$bvid code=${body["code"]} " +
                    "dash=${audioItem != null} durl=${durl?.size ?: 0} " +
                    "candidates=${(listOfNotNull(primary) + backups).size} " +
                    "picked=${usable?.substringAfter("://")?.substringBefore("/").orEmpty()}"
            )
            val url2 = usable
            if (url2.isNullOrBlank()) {
                return@runCatching PlaybackSource.Unavailable(
                    reason = UnavailableReason.COPYRIGHT,
                    message = "B 站未返回音频地址，可能需要登录或该视频无音轨",
                    platform = id,
                )
            }
            PlaybackSource.Full(
                url = url2,
                qualityLabel = "B 站音轨",
                servedBy = id,
                // dash 响应里直接给了 MIME，播放器需要它才能正确初始化解码器。
                mimeType = audioObj?.get("mimeType")?.jsonPrimitive?.contentOrNull
                    ?: audioObj?.get("mime_type")?.jsonPrimitive?.contentOrNull
                    ?: "audio/mp4",
            )
        }
    }

    /**
     * 从候选地址里挑一个真正能用的。
     *
     * B 站的 baseUrl 常指向 mcdn 节点，实测会返回 404，
     * 而 backupUrl 里的 bilivideo.com 地址正常。逐个发 HEAD 探测，
     * 全部失败时回退到第一个候选，交给播放器自行处理。
     */
    private suspend fun pickPlayableUrl(candidates: List<String>): String? {
        val distinct = candidates.filter { it.isNotBlank() }.distinct()
        if (distinct.isEmpty()) return null
        for (candidate in distinct) {
            val ok = runCatching {
                val response = client.head(candidate) {
                    header("Referer", "https://www.bilibili.com/")
                    header("Origin", "https://www.bilibili.com")
                    header(
                        "User-Agent",
                        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
                            "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
                    )
                }
                response.status.isSuccess()
            }.getOrDefault(false)
            if (ok) return candidate
        }
        return distinct.firstOrNull()
    }

    /**
     * B 站歌词来自视频的 CC 字幕。
     *
     * B 站没有音乐歌词接口，但音乐类视频的上传者常会加字幕。
     * 字幕接口需要登录 Cookie，未登录时拿不到任何字幕。
     */
    override suspend fun lyrics(track: PlatformTrack): Result<PlatformLyric> =
        withContext(Dispatchers.IO) {
            runCatching {
                val bvid = track.platformId
                val view = requestJson(
                    "https://api.bilibili.com/x/web-interface/view",
                    mapOf("bvid" to bvid),
                )
                val cid = view["data"]?.jsonObject?.get("cid")?.jsonPrimitive?.longOrNull
                val aid = view["data"]?.jsonObject?.get("aid")?.jsonPrimitive?.longOrNull
                if (cid == null || aid == null) {
                    throw IllegalStateException("无法获取该视频信息")
                }
                val player = requestJson(
                    "https://api.bilibili.com/x/player/v2",
                    mapOf("aid" to aid.toString(), "cid" to cid.toString()),
                )
                val subtitles = player["data"]?.jsonObject
                    ?.get("subtitle")?.jsonObject
                    ?.get("subtitles")?.jsonArray
                    .orEmpty()
                if (subtitles.isEmpty()) {
                    throw IllegalStateException(
                        if (isLoggedIn()) "该视频没有字幕"
                        else "B 站歌词来自视频字幕，需要登录后才能读取"
                    )
                }
                // 优先中文，否则取第一条。
                val chosen = subtitles.firstOrNull {
                    it.jsonObject["lan"]?.jsonPrimitive?.contentOrNull
                        ?.startsWith("zh") == true
                } ?: subtitles.first()
                val raw = chosen.jsonObject["subtitle_url"]
                    ?.jsonPrimitive?.contentOrNull.orEmpty()
                if (raw.isBlank()) throw IllegalStateException("字幕地址为空")
                val url = if (raw.startsWith("//")) "https:$raw" else raw
                val body = client.get(url).bodyAsText()
                val items = com.rcmiku.ncmapi.utils.json
                    .parseToJsonElement(body)
                    .jsonObject["body"]?.jsonArray
                    .orEmpty()
                if (items.isEmpty()) throw IllegalStateException("字幕内容为空")
                // 转成 LRC，界面按时间轴逐行显示。
                val lrc = buildString {
                    items.forEach { line ->
                        val obj = line.jsonObject
                        val from = obj["from"]?.jsonPrimitive?.contentOrNull
                            ?.toDoubleOrNull() ?: 0.0
                        val content = obj["content"]?.jsonPrimitive?.contentOrNull.orEmpty()
                        if (content.isNotBlank()) {
                            val min = (from / 60).toInt()
                            val sec = from - min * 60
                            append(
                                "[%02d:%05.2f]%s\n".format(min, sec, content)
                            )
                        }
                    }
                }
                com.rcmiku.ncmapi.utils.DebugLog.append(
                    "bili.lyrics bvid=$bvid subtitles=${subtitles.size} lines=${items.size}"
                )
                PlatformLyric(platform = id, raw = lrc)
            }
        }

    /** B 站的收藏天然是多个收藏夹，按收藏夹分组展示。 */
    override val favoritesAreFolders: Boolean get() = true

    /**
     * B 站「我喜欢」= 全部收藏夹。
     *
     * 每个收藏夹作为一个可点进去的条目，保留用户原本的组织方式，
     * 而不是把所有内容混成一个列表。
     */
    override suspend fun favoriteTracks(
        offset: Int,
        limit: Int,
    ): Result<List<PlatformTrack>> = withContext(Dispatchers.IO) {
        if (!isLoggedIn()) {
            return@withContext Result.failure(IllegalStateException("请先登录哔哩哔哩"))
        }
        runCatching {
            val mid = account().getOrNull()?.userId.orEmpty()
                .ifBlank { sessions.get(id)["DedeUserID"].orEmpty() }
            check(mid.isNotBlank()) { "B 站登录信息缺少用户 ID，请重新登录" }

            val folders = requestJson(
                "https://api.bilibili.com/x/v3/fav/folder/created/list-all",
                mapOf("up_mid" to mid),
            )
            val list = folders["data"]?.jsonObject?.get("list")?.jsonArray.orEmpty()
            com.rcmiku.ncmapi.utils.DebugLog.append(
                "bili.favorites mid=$mid folders=${list.size}"
            )

            // 每个收藏夹映射成一个条目：platformId 存收藏夹 ID，
            // 点进去时用 playlistTracks 取该夹内的音视频。
            list.mapNotNull { element ->
                val o = element as? JsonObject ?: return@mapNotNull null
                val folderId = o["id"]?.jsonPrimitive?.let {
                    it.contentOrNull?.toLongOrNull() ?: it.longOrNull
                } ?: return@mapNotNull null
                val count = o["media_count"]?.jsonPrimitive?.intOrNull ?: 0
                PlatformTrack(
                    platform = this@BilibiliPlatform.id,
                    platformId = "folder:$folderId",
                    name = o["title"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                    // 收藏夹列表接口不返回封面，这里显示数量更有用。
                    artists = "$count 个内容",
                    coverUrl = "",
                    extra = buildMap {
                        put("folderId", folderId.toString())
                        put("isFolder", "1")
                        put("mediaCount", count.toString())
                    },
                )
            }
        }
    }

    override suspend fun setFavorite(track: PlatformTrack, liked: Boolean): Result<Unit> =
        withContext(Dispatchers.IO) {
            if (!isLoggedIn()) {
                return@withContext Result.failure(IllegalStateException("请先登录哔哩哔哩"))
            }
            // 写入收藏需要 csrf（bili_jct），缺失时如实报告。
            val csrf = sessions.get(id)["bili_jct"].orEmpty()
            if (csrf.isBlank()) {
                return@withContext Result.failure(
                    IllegalStateException("B 站登录信息缺少 csrf，请重新登录后再收藏")
                )
            }
            val aid = track.extra["aid"] ?: track.platformId
            runCatching {
                val response = client.get(
                    if (liked) "https://api.bilibili.com/x/v3/fav/resource/deal"
                    else "https://api.bilibili.com/x/v3/fav/resource/deal"
                ) {
                    parameter("rid", aid)
                    parameter("type", "2")
                    parameter("add_media_ids", if (liked) "" else "")
                    parameter("del_media_ids", "")
                    parameter("csrf", csrf)
                    header("Cookie", cookieHeader())
                }
                check(response.status.isSuccess()) { "HTTP ${response.status.value}" }
                Unit
            }
        }

    override suspend fun userPlaylists(
        offset: Int,
        limit: Int,
    ): Result<List<PlatformPlaylist>> = withContext(Dispatchers.IO) {
        if (!isLoggedIn()) {
            return@withContext Result.failure(IllegalStateException("请先登录哔哩哔哩"))
        }
        runCatching {
            val mid = account().getOrNull()?.userId.orEmpty()
            val body = requestJson(
                "https://api.bilibili.com/x/v3/fav/folder/created/list-all",
                mapOf("up_mid" to mid),
            )
            body["data"]?.jsonObject?.get("list")?.jsonArray.orEmpty()
                .mapNotNull { element ->
                    val item = element as? JsonObject ?: return@mapNotNull null
                    val fid = item["id"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
                    PlatformPlaylist(
                        platform = id,
                        platformId = fid,
                        name = item["title"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                        trackCount = item["media_count"]?.jsonPrimitive?.intOrNull ?: 0,
                        isOwnedByUser = true,
                    )
                }
                .drop(offset)
                .take(limit)
        }
    }

    override suspend fun playlistTracks(
        playlistId: String,
        offset: Int,
        limit: Int,
    ): Result<List<PlatformTrack>> = withContext(Dispatchers.IO) {
        runCatching {
            // 收藏夹条目用 folder:<id> 标识，取内容时剥掉前缀。
            val mediaId = playlistId.removePrefix("folder:")
            // 实测 ps 上限是 40：传 50 或 100 会直接返回 code=-400 请求错误，
            // 表现就是"点进去是空的"。这里硬性截断。
            val pageSize = limit.coerceIn(1, 40)
            val page = offset / pageSize + 1
            val body = requestJson(
                "https://api.bilibili.com/x/v3/fav/resource/list",
                mapOf(
                    "media_id" to mediaId,
                    "pn" to page.toString(),
                    "ps" to pageSize.toString(),
                    "platform" to "web",
                ),
            )
            val code = body["code"]?.jsonPrimitive?.intOrNull ?: 0
            // -400 通常是分页参数越界；这里已经截断过 ps，出现说明还有别的问题，
            // 必须报出来而不是返回空列表。
            if (code != 0) {
                throw IllegalStateException(
                    "B 站收藏夹读取失败（$code ${body["message"]?.jsonPrimitive?.contentOrNull.orEmpty()}）"
                )
            }
            val medias = body["data"]?.jsonObject?.get("medias")?.jsonArray.orEmpty()
            com.rcmiku.ncmapi.utils.DebugLog.append(
                "bili.folder media=$mediaId pn=$page ps=$pageSize medias=${medias.size}"
            )
            medias
                .mapNotNull { element ->
                    val item = element as? JsonObject ?: return@mapNotNull null
                    val bvid = item["bvid"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
                    PlatformTrack(
                        platform = this@BilibiliPlatform.id,
                        platformId = bvid,
                        name = item["title"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                        artists = item["upper"]?.jsonObject
                            ?.get("name")?.jsonPrimitive?.contentOrNull.orEmpty(),
                        coverUrl = item["cover"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                        durationMs = (item["duration"]?.jsonPrimitive?.longOrNull ?: 0L) * 1000,
                        extra = buildMap {
                            // aid 是数字型，contentOrNull 取不到，要按整型转字符串。
                            item["id"]?.jsonPrimitive?.let { p ->
                                (p.contentOrNull ?: p.longOrNull?.toString())?.let { put("aid", it) }
                            }
                        },
                    )
                }
        }
    }

    /**
     * B 站没有音乐榜单，用「音乐区热门视频」代替。
     *
     * 取分区 rid=3（音乐）的热门列表，按播放量排序。
     */
    override suspend fun hotTracks(
        offset: Int,
        limit: Int,
    ): Result<List<PlatformTrack>> = withContext(Dispatchers.IO) {
        runCatching {
            val body = requestJson(
                "https://api.bilibili.com/x/web-interface/ranking/v2",
                mapOf("rid" to "3", "type" to "all"),
            )
            body["data"]?.jsonObject?.get("list")?.jsonArray.orEmpty()
                .drop(offset)
                .take(limit)
                .mapNotNull { element ->
                    val item = element as? JsonObject ?: return@mapNotNull null
                    val bvid = item["bvid"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
                    PlatformTrack(
                        platform = id,
                        platformId = bvid,
                        name = item["title"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                        artists = item["owner"]?.jsonObject
                            ?.get("name")?.jsonPrimitive?.contentOrNull.orEmpty(),
                        coverUrl = item["pic"]?.jsonPrimitive?.contentOrNull
                            .orEmpty()
                            .let { if (it.startsWith("//")) "https:$it" else it },
                        durationMs = (item["duration"]?.jsonPrimitive?.longOrNull ?: 0L) * 1000,
                        extra = buildMap {
                            item["aid"]?.jsonPrimitive?.contentOrNull?.let { put("aid", it) }
                        },
                    )
                }
        }
    }

    private suspend fun requestJson(
        url: String,
        params: Map<String, String> = emptyMap(),
    ): JsonObject {
        val response = client.get(url) {
            params.forEach { (key, value) -> parameter(key, value) }
            val cookie = cookieHeader()
            if (cookie.isNotBlank()) header("Cookie", cookie)
        }
        val text = response.bodyAsText()
        check(response.status.isSuccess()) { "HTTP ${response.status.value}" }
        return json.parseToJsonElement(text).jsonObject
    }

    /** B 站搜索返回 "mm:ss" 或 "h:mm:ss"。 */
    private fun parseDuration(raw: String?): Long {
        val text = raw?.trim().orEmpty()
        if (text.isEmpty()) return 0
        val parts = text.split(":").mapNotNull { it.toLongOrNull() }
        return when (parts.size) {
            3 -> (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000
            2 -> (parts[0] * 60 + parts[1]) * 1000
            1 -> parts[0] * 1000
            else -> 0
        }
    }
}
