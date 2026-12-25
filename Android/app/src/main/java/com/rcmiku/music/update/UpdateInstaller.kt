package com.rcmiku.music.update

import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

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

    /** 安装包已下完，正在核对 SHA-256 与签名证书。 */
    data object Verifying : ApkDownloadState

    data class Ready(val file: File) : ApkDownloadState
    data class Failed(val message: String) : ApkDownloadState
}

/**
 * 在应用内下载更新 APK 并交给系统安装器。
 *
 * 使用系统 DownloadManager：切后台或断网都能继续，进度也会出现在系统通知里。
 * 下载完成后依次校验大小、SHA-256、包名、版本号和签名证书，全部通过才允许安装。
 * 最后的"是否安装"确认框由系统弹出，这是 Android 的强制流程。
 */
object UpdateInstaller {

    const val UPDATE_DIR = "updates"

    /** 更新包目录；与 DownloadManager 目标和 FileProvider 声明保持一致。 */
    internal fun updateDir(context: Context): File =
        File(context.getExternalFilesDir(null), UPDATE_DIR).apply { mkdirs() }

    internal fun apkName(info: UpdateInfo) = "Sonisle-${info.latestVersionName}.apk"

    internal fun targetFile(context: Context, info: UpdateInfo): File =
        File(updateDir(context), apkName(info))

    /** 清掉旧版本安装包，避免多个版本堆积占空间。 */
    internal fun cleanOld(context: Context, keep: String) {
        updateDir(context).listFiles()?.forEach { file ->
            if (keep.isNotEmpty() && file.name == keep) return@forEach
            if (file.isFile) file.delete()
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
            setDestinationInExternalFilesDir(context, UPDATE_DIR, fileName)
            setAllowedOverMetered(true)
            setAllowedOverRoaming(false)
        }
        val manager = context.getSystemService(DownloadManager::class.java)
            ?: error("系统下载服务不可用")
        manager.enqueue(request)
    }

    internal data class DownloadSnapshot(
        val status: Int,
        val downloadedBytes: Long,
        val totalBytes: Long,
        val reason: Int,
    )

    internal fun query(context: Context, downloadId: Long): DownloadSnapshot? {
        val manager = context.getSystemService(DownloadManager::class.java) ?: return null
        val cursor = manager.query(DownloadManager.Query().setFilterById(downloadId)) ?: return null
        return cursor.use { c ->
            if (!c.moveToFirst()) return@use null
            DownloadSnapshot(
                status = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)),
                downloadedBytes = c.getLong(
                    c.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)
                ),
                totalBytes = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES)),
                reason = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON)),
            )
        }
    }

    internal fun removeTask(context: Context, downloadId: Long) {
        runCatching { context.getSystemService(DownloadManager::class.java)?.remove(downloadId) }
    }

    /** 把系统错误码翻成用户能看懂的说明。 */
    internal fun failureReason(reason: Int): String = when (reason) {
        DownloadManager.ERROR_INSUFFICIENT_SPACE -> "存储空间不足"
        DownloadManager.ERROR_FILE_ERROR -> "写入文件失败"
        DownloadManager.ERROR_HTTP_DATA_ERROR,
        DownloadManager.ERROR_UNHANDLED_HTTP_CODE -> "下载连接异常，请重试"
        DownloadManager.ERROR_CANNOT_RESUME -> "无法续传，请重试"
        DownloadManager.ERROR_TOO_MANY_REDIRECTS -> "下载地址跳转异常"
        DownloadManager.ERROR_UNKNOWN -> "下载失败"
        else -> "下载失败（$reason）"
    }

    /** 解析 GitHub Release 的 `.sha256` 文本：取第一段并确认是 64 位十六进制。 */
    internal fun parseSha256(text: String): String? {
        val token = text.trim().split(Regex("\\s+")).firstOrNull()?.lowercase() ?: return null
        return token.takeIf { Regex("^[0-9a-f]{64}$").matches(it) }
    }

    internal fun sha256Bytes(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    internal fun sha256File(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun fetchSha256(url: String): String {
        require(url.isNotBlank()) { "缺少校验文件地址" }
        var lastError: Exception? = null
        repeat(2) {
            try {
                val connection = (URL(url).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 8_000
                    readTimeout = 8_000
                    instanceFollowRedirects = true
                    setRequestProperty("User-Agent", "Sonisle-Android")
                }
                try {
                    val code = connection.responseCode
                    if (code !in 200..299) throw IOException("校验文件下载失败 HTTP $code")
                    val text = connection.inputStream.bufferedReader(Charsets.UTF_8).use { reader ->
                        val buffer = CharArray(512)
                        val read = reader.read(buffer)
                        if (read <= 0) "" else String(buffer, 0, read)
                    }
                    return parseSha256(text) ?: throw IOException("校验文件格式异常")
                } finally {
                    connection.disconnect()
                }
            } catch (e: Exception) {
                lastError = e
                Thread.sleep(500)
            }
        }
        throw lastError ?: IOException("校验文件下载失败")
    }

    @Suppress("DEPRECATION")
    private fun signerDigests(info: PackageInfo): List<String> {
        val signatures = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info.signingInfo?.apkContentsSigners
        } else {
            info.signatures
        }
        return signatures?.map { sha256Bytes(it.toByteArray()) }.orEmpty()
    }

    private fun signatureFlags(): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            PackageManager.GET_SIGNING_CERTIFICATES
        } else {
            PackageManager.GET_SIGNATURES
        }

    /**
     * 校验下载好的 APK。
     *
     * 1. 文件大小与 Release 声明一致；
     * 2. SHA-256 与 Release 的 `.apk.sha256` 一致；
     * 3. 包名必须是本应用；
     * 4. versionCode 高于当前安装版本；
     * 5. 签名证书与当前已安装应用一致，避免下载包被替换。
     */
    internal suspend fun verifyDownloaded(context: Context, file: File, info: UpdateInfo): Result<Unit> =
        withContext(Dispatchers.IO) {
            runCatching {
                check(file.isFile) { "找不到下载好的安装包" }
                if (info.apkSizeBytes > 0) {
                    check(file.length() == info.apkSizeBytes) {
                        "安装包大小不符（期望 ${info.apkSizeBytes}，实际 ${file.length()}）"
                    }
                }
                val expected = fetchSha256(info.apkSha256Url)
                check(sha256File(file).equals(expected, ignoreCase = true)) { "安装包 SHA-256 校验失败" }

                val pm = context.packageManager
                val flags = signatureFlags()
                val archive = pm.getPackageArchiveInfo(file.absolutePath, flags)
                    ?: error("安装包无法解析")
                check(archive.packageName == context.packageName) { "安装包包名不一致" }
                val current = pm.getPackageInfo(context.packageName, flags)
                check(PackageInfoCompat.getLongVersionCode(archive) > PackageInfoCompat.getLongVersionCode(current)) {
                    "安装包版本号不高于当前版本"
                }
                val archiveDigests = signerDigests(archive)
                val currentDigests = signerDigests(current)
                check(archiveDigests.isNotEmpty() && currentDigests.isNotEmpty()) { "读取签名证书失败" }
                check(archiveDigests.any { it in currentDigests }) {
                    "安装包签名与当前应用不一致，已停止更新"
                }
            }
        }

    internal fun hasInstallPermission(context: Context): Boolean =
        context.packageManager.canRequestPackageInstalls()

    internal fun openInstallPermissionSettings(context: Context) {
        context.startActivity(
            Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
                data = Uri.parse("package:${context.packageName}")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
        )
    }

    /**
     * 打开系统安装界面。
     *
     * Android 8+ 要求用户先授予"安装未知应用"权限；没有权限时引导到设置页，
     * 而不是静默失败。
     */
    fun install(context: Context, file: File): Result<Unit> = runCatching {
        if (!hasInstallPermission(context)) {
            openInstallPermissionSettings(context)
            error("请在系统设置中允许 Sonisle 安装应用，然后返回继续安装")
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
