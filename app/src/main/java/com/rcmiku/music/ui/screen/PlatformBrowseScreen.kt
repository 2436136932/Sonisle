package com.rcmiku.music.ui.screen

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import com.rcmiku.music.R
import com.rcmiku.music.platform.PlatformManager
import com.rcmiku.music.platform.toMediaItem
import com.rcmiku.music.playback.PlayerController
import com.rcmiku.music.ui.navigation.Screen
import com.rcmiku.ncmapi.platform.PlatformId
import com.rcmiku.ncmapi.platform.PlatformTrack
import com.rcmiku.ncmapi.platform.PlaybackSource
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** 页面上的两个视图：热门 / 我喜欢。 */
private enum class PlatformFeed { HOT, FAVORITES }

/**
 * 平台切换页。
 *
 * 顶部下拉框切换网易云 / QQ 音乐 / 咪咕 / 哔哩哔哩，
 * 下面分「热门」与「我喜欢」两栏，只显示当前选中平台的数据。
 * 各平台能力不同：没登录时收藏栏提示先登录，接口不支持时显示具体原因。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PlatformBrowseScreen(navController: NavController) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var selected by remember { mutableStateOf(PlatformId.NETEASE) }
    var feed by remember { mutableStateOf(PlatformFeed.HOT) }
    var menuOpen by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(false) }
    var tracks by remember { mutableStateOf<List<PlatformTrack>>(emptyList()) }
    var error by remember { mutableStateOf<String?>(null) }
    var loggedIn by remember { mutableStateOf(false) }

    suspend fun load() {
        loading = true
        error = null
        tracks = emptyList()
        val result = withContext(Dispatchers.IO) {
            loggedIn = PlatformManager.platform(selected)?.isLoggedIn() == true
            when (feed) {
                PlatformFeed.HOT -> PlatformManager.hotTracks(selected, 0, 50)
                PlatformFeed.FAVORITES -> PlatformManager.favorites(selected, 0, 50)
            }
        }
        result.fold(
            onSuccess = { tracks = it },
            onFailure = { error = it.message ?: "加载失败" },
        )
        loading = false
    }

    LaunchedEffect(selected, feed) { load() }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.platform_browse)) },
                navigationIcon = {
                    IconButton(onClick = { navController.navigateUp() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = null)
                    }
                },
            )
        },
    ) { padding ->
        Column(Modifier.padding(padding).fillMaxSize()) {
            // 平台下拉框
            Box(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                OutlinedButton(onClick = { menuOpen = true }) {
                    Text(selected.displayName, fontWeight = FontWeight.SemiBold)
                    Icon(Icons.Default.ArrowDropDown, contentDescription = null)
                }
                DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                    PlatformId.entries.forEach { platform ->
                        val isLoggedIn = remember(platform) {
                            PlatformManager.platform(platform)?.isLoggedIn() == true
                        }
                        DropdownMenuItem(
                            text = {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(platform.displayName)
                                    Spacer(Modifier.width(8.dp))
                                    Text(
                                        text = if (isLoggedIn) "已登录" else "未登录",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = if (isLoggedIn) {
                                            MaterialTheme.colorScheme.primary
                                        } else {
                                            MaterialTheme.colorScheme.onSurfaceVariant
                                        },
                                    )
                                }
                            },
                            onClick = {
                                selected = platform
                                menuOpen = false
                            },
                        )
                    }
                }
            }

            TabRow(selectedTabIndex = feed.ordinal) {
                Tab(
                    selected = feed == PlatformFeed.HOT,
                    onClick = { feed = PlatformFeed.HOT },
                    text = { Text(stringResource(R.string.platform_hot)) },
                )
                Tab(
                    selected = feed == PlatformFeed.FAVORITES,
                    onClick = { feed = PlatformFeed.FAVORITES },
                    text = { Text(stringResource(R.string.platform_favorites)) },
                )
            }

            when {
                loading -> Box(
                    Modifier.fillMaxWidth().height(120.dp),
                    contentAlignment = Alignment.Center,
                ) { CircularProgressIndicator() }

                feed == PlatformFeed.FAVORITES && !loggedIn -> Column(
                    Modifier.fillMaxWidth().padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(
                        text = stringResource(R.string.platform_login_first, selected.displayName),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Spacer(Modifier.height(12.dp))
                    TextButton(onClick = { navController.navigate(Screen.PlatformAccounts.route) }) {
                        Text(stringResource(R.string.login))
                    }
                }

                error != null -> Column(
                    Modifier.fillMaxWidth().padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(
                        text = error!!,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                    )
                    Spacer(Modifier.height(12.dp))
                    TextButton(onClick = { scope.launch { load() } }) {
                        Text(stringResource(R.string.retry))
                    }
                }

                tracks.isEmpty() -> Box(
                    Modifier.fillMaxWidth().height(120.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = stringResource(R.string.platform_no_tracks),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }

                else -> LazyColumn(
                    contentPadding = PaddingValues(12.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    items(tracks, key = { it.stableKey }) { track ->
                        PlatformTrackRow(track) {
                            scope.launch {
                                val source = withContext(Dispatchers.IO) {
                                    PlatformManager.resolvePlayback(track, "exhigh")
                                }
                                if (source is PlaybackSource.Full) {
                                    PlayerController.controller?.let { controller ->
                                        controller.setMediaItem(track.toMediaItem(source.url))
                                        controller.prepare()
                                        controller.play()
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
