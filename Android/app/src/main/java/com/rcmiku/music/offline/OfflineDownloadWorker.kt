package com.rcmiku.music.offline

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.rcmiku.music.MainActivity
import com.rcmiku.music.R
import com.rcmiku.music.constants.audioQualityKey
import com.rcmiku.music.utils.cachedPreference
import com.rcmiku.ncmapi.api.player.SongLevel
import com.rcmiku.ncmapi.platform.PlatformId
import com.rcmiku.ncmapi.platform.PlatformTrack
import com.rcmiku.ncmapi.platform.PlaybackSource
import com.rcmiku.ncmapi.utils.json
import com.rcmiku.music.platform.PlatformManager
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

const val EXTRA_PLAY_OFFLINE_PLATFORM = "sonisle.play_offline_platform"
const val EXTRA_PLAY_OFFLINE_ID = "sonisle.play_offline_id"

/** 传给 WorkManager 的下载任务。 */
@Serializable
internal data class OfflineDownloadTask(
    val platformKey: String,
    val platformId: String,
    val name: String,
    val artists: String,
    val album: String = "",
    val albumId: String = "",
    val coverUrl: String = "",
    val durationMs: Long = 0,
    val isVip: Boolean = false,
    val extra: Map<String, String> = emptyMap(),
) {
    val key: String get() = "$platformKey:$platformId"

    fun toTrack(): PlatformTrack? {
        val platform = PlatformId.fromKey(platformKey) ?: return null
        return PlatformTrack(
            platform = platform,
            platformId = platformId,
            name = name,
            artists = artists,
            album = album,
            albumId = albumId,
            coverUrl = coverUrl,
            durationMs = durationMs,
            isVip = isVip,
            extra = extra,
        )
    }
}

internal fun PlatformTrack.toDownloadTask() = OfflineDownloadTask(
    platformKey = platform.key,
    platformId = platformId,
    name = name,
    artists = artists,
    album = album,
    albumId = albumId,
    coverUrl = coverUrl,
    durationMs = durationMs,
    isVip = isVip,
    extra = extra,
)

enum class EnqueueResult { QUEUED, ALREADY_DOWNLOADED, ALREADY_QUEUED, FAILED }

/**
 * 离线下载队列。
 *
 * 用一条命名 Work 链顺序执行，每个任务带网络约束；临时失败指数退避重试。
 * 队列内每个下载完成或彻底失败后都会继续后面的任务。
 */
object OfflineDownloadQueue {
    private const val UNIQUE_NAME = "sonisle_offline_downloads"
    private const val KEY_TASK = "offline_task"
    private val queuedKeys = ConcurrentHashMap.newKeySet<String>()

    fun keyOf(track: PlatformTrack): String = "${track.platform.key}:${track.platformId}"

    fun isQueued(track: PlatformTrack): Boolean = track.platformId.isNotBlank() && keyOf(track) in queuedKeys

    fun enqueue(context: Context, track: PlatformTrack): EnqueueResult {
        val app = context.applicationContext
        val repository = OfflineRepository.getInstance(app)
        if (repository.isDownloaded(track)) return EnqueueResult.ALREADY_DOWNLOADED
        val key = keyOf(track)
        if (!queuedKeys.add(key)) return EnqueueResult.ALREADY_QUEUED
        return runCatching {
            val data = workDataOf(
                KEY_TASK to json.encodeToString(OfflineDownloadTask.serializer(), track.toDownloadTask())
            )
            val request = OneTimeWorkRequestBuilder<OfflineDownloadWorker>()
                .setInputData(data)
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build()
                )
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.SECONDS)
                .addTag("offline_download")
                .build()
            WorkManager.getInstance(app).enqueueUniqueWork(
                UNIQUE_NAME,
                ExistingWorkPolicy.APPEND_OR_REPLACE,
                request,
            )
            EnqueueResult.QUEUED
        }.getOrElse {
            queuedKeys.remove(key)
            EnqueueResult.FAILED
        }
    }

    internal fun onTaskTerminal(trackKey: String) {
        queuedKeys.remove(trackKey)
    }

    internal fun taskKey(data: androidx.work.Data): String? {
        val raw = data.getString(KEY_TASK) ?: return null
        return runCatching {
            json.decodeFromString(OfflineDownloadTask.serializer(), raw).key
        }.getOrNull()
    }
}

/**
 * 离线下载 Worker。
 *
 * - 在系统通知里显示下载进度（前台服务，切后台也能继续）；
 * - 先解析出完整音频，只有完整音源才写入离线库，试听片段不会存成“已下载”；
 * - 网络类失败最多重试 3 次；永久失败与重试耗尽会发失败通知，并让队列继续；
 * - 下载完成后发一条可点击播放的通知。
 */
class OfflineDownloadWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val raw = inputData.getString(KEY_TASK) ?: return Result.failure()
        val task = runCatching {
            json.decodeFromString(OfflineDownloadTask.serializer(), raw)
        }.getOrNull() ?: return Result.failure()
        val track = task.toTrack() ?: return Result.failure()
        val repository = OfflineRepository.getInstance(applicationContext)
        ensureChannels(applicationContext)

        val progress = MutableStateFlow(0)
        val progressJob = CoroutineScope(Dispatchers.Default).launch {
            progress.collect { percent ->
                trySetForeground(foregroundInfo(task, percent))
            }
        }
        try {
            trySetForeground(foregroundInfo(task, 0))
            if (repository.isDownloaded(track)) {
                OfflineDownloadQueue.onTaskTerminal(task.key)
                return Result.success()
            }

            val quality = readQuality(applicationContext)
            val outcome = runCatching {
                withContext(Dispatchers.IO) { PlatformManager.resolvePlayback(track, quality.value) }
            }
            val source = outcome.getOrNull()
            val result: kotlin.Result<OfflineTrack> = if (outcome.isFailure) {
                kotlin.Result.failure(IOException(outcome.exceptionOrNull()?.message ?: "解析播放地址失败"))
            } else when (source) {
                is PlaybackSource.Full -> withContext(Dispatchers.IO) {
                    repository.download(track, source) { percent -> progress.value = percent }
                }

                is PlaybackSource.Trial -> kotlin.Result.failure(
                    IllegalStateException("该歌曲只有试听片段，未保存到离线库")
                )

                is PlaybackSource.Unavailable -> kotlin.Result.failure(
                    IllegalStateException(source.message.ifBlank { "该歌曲当前不可播放" })
                )

                is PlaybackSource.Failed -> kotlin.Result.failure(
                    IOException(source.message.ifBlank { "网络异常，请稍后重试" })
                )

                null -> kotlin.Result.failure(IOException("解析播放地址失败"))
            }

            return result.fold(
                onSuccess = {
                    OfflineDownloadQueue.onTaskTerminal(task.key)
                    postDoneNotification(applicationContext, track)
                    Result.success()
                },
                onFailure = { error ->
                    val retryable = error is IOException || source is PlaybackSource.Failed
                    if (retryable && runAttemptCount < 3) {
                        progress.value = 0
                        trySetForeground(foregroundInfo(task, 0, "下载中断，准备重试（${runAttemptCount + 1}/3）"))
                        Result.retry()
                    } else {
                        OfflineDownloadQueue.onTaskTerminal(task.key)
                        postFailureNotification(applicationContext, track, error.message ?: "下载失败")
                        // 返回 success 让队列继续下一首；失败信息已经通过通知告知。
                        Result.success()
                    }
                }
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            OfflineDownloadQueue.onTaskTerminal(task.key)
            return if (e is IOException && runAttemptCount < 3) {
                Result.retry()
            } else {
                postFailureNotification(applicationContext, track, e.message ?: "下载失败")
                Result.success()
            }
        } finally {
            progressJob.cancel()
        }
    }

    private fun readQuality(context: Context): SongLevel {
        val name = cachedPreference(audioQualityKey, SongLevel.STANDARD.name)
        return SongLevel.entries.firstOrNull { it.name == name } ?: SongLevel.STANDARD
    }

    private suspend fun trySetForeground(info: ForegroundInfo) {
        runCatching { setForeground(info) }
    }

    private fun foregroundInfo(task: OfflineDownloadTask, percent: Int, text: String? = null): ForegroundInfo {
        val notification = NotificationCompat.Builder(applicationContext, CHANNEL_PROGRESS)
            .setSmallIcon(R.drawable.ic_music_note)
            .setContentTitle("正在下载 ${task.name}")
            .setContentText(text ?: "$percent%")
            .setProgress(100, percent.coerceIn(0, 100), text != null)
            .setOnlyAlertOnce(true)
            .setOngoing(true)
            .setContentIntent(openAppIntent(applicationContext, 0))
            .build()
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ForegroundInfo(PROGRESS_NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            ForegroundInfo(PROGRESS_NOTIFICATION_ID, notification)
        }
    }

    private fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_PROGRESS, "离线下载", NotificationManager.IMPORTANCE_LOW).apply {
                description = "显示下载进度"
                setShowBadge(false)
            }
        )
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_DONE, "下载完成", NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = "离线下载完成或失败提醒"
            }
        )
    }

    private fun canNotify(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return false
        }
        return NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    private fun postDoneNotification(context: Context, track: PlatformTrack) {
        if (!canNotify(context)) return
        val notification = NotificationCompat.Builder(context, CHANNEL_DONE)
            .setSmallIcon(R.drawable.ic_music_note)
            .setContentTitle("下载完成")
            .setContentText("${track.name} · 点击直接播放")
            .setAutoCancel(true)
            .setContentIntent(playIntent(context, track))
            .build()
        runCatching { NotificationManagerCompat.from(context).notify(DONE_NOTIFICATION_ID, notification) }
    }

    private fun postFailureNotification(context: Context, track: PlatformTrack, message: String) {
        if (!canNotify(context)) return
        val notification = NotificationCompat.Builder(context, CHANNEL_DONE)
            .setSmallIcon(R.drawable.ic_music_note)
            .setContentTitle("下载失败")
            .setContentText("${track.name}：$message")
            .setAutoCancel(true)
            .setContentIntent(openAppIntent(context, 1))
            .build()
        runCatching { NotificationManagerCompat.from(context).notify(DONE_NOTIFICATION_ID, notification) }
    }

    private fun openAppIntent(context: Context, requestCode: Int): PendingIntent =
        PendingIntent.getActivity(
            context,
            requestCode,
            Intent(context, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    private fun playIntent(context: Context, track: PlatformTrack): PendingIntent =
        PendingIntent.getActivity(
            context,
            track.platformId.hashCode(),
            Intent(context, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                putExtra(EXTRA_PLAY_OFFLINE_PLATFORM, track.platform.key)
                putExtra(EXTRA_PLAY_OFFLINE_ID, track.platformId)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    companion object {
        const val KEY_TASK = "offline_task"
        private const val CHANNEL_PROGRESS = "offline_download_progress"
        private const val CHANNEL_DONE = "offline_download_done"
        private const val PROGRESS_NOTIFICATION_ID = 7100
        private const val DONE_NOTIFICATION_ID = 7201
    }
}
