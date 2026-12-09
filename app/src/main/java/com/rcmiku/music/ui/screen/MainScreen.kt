package com.rcmiku.music.ui.screen

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.navigation.NavDestination.Companion.hierarchy
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import com.rcmiku.music.BuildConfig
import android.widget.Toast
import com.rcmiku.music.R
import com.rcmiku.music.LocalPlayerState
import com.rcmiku.music.constants.BottomNavigationHeight
import com.rcmiku.music.constants.MiniPlayerHeight
import com.rcmiku.music.constants.currentPlayMediaIdKey
import com.rcmiku.music.constants.ncmCookieKey
import com.rcmiku.music.constants.userIdKye
import com.rcmiku.music.ui.components.tabs
import com.rcmiku.music.ui.components.UpdateAvailableDialog
import com.rcmiku.music.ui.navigation.NavGraph
import com.rcmiku.music.update.UpdateInfo
import com.rcmiku.music.update.UpdateApi
import com.rcmiku.music.update.ApkDownloadState
import com.rcmiku.music.update.UpdateInstaller
import com.rcmiku.music.update.hasSeenUpdate
import com.rcmiku.music.update.markUpdateSeen
import com.rcmiku.music.update.openUpdatePage
import com.rcmiku.music.update.shouldCheckForUpdate
import com.rcmiku.music.utils.rememberPreference
import com.rcmiku.ncmapi.api.account.AccountApi
import com.rcmiku.ncmapi.utils.CookieProvider
import com.rcmiku.ncmapi.utils.json
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

@Composable
fun MainScreen() {
    val navController = rememberNavController()
    val navBackStackEntry by navController.currentBackStackEntryAsState()
    val currentDestination = navBackStackEntry?.destination
    val showNavigationBar =
        currentDestination?.hierarchy?.any { tabs.any { tab -> it.route == tab.route } } == true
    val ncmCookie by rememberPreference(ncmCookieKey, "")
    var userId by rememberPreference(userIdKye, 0)
    val playerState = LocalPlayerState.current
    var position by rememberSaveable(playerState) {
        mutableLongStateOf(playerState?.player?.currentPosition ?: 0)
    }
    var duration by rememberSaveable(playerState) {
        mutableLongStateOf(playerState?.player?.duration ?: 0)
    }
    val isPlaying = playerState?.isPlaying == true
    val lifecycleOwner = LocalLifecycleOwner.current
    val showMiniPlayer =
        (playerState?.player?.mediaItemCount ?: 0) != 0
    val currentMediaId = playerState?.currentMediaItem?.mediaId
    var currentPlayMediaId by rememberPreference(currentPlayMediaIdKey, 0)
    LaunchedEffect(playerState, isPlaying, lifecycleOwner) {
        val player = playerState?.player ?: return@LaunchedEffect
        position = player.currentPosition
        duration = player.duration
        if (!isPlaying) return@LaunchedEffect

        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (isActive) {
                position = player.currentPosition
                duration = player.duration
                delay(1000)
            }
        }
    }

    LaunchedEffect(currentMediaId) {
        position = 0L
        currentMediaId?.toLongOrNull()?.let {
            currentPlayMediaId = it
        }
    }

    var showPlayer by remember { mutableStateOf(false) }

    val context = LocalContext.current
    val updateScope = rememberCoroutineScope()
    var pendingUpdate by remember { mutableStateOf<UpdateInfo?>(null) }
    var downloadState by remember { mutableStateOf<ApkDownloadState>(ApkDownloadState.Idle) }
    LaunchedEffect(context) {
        if (!context.shouldCheckForUpdate()) return@LaunchedEffect
        val info = UpdateApi.checkForUpdate(BuildConfig.VERSION_NAME).getOrNull()
        if (info != null && context.shouldCheckForUpdate() && !context.hasSeenUpdate(info.latestVersionName)) {
            pendingUpdate = info
        }
    }

    pendingUpdate?.let { info ->
        fun dismissUpdate() {
            pendingUpdate = null
            updateScope.launch { context.markUpdateSeen(info.latestVersionName) }
        }
        UpdateAvailableDialog(
            info = info,
            downloadState = downloadState,
            onDismiss = { dismissUpdate() },
            onDownload = {
                // 应用内直接下载，不跳浏览器。
                downloadState = ApkDownloadState.Downloading(0, info.apkSizeBytes)
                updateScope.launch {
                    val started = UpdateInstaller.startDownload(context, info)
                    if (started.isFailure) {
                        downloadState = ApkDownloadState.Failed(
                            started.exceptionOrNull()?.message ?: "无法开始下载"
                        )
                        return@launch
                    }
                    val result = UpdateInstaller.awaitDownload(
                        context = context,
                        downloadId = started.getOrThrow(),
                        expectedBytes = info.apkSizeBytes,
                        onProgress = { downloadState = it },
                    )
                    downloadState = result
                    context.markUpdateSeen(info.latestVersionName)
                }
            },
            onInstall = {
                val ready = downloadState as? ApkDownloadState.Ready ?: return@UpdateAvailableDialog
                val result = UpdateInstaller.install(context, ready.file)
                if (result.isFailure) {
                    Toast.makeText(
                        context,
                        result.exceptionOrNull()?.message
                            ?: context.getString(R.string.update_install_permission),
                        Toast.LENGTH_LONG,
                    ).show()
                }
            },
        )
    }

    LaunchedEffect(ncmCookie) {
        if (ncmCookie.isNotEmpty()) {
            CookieProvider.init(json.decodeFromString(ncmCookie))
            AccountApi.account().getOrNull()?.profile?.userId?.let {
                userId = it
            }
        }
    }

    Scaffold(
        bottomBar = {
            Column {
                AnimatedVisibility(
                    showNavigationBar, enter = expandVertically(),
                    exit = shrinkVertically()
                ) {
                    NavigationBar(
                        modifier = Modifier.height(BottomNavigationHeight)
                    ) {
                        tabs.forEach { item ->
                            NavigationBarItem(
                                icon = {
                                    Icon(
                                        imageVector = item.icon,
                                        contentDescription = stringResource(id = item.titleRes),
                                        modifier = Modifier.size(28.dp)
                                    )
                                },
                                selected = currentDestination?.hierarchy?.any { it.route == item.route } == true,
                                alwaysShowLabel = false,
                                modifier = Modifier.padding(vertical = 2.dp),
                                onClick = {
                                    navController.navigate(item.route) {
                                        popUpTo(navController.graph.findStartDestination().id) {
                                            saveState = true
                                        }
                                        launchSingleTop = true
                                        restoreState = true
                                    }
                                })
                        }
                    }
                }
            }

        },
        content = { padding ->

            var bottomPadding = if (!showPlayer) {
                padding.calculateBottomPadding()
            } else {
                0.dp
            }

            if (!showPlayer && !showNavigationBar && showMiniPlayer) {
                bottomPadding =
                    WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
            }

            Box(
                contentAlignment = Alignment.BottomCenter,
                modifier = Modifier
                    .zIndex(1f)
                    .fillMaxSize()
            ) {
                Box(
                    modifier = Modifier
                        .defaultMinSize(minHeight = MiniPlayerHeight)
                        .windowInsetsPadding(WindowInsets(bottom = bottomPadding)),
                ) {
                    playerState?.mediaMetadata?.let {
                        PlayerTransform(
                            mediaMetadata = it, position = position, duration = duration,
                            onBackPressed = { showPlayer = false },
                            onClick = { showPlayer = true },
                            onPositionUpdate = { updatePosition ->
                                position = updatePosition
                            }, navController = navController
                        )

                    }
                }
            }

            NavGraph(
                navController = navController,
                bottomPadding = bottomPadding,
                showMiniPlayer = showMiniPlayer
            )
        }
    )
}
