package com.rcmiku.music

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.core.content.ContextCompat
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.lifecycle.lifecycleScope
import androidx.media3.common.util.UnstableApi
import com.rcmiku.music.offline.EXTRA_PLAY_OFFLINE_ID
import com.rcmiku.music.offline.EXTRA_PLAY_OFFLINE_PLATFORM
import com.rcmiku.music.offline.OfflineRepository
import com.rcmiku.music.playback.PlayerController
import com.rcmiku.music.playback.PlayerState
import com.rcmiku.music.platform.toMediaItem
import com.rcmiku.music.update.UpdateManager
import com.rcmiku.music.ui.screen.MainScreen
import com.rcmiku.music.ui.theme.JetMeloTheme
import dagger.hilt.android.AndroidEntryPoint
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@UnstableApi
@AndroidEntryPoint
class MainActivity : ComponentActivity() {

    companion object {
        private const val NOTIFICATION_PERMISSION_REQUEST_CODE = 1001
    }

    private lateinit var playerController: PlayerController
    private var playerState by mutableStateOf<PlayerState?>(null)
    private var notificationPermissionRequested = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.isNavigationBarContrastEnforced = false
        }
        playerController = PlayerController
        // Application 里首次绑定若失败（播放服务正在重启/被系统清理），这里补一次重连。
        playerController.init(this)
        setContent {
            playerController.controller?.let {
                val next = playerController.ensureState(applicationContext)
                if (playerState !== next) playerState = next
            }
            JetMeloTheme {
                LaunchedEffect(playerState) {
                    val state = playerState ?: return@LaunchedEffect
                    // 第一次开始播放时才申请通知权限，避免一启动就弹权限框。
                    snapshotFlow { state.isPlaying }.collect { playing ->
                        if (playing && !notificationPermissionRequested) {
                            notificationPermissionRequested = true
                            requestNotificationPermissionIfNeeded()
                        }
                    }
                }
                CompositionLocalProvider(
                    LocalPlayerController provides playerController,
                    LocalPlayerState provides playerState
                ) {
                    MainScreen()
                }
            }
        }
        handleOfflinePlayIntent(intent)
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(
                arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                NOTIFICATION_PERMISSION_REQUEST_CODE
            )
        }
    }

    override fun onResume() {
        super.onResume()
        // 上次绑定失败（例如播放服务被系统回收）时，回到前台再补一次。
        playerController.init(this)
        // 从“安装未知应用”设置页返回后，若已授权则继续拉起系统安装器。
        UpdateManager.onResume(this)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleOfflinePlayIntent(intent)
    }

    /** 点击“下载完成”通知时，直接播放对应的离线文件。 */
    private fun handleOfflinePlayIntent(intent: Intent?) {
        val platformKey = intent?.getStringExtra(EXTRA_PLAY_OFFLINE_PLATFORM) ?: return
        val platformId = intent.getStringExtra(EXTRA_PLAY_OFFLINE_ID) ?: return
        intent.removeExtra(EXTRA_PLAY_OFFLINE_PLATFORM)
        intent.removeExtra(EXTRA_PLAY_OFFLINE_ID)
        lifecycleScope.launch {
            val repository = OfflineRepository.getInstance(applicationContext)
            withContext(Dispatchers.IO) { runCatching { repository.load() } }
            val entry = repository.tracks.value.firstOrNull {
                it.platformKey == platformKey && it.platformId == platformId
            } ?: return@launch
            val track = entry.toPlatformTrack() ?: return@launch
            val file = repository.localFile(track) ?: return@launch
            val controller = PlayerController.awaitController() ?: return@launch
            controller.setMediaItem(track.toMediaItem(file.toURI().toString()))
            controller.prepare()
            controller.seekTo(0)
            controller.play()
            Toast.makeText(
                this@MainActivity,
                "正在离线播放：${track.name}",
                Toast.LENGTH_SHORT,
            ).show()
        }
    }

}

val LocalPlayerController = staticCompositionLocalOf<PlayerController> {
    error("No PlayerController provided")
}

val LocalPlayerState = staticCompositionLocalOf<PlayerState?> {
    error("No PlayerState provided")
}
