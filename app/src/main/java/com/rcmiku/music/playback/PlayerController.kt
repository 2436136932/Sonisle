package com.rcmiku.music.playback

import android.content.ComponentName
import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture
import com.rcmiku.ncmapi.utils.DebugLog

@UnstableApi
object PlayerController {
    private lateinit var appContext: Context
    private var controllerFuture: ListenableFuture<MediaController>? = null
    var controller by mutableStateOf<MediaController?>(null)
        private set
    /**
     * 界面状态与睡眠定时器挂在进程级对象上。
     * Activity 因旋转/深色模式切换重建时复用同一个实例，定时器不会在界面上“消失”。
     */
    var playerState: PlayerState? = null
        private set

    /** PlaybackService 注册：睡眠定时状态变化时刷新通知栏按钮。 */
    var sleepTimerChangedListener: (() -> Unit)? = null

    fun notifySleepTimerChanged() {
        sleepTimerChangedListener?.invoke()
    }

    /** 通知栏“关闭睡眠定时”入口；没有设置定时时返回 false。 */
    fun cancelSleepTimer(): Boolean {
        val state = playerState ?: return false
        if (!state.isSleepTimerSet) return false
        state.cancelTimer()
        return true
    }

    private val sessionToken: SessionToken by lazy {
        SessionToken(appContext, ComponentName(appContext, PlaybackService::class.java))
    }

    fun init(context: Context) {
        if (!this::appContext.isInitialized) {
            appContext = context.applicationContext
        }

        if (controller != null) return

        controllerFuture =
            controllerFuture ?: MediaController.Builder(appContext, sessionToken).buildAsync()
                .apply {
                    addListener(
                        {
                            // 播放服务启动失败时 Future.get() 会抛 ExecutionException；
                            // 这里不捕获会让主线程直接闪退，连“播放不了”的提示都看不到。
                            try {
                                controller = get()
                            } catch (e: Exception) {
                                DebugLog.append(
                                    "controller connect failed: ${e.javaClass.simpleName}: " +
                                        "${e.message?.take(200)} cause=${e.cause?.javaClass?.simpleName}:" +
                                        "${e.cause?.message?.take(200)}"
                                )
                                // 允许下次回到前台/重建 Activity 时重新连接。
                                controllerFuture = null
                            }
                        },
                        ContextCompat.getMainExecutor(appContext)
                    )
                }
    }

    fun ensureState(context: Context): PlayerState? {
        val current = controller ?: return playerState
        val cached = playerState
        if (cached != null && cached.player === current) return cached
        cached?.dispose()
        return current.state(context.applicationContext).also { playerState = it }
    }

    /**
     * 等控制器连上再执行操作。
     *
     * MediaController 是异步连接的，初始化后立刻调用 play() 会因为
     * controller 仍为 null 而被静默丢弃，表现为"音频已就绪但不播放"。
     * 这里在未就绪时等待，最多等 [timeoutMs]。
     */
    suspend fun awaitController(timeoutMs: Long = 5_000): MediaController? {
        controller?.let { return it }
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (controller != null) return controller
            kotlinx.coroutines.delay(50)
        }
        return controller
    }
}
