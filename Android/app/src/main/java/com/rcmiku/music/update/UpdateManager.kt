package com.rcmiku.music.update

import android.content.Context
import android.widget.Toast
import com.rcmiku.ncmapi.utils.json
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * 应用内更新的状态机与持久化。
 *
 * - DownloadManager 的任务 id 落盘，关闭弹窗、重建界面甚至重启应用后都能重新接上进度；
 * - 校验通过的安装包记录在 prefs 中，下次打开应用直接提示“继续安装”；
 * - 跳转到“安装未知应用”设置页后，回到应用时自动重查授权并继续安装。
 */
object UpdateManager {

    private const val PREFS = "update_state"
    private const val KEY_DOWNLOAD_ID = "download_id"
    private const val KEY_ACTIVE_INFO = "active_info"
    private const val KEY_PENDING_INFO = "pending_info"
    private const val KEY_AWAITING_PERMISSION = "awaiting_permission"

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val _state = MutableStateFlow<ApkDownloadState>(ApkDownloadState.Idle)
    val state: StateFlow<ApkDownloadState> = _state.asStateFlow()

    private var watchJob: Job? = null
    private var trackedVersion: String? = null

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun readInfo(context: Context, key: String): UpdateInfo? {
        val raw = prefs(context).getString(key, null) ?: return null
        return runCatching { json.decodeFromString(UpdateInfo.serializer(), raw) }.getOrNull()
    }

    private fun writeInfo(context: Context, key: String, info: UpdateInfo) {
        prefs(context).edit().putString(key, json.encodeToString(UpdateInfo.serializer(), info)).apply()
    }

    private fun installedVersionName(context: Context): String? = runCatching {
        context.applicationContext.packageManager
            .getPackageInfo(context.packageName, 0)
            .versionName
    }.getOrNull()

    /**
     * 应用启动时清理：新版本已经装上后，删除残留的待安装 APK；
     * 同时清理 updates 目录里不属于当前待安装包的旧文件。
     */
    fun onAppStart(context: Context) {
        val app = context.applicationContext
        val installed = installedVersionName(app) ?: return
        val pending = readInfo(app, KEY_PENDING_INFO)
        if (pending != null) {
            val installedVersion = ReleaseVersion.parse(installed)
            val latest = ReleaseVersion.parse(pending.latestVersionName)
            if (latest != null && installedVersion != null && latest <= installedVersion) {
                UpdateInstaller.targetFile(app, pending).delete()
                prefs(app).edit()
                    .remove(KEY_PENDING_INFO)
                    .remove(KEY_DOWNLOAD_ID)
                    .remove(KEY_ACTIVE_INFO)
                    .putBoolean(KEY_AWAITING_PERMISSION, false)
                    .apply()
            }
        }
        // 正在下载的文件也要保留：DownloadManager 还在往 updates 目录里写。
        val keepPending = readInfo(app, KEY_PENDING_INFO)?.let { UpdateInstaller.apkName(it) }
        val keepActive = if (prefs(app).getLong(KEY_DOWNLOAD_ID, 0L) > 0L) {
            readInfo(app, KEY_ACTIVE_INFO)?.let { UpdateInstaller.apkName(it) }
        } else {
            null
        }
        val keep = keepPending ?: keepActive.orEmpty()
        if (keepPending != null) {
            UpdateInstaller.cleanOld(app, keep)
        } else if (keepActive != null) {
            UpdateInstaller.updateDir(app).listFiles()?.forEach { file ->
                if (file.isFile && file.name != keepActive && !file.name.startsWith(keepActive)) {
                    file.delete()
                }
            }
        } else {
            UpdateInstaller.cleanOld(app, "")
        }
    }

    /** 已下载且校验通过、等待安装的更新信息；文件缺失或大小异常时自动清掉。 */
    fun pendingInfo(context: Context): UpdateInfo? {
        val app = context.applicationContext
        val info = readInfo(app, KEY_PENDING_INFO) ?: return null
        val file = UpdateInstaller.targetFile(app, info)
        if (!file.exists() || (info.apkSizeBytes > 0 && file.length() != info.apkSizeBytes)) {
            file.delete()
            prefs(app).edit().remove(KEY_PENDING_INFO).apply()
            return null
        }
        return info
    }

    /** 界面展示某个版本时调用：恢复该版本的待安装或进行中下载状态。 */
    fun resume(context: Context, info: UpdateInfo) {
        val app = context.applicationContext
        val wasTracked = trackedVersion
        trackedVersion = info.latestVersionName

        val pending = pendingInfo(app)
        if (pending != null && pending.latestVersionName == info.latestVersionName) {
            val file = UpdateInstaller.targetFile(app, pending)
            _state.value = ApkDownloadState.Ready(file)
            return
        }

        val active = readInfo(app, KEY_ACTIVE_INFO)
        val downloadId = prefs(app).getLong(KEY_DOWNLOAD_ID, 0L)
        if (active != null && active.latestVersionName == info.latestVersionName && downloadId > 0L) {
            if (watchJob?.isActive == true) return
            _state.value = ApkDownloadState.Downloading(0, info.apkSizeBytes)
            launchWatch(app, info, downloadId)
            return
        }

        if (watchJob?.isActive == true && wasTracked == info.latestVersionName) return
        if (wasTracked == info.latestVersionName && _state.value is ApkDownloadState.Failed) return
        _state.value = ApkDownloadState.Idle
    }

    /** 开始下载（或失败后重试）。重复点击在界面层已被禁用。 */
    fun startDownload(context: Context, info: UpdateInfo) {
        val app = context.applicationContext
        val pending = pendingInfo(app)
        if (pending != null && pending.latestVersionName == info.latestVersionName) {
            _state.value = ApkDownloadState.Ready(UpdateInstaller.targetFile(app, pending))
            return
        }
        watchJob?.cancel()
        trackedVersion = info.latestVersionName
        prefs(app).edit().remove(KEY_PENDING_INFO).remove(KEY_DOWNLOAD_ID).apply()
        _state.value = ApkDownloadState.Downloading(0, info.apkSizeBytes)
        val started = UpdateInstaller.startDownload(app, info)
        val id = started.getOrNull()
        if (id == null) {
            val message = started.exceptionOrNull()?.message ?: "开始下载失败"
            _state.value = ApkDownloadState.Failed(message)
            return
        }
        writeInfo(app, KEY_ACTIVE_INFO, info)
        prefs(app).edit().putLong(KEY_DOWNLOAD_ID, id).apply()
        launchWatch(app, info, id)
    }

    private fun launchWatch(context: Context, info: UpdateInfo, downloadId: Long) {
        watchJob?.cancel()
        watchJob = scope.launch { watch(context, info, downloadId) }
    }

    private suspend fun watch(context: Context, info: UpdateInfo, downloadId: Long) {
        while (currentCoroutineContext().isActive) {
            val snapshot = UpdateInstaller.query(context, downloadId)
            if (snapshot == null) {
                clearDownloadKeys(context)
                _state.value = ApkDownloadState.Failed("下载任务已丢失，请重试")
                return
            }
            when (snapshot.status) {
                android.app.DownloadManager.STATUS_SUCCESSFUL -> {
                    _state.value = ApkDownloadState.Verifying
                    val file = UpdateInstaller.targetFile(context, info)
                    val verified = UpdateInstaller.verifyDownloaded(context, file, info)
                    if (verified.isSuccess) {
                        writeInfo(context, KEY_PENDING_INFO, info)
                        clearDownloadKeys(context)
                        _state.value = ApkDownloadState.Ready(file)
                    } else {
                        runCatching { file.delete() }
                        UpdateInstaller.removeTask(context, downloadId)
                        clearDownloadKeys(context)
                        _state.value = ApkDownloadState.Failed(
                            verified.exceptionOrNull()?.message ?: "安装包校验失败"
                        )
                    }
                    return
                }

                android.app.DownloadManager.STATUS_FAILED -> {
                    UpdateInstaller.removeTask(context, downloadId)
                    clearDownloadKeys(context)
                    _state.value = ApkDownloadState.Failed(
                        UpdateInstaller.failureReason(snapshot.reason)
                    )
                    return
                }

                else -> {
                    val total = if (snapshot.totalBytes > 0) snapshot.totalBytes else info.apkSizeBytes
                    _state.value = ApkDownloadState.Downloading(snapshot.downloadedBytes, total)
                }
            }
            delay(400)
        }
    }

    private fun clearDownloadKeys(context: Context) {
        prefs(context).edit()
            .remove(KEY_DOWNLOAD_ID)
            .remove(KEY_ACTIVE_INFO)
            .apply()
    }

    private fun readyFile(context: Context): java.io.File? {
        val ready = _state.value as? ApkDownloadState.Ready
        if (ready != null && ready.file.exists()) return ready.file
        val pending = pendingInfo(context) ?: return null
        val file = UpdateInstaller.targetFile(context, pending)
        if (!file.exists()) return null
        _state.value = ApkDownloadState.Ready(file)
        return file
    }

    /**
     * 点击“安装”。没有“安装未知应用”权限时跳到系统设置并记下标记，
     * 用户授权返回后由 [onResume] 自动继续。
     */
    fun install(context: Context): Result<Unit> {
        val app = context.applicationContext
        val file = readyFile(app)
            ?: return Result.failure(IllegalStateException("安装包尚未就绪，请重新下载"))
        if (!UpdateInstaller.hasInstallPermission(app)) {
            prefs(app).edit().putBoolean(KEY_AWAITING_PERMISSION, true).apply()
            UpdateInstaller.openInstallPermissionSettings(app)
            return Result.failure(
                IllegalStateException("请在系统设置中允许 Sonisle 安装应用，然后返回继续安装")
            )
        }
        prefs(app).edit().putBoolean(KEY_AWAITING_PERMISSION, false).apply()
        return UpdateInstaller.install(app, file)
    }

    /** 主界面 onResume 时调用：刚从授权设置页返回且已授权，继续拉起系统安装器。 */
    fun onResume(context: Context) {
        val app = context.applicationContext
        if (!prefs(app).getBoolean(KEY_AWAITING_PERMISSION, false)) return
        if (!UpdateInstaller.hasInstallPermission(app)) return
        prefs(app).edit().putBoolean(KEY_AWAITING_PERMISSION, false).apply()
        val file = readyFile(app) ?: return
        val result = UpdateInstaller.install(app, file)
        val message = if (result.isSuccess) {
            "已获得安装权限，继续安装"
        } else {
            result.exceptionOrNull()?.message ?: "打开安装界面失败"
        }
        Toast.makeText(app, message, Toast.LENGTH_SHORT).show()
    }
}
