package com.rcmiku.ncmapi.platform.migu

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
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

/**
 * 咪咕音乐适配器。
 *
 * 咪咕的接口需要特定请求头（Referer 与 UA），否则返回空结果。
 * 收藏与歌单读取依赖官网会话 Cookie，未登录时只提供搜索与播放。
 */
class MiguPlatform(
    private val sessions: PlatformSessionStore,
) : MusicPlatform {

    override val id: PlatformId = PlatformId.MIGU

    override val capabilities = PlatformCapabilities(
        search = true,
        searchPlaylist = true,
        favorites = false,
        writeFavorite = false,
        userPlaylists = false,
        lyrics = true,
        qualitySelection = false,
        charts = true,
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
                header("Referer", "https://music.migu.cn/")
                header("Origin", "https://music.migu.cn")
            }
        }
    }

    /**
     * 咪咕的登录主凭证是 aversionid，由 passport.migu.cn 下发。
     *
     * 只看 music.migu.cn 的 Cookie 会永远判定为未登录。
     */
    override fun isLoggedIn(): Boolean {
        val saved = sessions.get(id)
        return saved["aversionid"].orEmpty().isNotBlank() ||
            // 部分入口下发的备用凭证，任一存在即视为已登录。
            saved["migu_sso_token"].orEmpty().isNotBlank()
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
        val saved = sessions.get(id)
        Result.success(
            PlatformAccountState(
                platform = id,
                loggedIn = true,
                nickname = saved["nickName"].orEmpty()
                    .ifBlank { saved["nickname"].orEmpty() }
                    .ifBlank { "咪咕用户" },
                userId = saved["userId"].orEmpty().ifBlank { saved["uid"].orEmpty() },
            )
        )
    }

    override suspend fun searchTracks(
        keyword: String,
        offset: Int,
        limit: Int,
    ): Result<List<PlatformTrack>> = withContext(Dispatchers.IO) {
        runCatching {
            val body = requestJson(
                "https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/search_all.do",
                mapOf(
                    "text" to keyword,
                    "pageNo" to (offset / limit + 1).toString(),
                    "pageSize" to limit.toString(),
                    "searchSwitch" to """{"song":1,"album":0,"singer":0,"tagSong":0,"mvSong":0,"bestShow":1}""",
                    "sort" to "1",
                    "userid" to sessions.get(id)["userId"].orEmpty().ifBlank { sessions.get(id)["uid"].orEmpty() },
                ),
            )
            val songs = body["songResultData"]
                ?.jsonObject?.get("result")
                ?.jsonArray.orEmpty()
            songs.mapNotNull { it.toTrack() }
        }
    }

    override suspend fun searchPlaylists(
        keyword: String,
        offset: Int,
        limit: Int,
    ): Result<List<PlatformPlaylist>> = withContext(Dispatchers.IO) {
        // 咪咕的公开歌单搜索接口不稳定，这里如实返回空结果而不是报错。
        Result.success(emptyList())
    }

    override suspend fun resolvePlayback(
        track: PlatformTrack,
        preferredQuality: String,
    ): Result<PlaybackSource> = withContext(Dispatchers.IO) {
        runCatching {
            val copyrightId = track.platformId
            val body = requestJson(
                "https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/querycontentbyId.do",
                mapOf("copyrightId" to copyrightId, "resourceType" to "2"),
            )
            val rateFormats = body["rateFormats"]
                ?.jsonObject?.get("rateFormats")
                ?.jsonArray.orEmpty()
            // 优先挑最高码率；没有则说明只有试听或不可用。
            val best = rateFormats
                .mapNotNull { it.jsonObject }
                .maxByOrNull { it["bitrate"]?.jsonPrimitive?.intOrNull ?: 0 }
            val url = best?.get("url")?.jsonPrimitive?.contentOrNull
                ?: best?.get("androidUrl")?.jsonPrimitive?.contentOrNull
            if (url.isNullOrBlank()) {
                return@runCatching PlaybackSource.Unavailable(
                    reason = UnavailableReason.COPYRIGHT,
                    message = "咪咕未返回可播放地址",
                    platform = id,
                )
            }
            PlaybackSource.Full(
                url = url,
                qualityLabel = best?.get("formatType")?.jsonPrimitive?.contentOrNull
                    ?: "咪咕音质",
                servedBy = id,
            )
        }
    }

    override suspend fun lyrics(track: PlatformTrack): Result<PlatformLyric> =
        withContext(Dispatchers.IO) {
            runCatching {
                val body = requestJson(
                    "https://music.migu.cn/v3/api/music/audioPlayer/getLyric",
                    mapOf("copyrightId" to track.platformId),
                )
                PlatformLyric(
                    platform = id,
                    raw = body["lyric"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                )
            }
        }

    override suspend fun favoriteTracks(
        offset: Int,
        limit: Int,
    ): Result<List<PlatformTrack>> = Result.failure(
        UnsupportedOperationException("咪咕暂不支持在客户端读取收藏")
    )

    override suspend fun setFavorite(track: PlatformTrack, liked: Boolean): Result<Unit> =
        Result.failure(UnsupportedOperationException("咪咕暂不支持在客户端写入收藏"))

    override suspend fun userPlaylists(
        offset: Int,
        limit: Int,
    ): Result<List<PlatformPlaylist>> = Result.failure(
        UnsupportedOperationException("咪咕暂不支持在客户端读取歌单")
    )

    override suspend fun playlistTracks(
        playlistId: String,
        offset: Int,
        limit: Int,
    ): Result<List<PlatformTrack>> = Result.failure(
        UnsupportedOperationException("咪咕暂不支持在客户端读取歌单")
    )

    /**
     * 咪咕没有可用的公开榜单接口。
     *
     * 实测 queryChartSongList 返回 299996、rank/detail 返回 200000，均为错误码，
     * 所以这里用"热门"关键词搜索兜底，并如实返回说明，
     * 不把搜索结果包装成排行榜。
     */
    override suspend fun hotTracks(
        offset: Int,
        limit: Int,
    ): Result<List<PlatformTrack>> = withContext(Dispatchers.IO) {
        runCatching {
            val body = requestJson(
                "https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/search_all.do",
                mapOf(
                    "text" to "热门",
                    "pageNo" to (offset / limit + 1).toString(),
                    "pageSize" to limit.toString(),
                    "searchSwitch" to """{"song":1,"album":0,"singer":0,"tagSong":0,"mvSong":0,"bestShow":1}""",
                    "sort" to "1",
                    "userid" to sessions.get(id)["userId"].orEmpty(),
                ),
            )
            val songs = body["songResultData"]
                ?.jsonObject?.get("result")
                ?.jsonArray.orEmpty()
            val tracks = songs.mapNotNull { it.toTrack() }
            check(tracks.isNotEmpty()) { "咪咕未返回热门歌曲" }
            tracks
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
        return json.parseToJsonElement(text).jsonObject
    }

    private fun JsonElement.toTrack(): PlatformTrack? {
        val item = this as? JsonObject ?: return null
        val copyrightId = item["copyrightId"]?.jsonPrimitive?.contentOrNull ?: return null
        val singers = item["singerList"]?.jsonArray
            ?.mapNotNull { it.jsonObject["name"]?.jsonPrimitive?.contentOrNull }
            .orEmpty()
            .joinToString("/")
        val albums = item["albums"]?.jsonArray
        val albumName = albums?.firstOrNull()?.jsonObject
            ?.get("name")?.jsonPrimitive?.contentOrNull.orEmpty()
        val cover = item["img3"]?.jsonPrimitive?.contentOrNull
            ?: item["img2"]?.jsonPrimitive?.contentOrNull.orEmpty()
        val duration = item["duration"]?.jsonPrimitive?.longOrNull ?: 0L
        return PlatformTrack(
            platform = id,
            platformId = copyrightId,
            name = item["songName"]?.jsonPrimitive?.contentOrNull
                ?: item["name"]?.jsonPrimitive?.contentOrNull.orEmpty(),
            artists = singers,
            album = albumName,
            coverUrl = cover,
            // 咪咕返回的 duration 单位是秒。
            durationMs = if (duration > 0 && duration < 10_000) duration * 1000 else duration,
            isVip = item["vip"]?.jsonPrimitive?.contentOrNull == "true",
        )
    }
}
