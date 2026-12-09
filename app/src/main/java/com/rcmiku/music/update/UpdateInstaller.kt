package com.rcmiku.music.update

import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.io.File

/** 应用内更新的下载与安装状态。 */
sealed interface ApkDownloadState {
    data object Idle : ApkDownloadState

    data class Downloading(val downloadedBytes: Long, val totalBytes: Long) : ApkDownloadState {
        /** 总量未知时返回 null，界面显示不确定进度，而不是假的 0%。 */
        val percent: Int?
            get() = if (totalBytes > 0) {
                ((downloadedBytes * 100) / totalBytes).toInt().coerceIn(0, 100)
            } else {
                null
            }
    }

    data class Ready(val file: File) : ApkDownloadState
    data class Failed(val message: String) : ApkDownloadState
}

/**
 * 在应用内下载更新 APK 并交给系统安装器。
 *
 * 使用系统 DownloadManager：切后台或断网都能继续，进度也会出现在系统通知里。
 * 下载完成后通过 FileProvider 打开安装界面。
 * 最后的"是否安装"确认框由系统弹出，这是 Android 的强制流程。
 */
object UpdateInstaller {

    private const val UPDATE_DIR = "updates"

    /**
     * 更新包目录。
     *
     * 用 getExternalFilesDir(null)/updates，与 DownloadManager 的
     * setDestinationInExternalFilesDir(context, "updates", name) 落到同一位置，
     * 也与 FileProvider 的 external-files-path 声明一致。
     * 三处路径必须相同，否则下载成功但安装时找不到文件。
     */
    private fun updateDir(context: Context): File =
        File(context.getExternalFilesDir(null), UPDATE_DIR).apply { mkdirs() }

    private fun apkName(info: UpdateInfo) = "Sonisle-${info.latestVersionName}.apk"

    /** 清掉旧版本安装包，避免多个版本堆积占空间。 */
    private fun cleanOld(context: Context, keep: String) {
        updateDir(context).listFiles()?.forEach { file ->
            if (file.name != keep) file.delete()
        }
    }

    /** 开始下载，返回 DownloadManager 任务 id。 */
    fun startDownload(context: Context, info: UpdateInfo): Result<Long> = runCatching {
        check(info.apkUrl.isNotBlank()) { "该版本没有可下载的安装包" }
        val fileName = apkName(info)
        cleanOld(context, fileName)
        // 同名文件存在时系统会改名成 xxx-1.apk，先删掉更可控。
        File(updateDir(context), fileName).delete()

        val request = DownloadManager.Request(Uri.parse(info.apkUrl)).apply {
            setTitle("Sonisle ${info.latestVersionName}")
            setDescription("正在下载更新")
            setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            // 目标目录与 updateDir / FileProvider 声明保持一致。
            setDestinationInExternalFilesDir(context, UPDATE_DIR, fileName)
            setAllowedOverMetered(true)
            setAllowedOverRoaming(false)
        }
        val manager = context.getSystemService(DownloadManager::class.java)
            ?: error("系统下载服务不可用")
        manager.enqueue(request)
    }

    /**
     * 轮询下载进度直到结束。
     *
     * 每 400ms 查询一次；失败或被系统删除时立刻返回，不会无限等待。
     */
    suspend fun awaitDownload(
        context: Context,
        downloadId: Long,
        expectedBytes: Long,
        onProgress: (ApkDownloadState) -> Unit,
    ): ApkDownloadState = withContext(Dispatchers.IO) {
        val manager = context.getSystemService(DownloadManager::class.java)
        if (manager == null) {
            val failed = ApkDownloadState.Failed("系统下载服务不可用")
            onProgress(failed)
            return@withContext failed
        }
        pollUntilDone(context, manager, downloadId, expectedBytes, onProgress)
    }

    /** 轮询循环放在普通函数里，返回类型明确，便于提前退出。 */
    private suspend fun pollUntilDone(
        context: Context,
        manager: DownloadManager,
        downloadId: Long,
        expectedBytes: Long,
        onProgress: (ApkDownloadState) -> Unit,
    ): ApkDownloadState {
        while (true) {
            val snapshot = query(manager, downloadId)
            if (snapshot == null) {
                val failed = ApkDownloadState.Failed("下载任务已丢失，请重试")
                onProgress(failed)
                return failed
            }

            when (snapshot.status) {
                DownloadManager.STATUS_SUCCESSFUL -> {
                    val file = locateApk(context)
                    val result = if (file == null) {
                        ApkDownloadState.Failed("找不到下载好的安装包")
                    } else {
                        ApkDownloadState.Ready(file)
                    }
                    onProgress(result)
                    return result
                }

                DownloadManager.STATUS_FAILED -> {
                    val failed = ApkDownloadState.Failed(failureReason(snapshot.reason))
                    onProgress(failed)
                    return failed
                }

                else -> {
                    val total = if (snapshot.totalBytes > 0) snapshot.totalBytes else expectedBytes
                    onProgress(ApkDownloadState.Downloading(snapshot.downloadedBytes, total))
                }
            }
            delay(400)
        }
    }

    private data class Snapshot(
        val status: Int,
        val downloadedBytes: Long,
        val totalBytes: Long,
        val reason: Int,
    )

    private fun query(manager: DownloadManager, downloadId: Long): Snapshot? {
        val cursor = manager.query(DownloadManager.Query().setFilterById(downloadId)) ?: return null
        return cursor.use { c ->
            if (!c.moveToFirst()) return@use null
            Snapshot(
                status = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)),
                downloadedBytes = c.getLong(
                    c.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)
                ),
                totalBytes = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES)),
                reason = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON)),
            )
        }
    }

    /** 把系统错误码翻成用户能看懂的说明。 */
    private fun failureReason(reason: Int): String = when (reason) {
        DownloadManager.ERROR_INSUFFICIENT_SPACE -> "存储空间不足"
        DownloadManager.ERROR_FILE_ERROR -> "写入文件失败"
        DownloadManager.ERROR_HTTP_DATA_ERROR,
        DownloadManager.ERROR_UNHANDLED_HTTP_CODE -> "下载连接异常，请重试"
        DownloadManager.ERROR_CANNOT_RESUME -> "无法续传，请重试"
        DownloadManager.ERROR_TOO_MANY_REDIRECTS -> "下载地址跳转异常"
        DownloadManager.ERROR_UNKNOWN -> "下载失败"
        else -> "下载失败（$reason）"
    }

    /** 在缓存目录里找刚下好的 APK。 */
    private fun locateApk(context: Context): File? =
        updateDir(context).listFiles { file -> file.extension.equals("apk", true) }
            ?.maxByOrNull { it.length() }
            ?.takeIf { it.length() > 0 }

    /**
     * 打开系统安装界面。
     *
     * Android 8+ 要求用户先授予"安装未知应用"权限；没有权限时引导到设置页，
     * 而不是静默失败。
     */
    fun install(context: Context, file: File): Result<Unit> = runCatching {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !context.packageManager.canRequestPackageInstalls()
        ) {
            context.startActivity(
                Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
                    data = Uri.parse("package:${context.packageName}")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
            )
            error("请在系统设置中允许 Sonisle 安装应用，然后返回再点一次「安装」")
        }

        val uri = FileProvider.getUriForFile(
            context,
            "${context.packageName}.fileprovider",
            file,
        )
        context.startActivity(
            Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
        )
    }
}
