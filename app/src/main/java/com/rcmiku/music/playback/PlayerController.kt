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

@UnstableApi
object PlayerController {
    private lateinit var appContext: Context
    private var controllerFuture: ListenableFuture<MediaController>? = null
    var controller by mutableStateOf<MediaController?>(null)
        private set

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
                        { controller = get() },
                        ContextCompat.getMainExecutor(appContext)
                    )
                }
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

