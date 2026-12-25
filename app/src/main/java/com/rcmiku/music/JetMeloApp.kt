package com.rcmiku.music

import android.app.ActivityManager
import android.app.Application
import android.os.Build
import androidx.media3.common.util.UnstableApi
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.disk.DiskCache
import coil3.disk.directory
import coil3.memory.MemoryCache
import coil3.request.CachePolicy
import coil3.request.crossfade
import com.rcmiku.music.constants.ncmCookieKey
import com.rcmiku.music.constants.unblockBaseUrlKey
import com.rcmiku.music.offline.OfflineRepository
import com.rcmiku.music.playback.PlayerController
import com.rcmiku.music.platform.PlatformManager
import com.rcmiku.music.update.UpdateManager
import com.rcmiku.music.utils.SongListUtil
import com.rcmiku.music.utils.UserAgentUtil
import com.rcmiku.music.utils.dataStore
import com.rcmiku.music.utils.warmUpPreferences
import com.rcmiku.ncmapi.api.UNBLOCK_BASE_URL
import com.rcmiku.ncmapi.platform.PlatformId
import com.rcmiku.ncmapi.utils.CookieKeys
import com.rcmiku.ncmapi.utils.CookieProvider
import com.rcmiku.ncmapi.utils.FileProvider
import com.rcmiku.ncmapi.utils.UserAgentProvider
import com.rcmiku.ncmapi.utils.json
import dagger.hilt.android.HiltAndroidApp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

@HiltAndroidApp
class JetMeloApp : Application(), SingletonImageLoader.Factory {

    private val applicationScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @androidx.annotation.OptIn(UnstableApi::class)
    /**
     * 把未捕获异常的堆栈写进 DebugLog。
     *
     * 真机上闪退时拿不到 logcat，只能靠这个把堆栈带出来，
     * 在设置里「复制诊断日志」即可看到。
     */
    private fun installCrashLogger() {
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            runCatching {
                com.rcmiku.ncmapi.utils.DebugLog.append(
                    "CRASH thread=${thread.name}\n" +
                        throwable.stackTraceToString().take(4000)
                )
            }
            previous?.uncaughtException(thread, throwable)
        }
    }

    /**
     * 记录上一次进程退出的系统原因。
     *
     * Java 未捕获异常能由 crashLogger 写堆栈；但 native 崩溃、ANR、系统杀进程
     * 不会经过 Java 异常处理器。这里把系统保存的退出原因/轨迹（Android 11+）
     * 带进诊断日志，避免只能看到“闪退”两个字。
     */
    private fun logPreviousExitReasons() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
        runCatching {
            val activityManager = getSystemService(ActivityManager::class.java) ?: return
            val selfProcess = applicationInfo.processName ?: packageName
            val recent = activityManager.getHistoricalProcessExitReasons(packageName, 0, 3)
            val now = System.currentTimeMillis()
            recent.forEach { info ->
                if (info.processName != selfProcess) return@forEach
                if (now - info.timestamp > 7L * 24 * 60 * 60 * 1000) return@forEach
                val trace = runCatching {
                    info.traceInputStream?.bufferedReader()?.use { it.readText() }?.takeLast(4000)
                }.getOrNull()
                com.rcmiku.ncmapi.utils.DebugLog.append(
                    "previous exit: ageMin=${(now - info.timestamp) / 60_000} " +
                        "reason=${info.reason} status=${info.status} desc=${info.description} " +
                        "trace=${trace.orEmpty()}"
                )
            }
        }.onFailure {
            com.rcmiku.ncmapi.utils.DebugLog.append(
                "read previous exit reasons failed: ${it.javaClass.simpleName}: ${it.message?.take(160)}"
            )
        }
    }

    override fun onCreate() {
        super.onCreate()
        // 日志必须先落盘，否则闪退时拿不到任何线索。
        com.rcmiku.ncmapi.utils.DebugLog.init(filesDir)
        // 记录版本，便于确认报错来自哪一次构建。
        runCatching {
            val info = packageManager.getPackageInfo(packageName, 0)
            com.rcmiku.ncmapi.utils.DebugLog.append(
                "=== app start v${info.versionName} (${info.longVersionCode}) " +
                    "device=${android.os.Build.MODEL} android=${android.os.Build.VERSION.SDK_INT} ==="
            )
        }
        installCrashLogger()
        logPreviousExitReasons()
        UpdateManager.onAppStart(this)
        warmUpPreferences(this)
        PlayerController.init(this)
        OfflineRepository.getInstance(this)
        FileProvider.init(cacheDir.resolve("ncm"))
        SongListUtil.init(filesDir.resolve("playlist"))
        UserAgentProvider.init(UserAgentUtil.DEFAULT_USER_AGENT)
        // 多平台账号层：恢复各平台会话，供搜索/播放/收藏统一调用。
        PlatformManager.init(this)
        applicationScope.launch {
            UserAgentProvider.init(UserAgentUtil.DEFAULT_USER_AGENT)
            dataStore.data
                .map { it[ncmCookieKey] }
                .distinctUntilChanged()
                .collect { ncmCookie ->
                    val cookieMap = ncmCookie
                        ?.takeIf { it.isNotEmpty() }
                        ?.let { runCatching { json.decodeFromString<Map<String, String>>(it) }.getOrNull() }
                    if (cookieMap?.containsKey(CookieKeys.MUSIC_U) == true) {
                        CookieProvider.init(cookieMap)
                    } else {
                        // 新版把网易云会话存在 platform_session_netease 里。
                        // 旧键为空时不能直接清空，否则会把 PlatformManager 刚恢复的会话抹掉，
                        // 表现为"登录成功但重启后又变回未登录"。
                        val platformSession = PlatformManager.sessionOf(PlatformId.NETEASE)
                        if (platformSession[CookieKeys.MUSIC_U] != null) {
                            CookieProvider.init(platformSession)
                        } else {
                            CookieProvider.clear()
                        }
                    }
                }
        }
        applicationScope.launch {
            dataStore.data
                .map { prefs ->
                    prefs[unblockBaseUrlKey]
                }
                .distinctUntilChanged()
                .collect { unblockUrl ->
                    if (!unblockUrl.isNullOrEmpty()) UNBLOCK_BASE_URL = unblockUrl
                }
        }
    }

    override fun onTerminate() {
        applicationScope.cancel()
        super.onTerminate()
    }

    override fun newImageLoader(context: PlatformContext): ImageLoader {
        return ImageLoader.Builder(context)
            .crossfade(true)
            .memoryCachePolicy(CachePolicy.ENABLED)
            .memoryCache {
                MemoryCache.Builder()
                    .maxSizeBytes(64 * 1024 * 1024L)
                    .strongReferencesEnabled(true)
                    .build()
            }
            .diskCachePolicy(CachePolicy.ENABLED)
            .diskCache {
                DiskCache.Builder()
                    .maxSizeBytes(512 * 1024 * 1024L)
                    .directory(cacheDir.resolve("coil"))
                    .build()
            }
            .build()
    }

}
