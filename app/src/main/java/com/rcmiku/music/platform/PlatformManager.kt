package com.rcmiku.music.platform

import android.content.Context
import com.rcmiku.music.data.DataStorePlatformSessionStore
import com.rcmiku.ncmapi.platform.MusicPlatform
import com.rcmiku.ncmapi.platform.PlatformAccountState
import com.rcmiku.ncmapi.platform.PlatformId
import com.rcmiku.ncmapi.platform.PlatformLyric
import com.rcmiku.ncmapi.platform.PlatformPlaylist
import com.rcmiku.ncmapi.platform.PlatformSessionStore
import com.rcmiku.ncmapi.platform.PlatformTrack
import com.rcmiku.ncmapi.platform.PlaybackSource
import com.rcmiku.ncmapi.platform.bilibili.BilibiliPlatform
import com.rcmiku.ncmapi.platform.netease.NeteasePlatform
import com.rcmiku.ncmapi.platform.qq.QqMusicPlatform
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * 多平台统一入口。
 *
 * 职责：
 * 1. 按平台分发到对应实现；
 * 2. 跨平台聚合（"我喜欢的音乐"、多平台搜索）；
 * 3. 播放回退：首选平台拿不到完整音频时，尝试其他已登录平台的同版本歌曲。
 */
object PlatformManager {

    private lateinit var sessions: PlatformSessionStore
    private lateinit var netease: NeteasePlatform
    private lateinit var qq: QqMusicPlatform
    private lateinit var bilibili: BilibiliPlatform

    private val initLock = Mutex()
    private var initialized = false

    fun init(context: Context) {
        if (initialized) return
        sessions = DataStorePlatformSessionStore(context.applicationContext)
        netease = NeteasePlatform(sessions)
        qq = QqMusicPlatform(sessions)
        bilibili = BilibiliPlatform(sessions)
        // 恢复网易云会话（它使用全局 CookieProvider）。
        netease.restoreSession()
        initialized = true
    }

    fun platform(id: PlatformId): MusicPlatform? = when (id) {
        PlatformId.NETEASE -> netease
        PlatformId.QQ -> qq
        PlatformId.BILIBILI -> bilibili
    }

    fun all(): List<MusicPlatform> =
        listOf(netease, qq, bilibili).filter { ::netease.isInitialized }

    fun loggedIn(): List<MusicPlatform> = all().filter { it.isLoggedIn() }

    /** 登录成功后写入会话。 */
    fun saveSession(platform: PlatformId, cookies: Map<String, String>) {
        when (platform) {
            PlatformId.NETEASE -> netease.saveSession(cookies)
            PlatformId.QQ -> qq.saveSession(cookies)
            PlatformId.BILIBILI -> bilibili.saveSession(cookies)
        }
    }

    fun logout(platform: PlatformId) {
        platform(platform)?.logout()
    }

    /** 读取某平台已保存的会话，供启动时恢复或兼容旧存储路径。 */
    fun sessionOf(platform: PlatformId): Map<String, String> =
        if (::sessions.isInitialized) sessions.get(platform) else emptyMap()

    /** 各平台账号状态，用于账号列表。 */
    suspend fun accountStates(): List<PlatformAccountState> = coroutineScope {
        all().map { platform ->
            async { platform.account().getOrElse { PlatformAccountState(platform.id, false, errorMessage = it.message.orEmpty()) } }
        }.map { it.await() }
    }

    /** 多平台搜索：并发请求，单个平台失败不影响其他平台。 */
    suspend fun searchAll(
        keyword: String,
        limitPerPlatform: Int = 20,
        platforms: List<PlatformId> = PlatformId.entries,
    ): Map<PlatformId, Result<List<PlatformTrack>>> = coroutineScope {
        platforms.mapNotNull { id -> platform(id)?.let { id to it } }
            .map { (id, platform) ->
                async {
                    id to platform.searchTracks(keyword, 0, limitPerPlatform)
                }
            }
            .associate { it.await() }
    }

    /**
     * 聚合"我喜欢的音乐"。
     *
     * 只聚合真正读取成功的平台；失败的平台会带上原因，
     * 不会因为某个平台失败就把它的歌当成"没有收藏"。
     */
    suspend fun aggregatedFavorites(
        limitPerPlatform: Int = 50,
    ): Map<PlatformId, Result<List<PlatformTrack>>> = coroutineScope {
        loggedIn().map { platform ->
            async {
                platform.id to platform.favoriteTracks(0, limitPerPlatform)
            }
        }.associate { it.await() }
    }

    /**
     * 解析播放地址，并在首选平台失败时尝试其他平台。
     *
     * 只在"明确不可用"时才回退；网络错误也回退，但会把首个失败原因保留下来，
     * 便于界面告诉用户到底发生了什么。
     */
    suspend fun resolvePlayback(
        track: PlatformTrack,
        preferredQuality: String,
        allowCrossPlatformFallback: Boolean = true,
    ): PlaybackSource {
        val primary = platform(track.platform)
            ?: return PlaybackSource.Failed("未找到该平台的实现", track.platform)

        val first = primary.resolvePlayback(track, preferredQuality)
            .getOrElse { PlaybackSource.Failed(it.message ?: "请求失败", track.platform) }

        // 拿到完整音频就不用回退。
        if (first is PlaybackSource.Full) return first

        if (!allowCrossPlatformFallback) return first

        // 默认播放最接近的候选；界面上会同时列出其他版本供用户切换。
        val substitutes = findSubstitutes(track)
        if (substitutes.isEmpty()) {
            com.rcmiku.ncmapi.utils.DebugLog.append(
                "fallback miss: ${track.platform.key} name=${track.name}"
            )
            return first
        }
        for (candidate in substitutes) {
            val provider = platform(candidate.platform) ?: continue
            val resolved = provider.resolvePlayback(candidate.track, preferredQuality)
                .getOrNull()
            if (resolved is PlaybackSource.Full) {
                com.rcmiku.ncmapi.utils.DebugLog.append(
                    "fallback hit: ${track.platform.key} -> ${candidate.platform.key} " +
                        "name=${track.name} cand=${candidate.track.name} score=${candidate.score}"
                )
                // 保留原始失败原因，同时标注实际来源，界面据此提示用户换了源。
                // substitutedTrack 让歌词/收藏/播放上报都针对真正在播的平台。
                // extra 里带上原曲名，B 站视频没有歌词时可以据此借歌词。
                val enriched = candidate.track.copy(
                    extra = candidate.track.extra + mapOf(
                        "originalName" to track.name,
                        "originalArtists" to track.artists,
                    ),
                )
                return resolved.copy(
                    servedBy = candidate.platform,
                    substitutedFrom = track.platform,
                    substitutedTrack = enriched,
                )
            }
        }

        com.rcmiku.ncmapi.utils.DebugLog.append(
            "fallback miss: ${track.platform.key} name=${track.name} " +
                "tried=${substitutes.size}"
        )
        return first
    }

    /** 一个可切换的替代版本。 */
    data class SubstituteCandidate(
        val platform: PlatformId,
        val track: PlatformTrack,
        val score: Int,
    )

    /**
     * 找出其他平台上与目标歌曲相似的版本，按匹配度降序。
     *
     * 只做搜索和打分，不解析播放地址——解析很慢，
     * 要等用户真正选择或需要自动播放时才做。
     *
     * B 站即使未登录也参与：它的搜索与播放都不需要账号。
     *
     * @param onlyPlatform 只在该平台内查找。换源到某个平台后，
     *   用户想换的通常是**同一平台**的其他版本（其他平台的同名曲多半同样播不了）。
     */
    suspend fun findSubstitutes(
        track: PlatformTrack,
        onlyPlatform: PlatformId? = null,
        limit: Int = 8,
    ): List<SubstituteCandidate> = withContext(Dispatchers.IO) {
        val alternatives = all().filter { platform ->
            platform.id != track.platform &&
                (onlyPlatform == null || platform.id == onlyPlatform) &&
                (platform.isLoggedIn() || platform.id == PlatformId.BILIBILI)
        }
        val found = mutableListOf<SubstituteCandidate>()
        for (alternative in alternatives) {
            val candidates = runCatching {
                alternative.searchTracks("${track.name} ${track.artists}", 0, 10)
            }.getOrNull()?.getOrNull().orEmpty()
            candidates.forEach { candidate ->
                val score = matchScore(track, candidate)
                if (score >= 0) {
                    found.add(
                        SubstituteCandidate(
                            platform = alternative.id,
                            track = candidate,
                            score = score,
                        )
                    )
                }
            }
        }
        found.sortedByDescending { it.score }.take(limit)
    }

    /**
     * 判断候选是否与目标歌曲是同一个版本，返回分数（-1 表示不匹配）。
     *
     * 各平台命名差异很大：网易云/QQ 是「歌名」，B 站是「视频标题」。
     * 因此不能要求完全相等，改为：
     * 1. 标题包含歌名（归一化后比较）
     * 2. 时长相差 5 秒以内（任一方未知时放行）
     * 3. 标题包含原唱者名则加分
     * 4. 标题越长越可能是合集或教程，扣分
     */
    private fun matchScore(track: PlatformTrack, candidate: PlatformTrack): Int {
        val targetName = normalizeForMatch(track.name)
        val candName = normalizeForMatch(candidate.name)
        if (targetName.isBlank() || candName.isBlank()) return -1

        val exact = candName == targetName
        if (!exact && !candName.contains(targetName)) return -1

        val durationOk = track.durationMs == 0L ||
            candidate.durationMs == 0L ||
            kotlin.math.abs(candidate.durationMs - track.durationMs) < 5_000
        if (!durationOk) return -1

        var score = if (exact) 100 else 50
        val artist = normalizeForMatch(track.artists)
        if (artist.isNotBlank() && candName.contains(artist)) score += 30
        // 合集/教程类标题通常很长，压低其优先级。
        score -= (candName.length / 20).coerceAtMost(15)
        return score
    }

    /** 去掉标点、括号内容与空白，只保留文字和数字，便于跨平台比较。 */
    private fun normalizeForMatch(raw: String): String = raw
        .replace(Regex("[《》【】\\[\\]（）()「」『』<>\"'—\\-|｜·,，.。!！?？:：;；/\\\\]"), "")
        .replace(Regex("\\s+"), "")
        .lowercase()

    suspend fun lyrics(track: PlatformTrack): Result<PlatformLyric> =
        platform(track.platform)?.lyrics(track)
            ?: Result.failure(IllegalStateException("未找到该平台的实现"))

    /**
     * 用歌名去网易云找同一首歌的歌词。
     *
     * B 站没有音乐歌词接口，视频字幕又大多没有，
     * 这时按原曲名借一份歌词比让面板空着有用。
     */
    suspend fun borrowLyricFromNetease(name: String, artists: String): String? =
        withContext(Dispatchers.IO) {
            if (name.isBlank()) return@withContext null
            val keyword = listOf(name, artists).filter { it.isNotBlank() }.joinToString(" ")
            val hits = runCatching {
                netease.searchTracks(keyword, 0, 5)
            }.getOrNull()?.getOrNull().orEmpty()
            for (hit in hits) {
                val id = hit.platformId.toLongOrNull() ?: continue
                val text = runCatching {
                    com.rcmiku.ncmapi.api.player.PlayerApi.songLyric(id)
                }.getOrNull()?.getOrNull()?.lrc?.lyric
                if (!text.isNullOrBlank()) {
                    com.rcmiku.ncmapi.utils.DebugLog.append(
                        "lyric borrow hit: $name -> netease id=$id"
                    )
                    return@withContext text
                }
            }
            com.rcmiku.ncmapi.utils.DebugLog.append("lyric borrow miss: $name")
            null
        }

    suspend fun setFavorite(track: PlatformTrack, liked: Boolean): Result<Unit> =
        platform(track.platform)?.setFavorite(track, liked)
            ?: Result.failure(IllegalStateException("未找到该平台的实现"))

    suspend fun userPlaylists(
        platformId: PlatformId,
        offset: Int = 0,
        limit: Int = 50,
    ): Result<List<PlatformPlaylist>> =
        platform(platformId)?.userPlaylists(offset, limit)
            ?: Result.failure(IllegalStateException("未找到该平台的实现"))

    suspend fun playlistTracks(
        platformId: PlatformId,
        playlistId: String,
        offset: Int = 0,
        limit: Int = 100,
    ): Result<List<PlatformTrack>> =
        platform(platformId)?.playlistTracks(playlistId, offset, limit)
            ?: Result.failure(IllegalStateException("未找到该平台的实现"))

    /** 某平台的热门 / 榜单。 */
    suspend fun hotTracks(
        platformId: PlatformId,
        offset: Int = 0,
        limit: Int = 50,
    ): Result<List<PlatformTrack>> =
        platform(platformId)?.hotTracks(offset, limit)
            ?: Result.failure(IllegalStateException("未找到该平台的实现"))

    /** 某平台当前账号的收藏 / 我喜欢。 */
    suspend fun favorites(
        platformId: PlatformId,
        offset: Int = 0,
        limit: Int = 50,
    ): Result<List<PlatformTrack>> =
        platform(platformId)?.favoriteTracks(offset, limit)
            ?: Result.failure(IllegalStateException("未找到该平台的实现"))
}
