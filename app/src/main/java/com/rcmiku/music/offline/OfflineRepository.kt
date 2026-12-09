package com.rcmiku.music.offline

import android.content.Context
import com.rcmiku.ncmapi.platform.PlatformId
import com.rcmiku.ncmapi.platform.PlatformTrack
import com.rcmiku.ncmapi.platform.PlaybackSource
import com.rcmiku.ncmapi.utils.json
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/** 一条已下载的记录。 */
@Serializable
data class OfflineTrack(
    val platformKey: String,
    val platformId: String,
    val name: String,
    val artists: String,
    val album: String = "",
    val coverUrl: String = "",
    val durationMs: Long = 0,
    /** 相对于离线目录的文件名。 */
    val fileName: String,
    val bytes: Long = 0,
    val qualityLabel: String = "",
    val downloadedAt: Long = 0,
) {
    val platform: PlatformId? get() = PlatformId.fromKey(platformKey)

    fun toPlatformTrack(): PlatformTrack? {
        val p = platform ?: return null
        return PlatformTrack(
            platform = p,
            platformId = platformId,
            name = name,
            artists = artists,
            album = album,
            coverUrl = coverUrl,
            durationMs = durationMs,
        )
    }
}

/** 下载进度，用于界面显示。 */
sealed interface DownloadState {
    data object Idle : DownloadState
    data class Running(val trackName: String, val percent: Int) : DownloadState
    data class Done(val trackName: String) : DownloadState
    data class Failed(val trackName: String, val message: String) : DownloadState
}

/**
 * 离线音乐仓库。
 *
 * 只保存"已经成功拿到的完整音频"：试听片段、会员受限歌曲不会写入离线库，
 * 否则用户会以为下载成功却只能听 30 秒。
 */
class OfflineRepository(private val context: Context) {

    private val dir: File
        get() = File(context.filesDir, "offline").apply { mkdirs() }

    private val indexFile: File
        get() = File(dir, "index.json")

    private val _tracks = MutableStateFlow<List<OfflineTrack>>(emptyList())
    val tracks: StateFlow<List<OfflineTrack>> = _tracks.asStateFlow()

    private val _downloadState = MutableStateFlow<DownloadState>(DownloadState.Idle)
    val downloadState: StateFlow<DownloadState> = _downloadState.asStateFlow()

    suspend fun load() = withContext(Dispatchers.IO) {
        val list = runCatching {
            if (!indexFile.exists()) emptyList()
            else json.decodeFromString<List<OfflineTrack>>(indexFile.readText())
        }.getOrDefault(emptyList())
        // 文件被外部删除时，索引也要同步清理，避免出现点了播不了的条目。
        _tracks.value = list.filter { File(dir, it.fileName).exists() }
    }

    fun isDownloaded(track: PlatformTrack): Boolean =
        _tracks.value.any { it.platformKey == track.platform.key && it.platformId == track.platformId }

    fun localFile(track: PlatformTrack): File? {
        val entry = _tracks.value.firstOrNull {
            it.platformKey == track.platform.key && it.platformId == track.platformId
        } ?: return null
        return File(dir, entry.fileName).takeIf { it.exists() }
    }

    /**
     * 下载一首歌。
     *
     * [source] 必须已经是完整音频；调用方负责先用 PlatformManager 解析并判断类型。
     */
    suspend fun download(
        track: PlatformTrack,
        source: PlaybackSource.Full,
    ): Result<OfflineTrack> = withContext(Dispatchers.IO) {
        val safeName = buildFileName(track, source)
        val target = File(dir, safeName)
        _downloadState.value = DownloadState.Running(track.name, 0)
        try {
            val bytes = fetch(source.url) { percent ->
                _downloadState.value = DownloadState.Running(track.name, percent)
            }
            if (bytes.isEmpty()) throw IOException("下载内容为空")
            target.writeBytes(bytes)

            val entry = OfflineTrack(
                platformKey = track.platform.key,
                platformId = track.platformId,
                name = track.name,
                artists = track.artists,
                album = track.album,
                coverUrl = track.coverUrl,
                durationMs = track.durationMs,
                fileName = safeName,
                bytes = bytes.size.toLong(),
                qualityLabel = source.qualityLabel,
                downloadedAt = System.currentTimeMillis(),
            )
            val updated = _tracks.value.filterNot {
                it.platformKey == entry.platformKey && it.platformId == entry.platformId
            } + entry
            _tracks.value = updated
            persist(updated)
            _downloadState.value = DownloadState.Done(track.name)
            Result.success(entry)
        } catch (error: Exception) {
            target.delete()
            _downloadState.value = DownloadState.Failed(track.name, error.message ?: "下载失败")
            Result.failure(error)
        }
    }

    suspend fun remove(track: OfflineTrack) = withContext(Dispatchers.IO) {
        File(dir, track.fileName).delete()
        val updated = _tracks.value.filterNot {
            it.platformKey == track.platformKey && it.platformId == track.platformId
        }
        _tracks.value = updated
        persist(updated)
    }

    suspend fun totalBytes(): Long = withContext(Dispatchers.IO) {
        _tracks.value.sumOf { it.bytes }
    }

    private fun persist(list: List<OfflineTrack>) {
        runCatching { indexFile.writeText(json.encodeToString(list)) }
    }

    private fun buildFileName(track: PlatformTrack, source: PlaybackSource.Full): String {
        val ext = source.format.ifBlank {
            source.url.substringAfterLast('.', "mp3").substringBefore('?').take(4)
        }.lowercase().ifBlank { "mp3" }
        val base = "${track.platform.key}_${track.platformId}".replace(Regex("[^A-Za-z0-9_.-]"), "_")
        return "$base.$ext"
    }

    private fun fetch(url: String, onProgress: (Int) -> Unit): ByteArray {
        val connection = (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 30_000
            instanceFollowRedirects = true
            setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 13)")
        }
        try {
            val total = connection.contentLengthLong
            connection.inputStream.use { input ->
                val buffer = ByteArray(64 * 1024)
                val out = java.io.ByteArrayOutputStream()
                var read: Int
                while (input.read(buffer).also { read = it } > 0) {
                    out.write(buffer, 0, read)
                    if (total > 0) {
                        onProgress(((out.size() * 100L) / total).toInt().coerceIn(0, 100))
                    }
                }
                return out.toByteArray()
            }
        } finally {
            connection.disconnect()
        }
    }
}
