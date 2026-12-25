package com.rcmiku.ncmapi.platform.netease

import com.rcmiku.ncmapi.api.UNBLOCK_BASE_URL
import com.rcmiku.ncmapi.api.account.AccountApi
import com.rcmiku.ncmapi.api.apiGet
import com.rcmiku.ncmapi.api.account.UserPlaylistType
import com.rcmiku.ncmapi.api.player.PlayerApi
import com.rcmiku.ncmapi.api.player.SongLevel
import com.rcmiku.ncmapi.api.playlist.PlaylistApi
import com.rcmiku.ncmapi.api.search.SearchApi
import com.rcmiku.ncmapi.api.search.SearchType
import com.rcmiku.ncmapi.model.Song
import com.rcmiku.ncmapi.model.SongDetailResponse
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
import com.rcmiku.ncmapi.utils.CookieKeys
import com.rcmiku.ncmapi.utils.CookieProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 网易云音乐适配器。
 *
 * 复用已有的 ncmapi（WEAPI/EAPI 加密、登录 Cookie），把结果转换成统一的
 * [PlatformTrack]，让上层不用关心网易云的字段结构。
 */
class NeteasePlatform(
    private val sessions: PlatformSessionStore,
) : MusicPlatform {

    override val id: PlatformId = PlatformId.NETEASE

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

    override fun isLoggedIn(): Boolean = CookieProvider.isLoggedIn()

    /** 从持久化会话恢复登录状态，应用启动时调用一次。 */
    fun restoreSession() {
        val saved = sessions.get(id)
        if (saved[CookieKeys.MUSIC_U] != null) CookieProvider.init(saved)
    }

    /** 登录成功后由登录页调用，写入会话。 */
    fun saveSession(cookieMap: Map<String, String>) {
        CookieProvider.init(cookieMap)
        sessions.put(id, cookieMap)
    }

    override fun logout() {
        CookieProvider.clear()
        sessions.clear(id)
    }

    override suspend fun account(): Result<PlatformAccountState> =
        withContext(Dispatchers.IO) {
            if (!isLoggedIn()) {
                return@withContext Result.success(
                    PlatformAccountState(id, loggedIn = false)
                )
            }
            AccountApi.account().map { batch ->
                val profile = batch.profile
                PlatformAccountState(
                    platform = id,
                    loggedIn = true,
                    nickname = profile?.nickname.orEmpty(),
                    avatarUrl = profile?.avatarUrl.orEmpty(),
                    userId = profile?.userId?.toString().orEmpty(),
                    vipLabel = if ((profile?.vipType ?: 0) != 0) "VIP" else "",
                )
            }.recoverCatching { error ->
                // 会话失效时如实报告，避免界面显示"已登录"却读不到数据。
                PlatformAccountState(
                    platform = id,
                    loggedIn = false,
                    errorMessage = error.message ?: "登录状态已失效",
                )
            }
        }

    override suspend fun searchTracks(
        keyword: String,
        offset: Int,
        limit: Int,
    ): Result<List<PlatformTrack>> = withContext(Dispatchers.IO) {
        SearchApi.search(offset, limit, keyword, SearchType.Song)
            .map { wrapper ->
                wrapper.data.resources.mapNotNull { it.song?.toPlatformTrack() }
            }
    }

    override suspend fun searchPlaylists(
        keyword: String,
        offset: Int,
        limit: Int,
    ): Result<List<PlatformPlaylist>> = withContext(Dispatchers.IO) {
        SearchApi.search(offset, limit, keyword, SearchType.Playlist)
            .map { wrapper ->
                wrapper.data.resources.mapNotNull { it.playlist }.map { playlist ->
                    PlatformPlaylist(
                        platform = id,
                        platformId = playlist.id.toString(),
                        name = playlist.name,
                        coverUrl = playlist.coverImgUrl,
                        trackCount = playlist.trackCount,
                        creatorName = playlist.creator?.nickname.orEmpty(),
                    )
                }
            }
    }

    override suspend fun resolvePlayback(
        track: PlatformTrack,
        preferredQuality: String,
    ): Result<PlaybackSource> = withContext(Dispatchers.IO) {
        val level = preferredQuality.toSongLevel()
        val raw = PlayerApi.songPlayUrlV1(track.platformId, level).getOrNull()
        val item = raw?.data?.firstOrNull()
        val url = item?.url

        if (url.isNullOrBlank()) {
            return@withContext Result.success(
                PlaybackSource.Unavailable(
                    reason = UnavailableReason.COPYRIGHT,
                    message = "网易云未返回可播放地址",
                    platform = id,
                )
            )
        }

        // 试听判定：平台明确返回 freeTrialInfo，或返回的时长明显是片段。
        val trialInfo = item.freeTrialInfo
        val hasTrialMarker = trialInfo != null &&
            trialInfo !is kotlinx.serialization.json.JsonNull
        val isTrial = hasTrialMarker || (item.time in 1..60_000)
        val label = item.br.takeIf { it > 0 }?.let { "${it / 1000} kbps" } ?: level.label

        Result.success(
            if (isTrial) {
                PlaybackSource.Trial(
                    url = url,
                    qualityLabel = label,
                    trialSeconds = (item.time / 1000).toInt(),
                    servedBy = id,
                )
            } else {
                PlaybackSource.Full(
                    url = url,
                    qualityLabel = label,
                    bitrateKbps = item.br / 1000,
                    servedBy = id,
                )
            }
        )
    }

    override suspend fun lyrics(track: PlatformTrack): Result<PlatformLyric> =
        withContext(Dispatchers.IO) {
            val songId = track.platformId.toLongOrNull()
                ?: return@withContext Result.failure(IllegalArgumentException("无效的歌曲 ID"))
            PlayerApi.songLyric(songId).map { response ->
                PlatformLyric(
                    platform = this@NeteasePlatform.id,
                    raw = response.lrc?.lyric.orEmpty(),
                    translated = response.tlyric?.lyric.orEmpty(),
                )
            }
        }

    /**
     * 网易云「我喜欢」。
     *
     * 喜欢接口只返回 ID 列表，不带歌曲信息，必须再用 song/detail 补全，
     * 否则界面上只能显示"未知歌曲 / 未知歌手"。
     */
    override suspend fun favoriteTracks(
        offset: Int,
        limit: Int,
    ): Result<List<PlatformTrack>> = withContext(Dispatchers.IO) {
        AccountApi.favoriteSongIds().mapCatching { response ->
            val pageIds = response.ids.drop(offset).take(limit)
            if (pageIds.isEmpty()) return@mapCatching emptyList()
            val details = songDetails(pageIds)
            if (details.isEmpty()) {
                // 详情接口失败时不能让整个列表消失。
                // 退回只带 ID 的条目，至少保留数量和可播放性，
                // 界面会显示为未命名而不是"没有收藏"。
                return@mapCatching pageIds.map { songId ->
                    PlatformTrack(
                        platform = id,
                        platformId = songId.toString(),
                        name = "未命名歌曲",
                        artists = "",
                    )
                }
            }
            // 详情接口不保证顺序与请求一致，按原 ID 顺序回填。
            val byId = details.associateBy { it.id }
            pageIds.mapNotNull { byId[it]?.toPlatformTrack() }
                .ifEmpty { details.map { it.toPlatformTrack() } }
        }
    }

    /**
     * 按 ID 批量取歌曲详情。
     *
     * 必须用 /api/v3/song/detail：老接口 /api/song/detail 返回的是
     * artists / album / duration 这套旧字段，而 Song 模型用的是
     * ar / al / dt，直接反序列化会全部落到默认值（名字和歌手都空）。
     */
    private suspend fun songDetails(ids: List<Long>): List<Song> {
        if (ids.isEmpty()) return emptyList()
        val result = mutableListOf<Song>()
        ids.chunked(200).forEach { chunk ->
            val payload = chunk.joinToString(",", "[", "]") { """{"id":$it}""" }
            val parsed = apiGet<SongDetailResponse>(
                "/v3/song/detail",
                mapOf("c" to payload),
            ).getOrNull()
            parsed?.songs?.let { result.addAll(it) }
        }
        return result
    }

    override suspend fun setFavorite(track: PlatformTrack, liked: Boolean): Result<Unit> =
        withContext(Dispatchers.IO) {
            val songId = track.platformId.toLongOrNull()
                ?: return@withContext Result.failure(IllegalArgumentException("无效的歌曲 ID"))
            val userId = account().getOrNull()?.userId?.toLongOrNull()
                ?: return@withContext Result.failure(IllegalStateException("请先登录网易云音乐"))
            AccountApi.songLike(liked, songId, userId).map { }
        }

    override suspend fun userPlaylists(
        offset: Int,
        limit: Int,
    ): Result<List<PlatformPlaylist>> = withContext(Dispatchers.IO) {
        val userId = account().getOrNull()?.userId?.toLongOrNull()
            ?: return@withContext Result.failure(IllegalStateException("请先登录网易云音乐"))
        AccountApi.userPlaylist(
            userId,
            UserPlaylistType.CREATE,
            offset = offset,
            limit = limit,
        )
            .map { response ->
                response.data.playlist.map { playlist ->
                    PlatformPlaylist(
                        platform = id,
                        platformId = playlist.id.toString(),
                        name = playlist.name,
                        coverUrl = playlist.coverImgUrl,
                        trackCount = playlist.trackCount,
                        creatorName = playlist.creator?.nickname.orEmpty(),
                        isOwnedByUser = true,
                    )
                }
            }
    }

    override suspend fun playlistTracks(
        playlistId: String,
        offset: Int,
        limit: Int,
    ): Result<List<PlatformTrack>> = withContext(Dispatchers.IO) {
        val id = playlistId.toLongOrNull() ?: 0L
        PlaylistApi.playlistDetail(id, limit.coerceAtLeast(1)).map { response ->
            response.playlist.getAllTracks().drop(offset).take(limit).map { it.toPlatformTrack() }
        }
    }

    /**
     * 网易云热门：取「飙升榜」歌单。
     *
     * 榜单 ID 19723756 是网易云固定的飙升榜，取它的曲目作为热门。
     */
    override suspend fun hotTracks(
        offset: Int,
        limit: Int,
    ): Result<List<PlatformTrack>> = withContext(Dispatchers.IO) {
        PlaylistApi.playlistDetail(19723756L, limit.coerceAtLeast(1)).map { response ->
            response.playlist.getAllTracks().drop(offset).take(limit).map { it.toPlatformTrack() }
        }
    }

    private fun Song.toPlatformTrack() = PlatformTrack(
        platform = this@NeteasePlatform.id,
        platformId = this.id.toString(),
        name = this.name,
        artists = this.ar.joinToString("/") { it.name },
        album = this.al.name,
        albumId = this.al.id.toString(),
        coverUrl = this.al.picUrl,
        durationMs = this.dt,
        isVip = this.fee == 1 || this.fee == 4,
    )

    private fun String.toSongLevel(): SongLevel = when (this) {
        "standard" -> SongLevel.STANDARD
        "higher" -> SongLevel.HIGHER
        "exhigh" -> SongLevel.EXHIGH
        "lossless" -> SongLevel.LOSSLESS
        "hires" -> SongLevel.HIRES
        else -> SongLevel.EXHIGH
    }

    private val SongLevel.label: String
        get() = when (this) {
            SongLevel.STANDARD -> "标准"
            SongLevel.HIGHER -> "高"
            SongLevel.EXHIGH -> "极高"
            SongLevel.LOSSLESS -> "无损"
            SongLevel.HIRES -> "Hi-Res"
        }
}
