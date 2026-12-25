package com.rcmiku.music.offline

import android.content.Context
import com.rcmiku.ncmapi.platform.PlatformId
import com.rcmiku.ncmapi.platform.PlatformTrack
import com.rcmiku.ncmapi.platform.PlaybackSource
import com.rcmiku.ncmapi.utils.json
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import java.io.File
import java.io.FileOutputStream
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
class OfflineRepository private constructor(private val context: Context) {

    companion object {
        @Volatile
        private var instance: OfflineRepository? = null

        /** 全应用共用一份索引：歌曲菜单、离线页和下载任务看到的是同一组数据。 */
        fun getInstance(context: Context): OfflineRepository {
            instance?.let { return it }
            return synchronized(this) {
                instance ?: OfflineRepository(context.applicationContext).also { repo ->
                    instance = repo
                    repo.scope.launch { runCatching { repo.load() } }
                }
            }
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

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
        onProgress: (Int) -> Unit = {},
    ): Result<OfflineTrack> = withContext(Dispatchers.IO) {
        val safeName = buildFileName(track, source)
        val target = File(dir, safeName)
        val part = File(dir, "$safeName.part")
        val previous = _tracks.value
        _downloadState.value = DownloadState.Running(track.name, 0)
        var savedTarget = false
        try {
            fetchToFile(source.url, part) { percent ->
                _downloadState.value = DownloadState.Running(track.name, percent)
                onProgress(percent)
            }
            val bytes = part.length()
            if (bytes <= 0) throw IOException("下载内容为空")
            if (target.exists()) target.delete()
            if (!part.renameTo(target)) throw IOException("保存下载文件失败")
            savedTarget = true

            val entry = OfflineTrack(
                platformKey = track.platform.key,
                platformId = track.platformId,
                name = track.name,
                artists = track.artists,
                album = track.album,
                coverUrl = track.coverUrl,
                durationMs = track.durationMs,
                fileName = safeName,
                bytes = bytes,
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
            _tracks.value = previous
            if (savedTarget) target.delete()
            _downloadState.value = DownloadState.Failed(track.name, error.message ?: "下载失败")
            Result.failure(error)
        }
    }

    suspend fun remove(track: OfflineTrack) = withContext(Dispatchers.IO) {
        File(dir, track.fileName).delete()
        val updated = _tracks.value.filterNot {
            it.platformKey == track.platformKey && it.platformId == track.platformId
        }
        persist(updated)
        _tracks.value = updated
    }

    suspend fun totalBytes(): Long = withContext(Dispatchers.IO) {
        _tracks.value.sumOf { it.bytes }
    }

    private fun persist(list: List<OfflineTrack>) {
        val tmp = File(dir, "index.json.tmp")
        tmp.writeText(json.encodeToString(list))
        if (!tmp.renameTo(indexFile)) {
            indexFile.delete()
            if (!tmp.renameTo(indexFile)) throw IOException("保存离线索引失败")
        }
    }

    private fun buildFileName(track: PlatformTrack, source: PlaybackSource.Full): String {
        val ext = source.format.ifBlank {
            source.url.substringAfterLast('.', "mp3").substringBefore('?').take(4)
        }.lowercase().ifBlank { "mp3" }
        val base = "${track.platform.key}_${track.platformId}".replace(Regex("[^A-Za-z0-9_.-]"), "_")
        return "$base.$ext"
    }

    /** 新建下载连接；[from] 大于 0 时带 Range 从断点续传。 */
    private fun openConnection(url: String, from: Long): HttpURLConnection =
        (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 30_000
            instanceFollowRedirects = true
            setRequestProperty("Accept-Encoding", "identity")
            setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 13)")
            if (from > 0) setRequestProperty("Range", "bytes=$from-")
        }

    /**
     * 流式写入临时文件，支持断点续传。
     *
     * 旧实现把整首歌读进 ByteArray，Hi-Res 歌曲可能占爆内存；现在边读边写，
     * 进程被杀后留下 .part，下次从已有的字节数继续下载。
     */
    private fun fetchToFile(url: String, part: File, onProgress: (Int) -> Unit) {
        var existing = if (part.exists()) part.length() else 0L
        var connection = openConnection(url, existing)
        var code = connection.responseCode

        // 服务器对超出范围的续传返回 416：丢掉残缺文件后从头来一次。
        if (code == 416 && existing > 0) {
            connection.disconnect()
            part.delete()
            existing = 0L
            connection = openConnection(url, 0)
            code = connection.responseCode
        }

        try {
            if (code >= 400) throw IOException("HTTP $code")
            val append = code == HttpURLConnection.HTTP_PARTIAL && existing > 0
            var total = if (append) parseContentRangeTotal(connection.getHeaderField("Content-Range")) else -1L
            if (!append && existing > 0) {
                // 服务器不支持 Range，返回 200：只能从零开始覆盖。
                part.delete()
                existing = 0L
            }
            if (append && total <= 0) {
                val remaining = connection.contentLengthLong
                if (remaining > 0) total = existing + remaining
            }
            if (total <= 0) total = connection.contentLengthLong
            connection.inputStream.use { input ->
                FileOutputStream(part, append).use { output ->
                    val buffer = ByteArray(64 * 1024)
                    var written = existing
                    while (true) {
                        val read = input.read(buffer)
                        if (read < 0) break
                        output.write(buffer, 0, read)
                        written += read
                        if (total > 0) {
                            onProgress(((written * 100L) / total).toInt().coerceIn(0, 100))
                        }
                    }
                    output.flush()
                    if (total > 0 && part.length() != total) {
                        throw IOException("下载不完整：期望 $total 字节，实际 ${part.length()} 字节")
                    }
                }
            }
        } finally {
            connection.disconnect()
        }
    }

    private fun parseContentRangeTotal(header: String?): Long {
        val match = Regex("""/(\d+)\s*$""").find(header.orEmpty()) ?: return -1L
        return match.groupValues[1].toLongOrNull() ?: -1L
    }
}
