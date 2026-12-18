package com.rcmiku.music.ui.screen

import androidx.compose.foundation.clickable
import androidx.compose.foundation.background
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
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.AssistChip
import androidx.compose.material3.AssistChipDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import com.rcmiku.music.R
import com.rcmiku.music.LocalPlayerState
import com.rcmiku.music.platform.PlatformManager
import com.rcmiku.music.platform.playbackIdentity
import com.rcmiku.music.platform.toMediaItem
import com.rcmiku.music.playback.PlayerController
import com.rcmiku.music.ui.components.PlaybackSourceDialog
import com.rcmiku.ncmapi.platform.PlatformId
import com.rcmiku.ncmapi.platform.PlatformTrack
import com.rcmiku.ncmapi.platform.PlaybackSource
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 多平台搜索。
 *
 * 一次查询并发请求所有平台，按平台分组展示，并标出每条结果的来源平台。
 * 单个平台失败只在该分组里提示原因，不影响其他平台的结果。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MultiPlatformSearchScreen(navController: NavController) {
    var keyword by remember { mutableStateOf("") }
    var results by remember { mutableStateOf<Map<PlatformId, Result<List<PlatformTrack>>>>(emptyMap()) }
    var searching by remember { mutableStateOf(false) }
    var selectedPlatforms by remember { mutableStateOf(PlatformId.entries.toSet()) }
    // 播放前展示"实际怎么播"：完整/试听/不可用，来源与音质。
    var pendingSource by remember { mutableStateOf<Pair<PlatformTrack, PlaybackSource>?>(null) }
    var resolving by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    fun runSearch() {
        val query = keyword.trim()
        if (query.isEmpty()) return
        searching = true
        scope.launch {
            val map = withContext(Dispatchers.IO) {
                PlatformManager.searchAll(query, platforms = selectedPlatforms.toList())
            }
            results = map
            searching = false
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.multi_platform_search)) },
                navigationIcon = {
                    IconButton(onClick = { navController.navigateUp() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = null)
                    }
                },
            )
        },
    ) { padding ->
        Column(Modifier.padding(padding).fillMaxSize()) {
            OutlinedTextField(
                value = keyword,
                onValueChange = { keyword = it },
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                placeholder = { Text(stringResource(R.string.search)) },
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { runSearch() }),
            )

            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                PlatformId.entries.forEach { platform ->
                    FilterChip(
                        selected = platform in selectedPlatforms,
                        onClick = {
                            selectedPlatforms = if (platform in selectedPlatforms) {
                                selectedPlatforms - platform
                            } else {
                                selectedPlatforms + platform
                            }
                        },
                        label = { Text(platform.displayName, style = MaterialTheme.typography.labelSmall) },
                    )
                }
            }

            if (searching) {
                Box(Modifier.fillMaxWidth().height(80.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator()
                }
            }

            LazyColumn(
                contentPadding = PaddingValues(12.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                results.forEach { (platform, result) ->
                    item(key = "header_${platform.key}") {
                        Row(
                            Modifier.fillMaxWidth().padding(top = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = platform.displayName,
                                style = MaterialTheme.typography.titleSmall,
                                color = MaterialTheme.colorScheme.primary,
                            )
                            Spacer(Modifier.width(8.dp))
                            Text(
                                text = result.fold(
                                    onSuccess = { "${it.size} 首" },
                                    onFailure = { it.message ?: "失败" },
                                ),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }

                    val tracks = result.getOrNull().orEmpty()
                    if (tracks.isEmpty() && result.isFailure) {
                        item(key = "err_${platform.key}") {
                            Text(
                                text = result.exceptionOrNull()?.message ?: "该平台没有返回结果",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.error,
                            )
                        }
                    }

                    items(tracks, key = { "${platform.key}:${it.platformId}" }) { track ->
                        PlatformTrackRow(track) {
                            if (resolving) return@PlatformTrackRow
                            resolving = true
                            scope.launch {
                                val source = withContext(Dispatchers.IO) {
                                    PlatformManager.resolvePlayback(track, "exhigh")
                                }
                                pendingSource = track to source
                                resolving = false
                                // 只有完整音频才直接开始播放；试听与不可用先让用户确认。
                                if (source is PlaybackSource.Full) {
                                    PlayerController.controller?.let { controller ->
                                        // 实际音源与列表高亮身份分开记录：歌词对准实际平台，
                                        // 高亮对准用户点击的原曲目。
                                        controller.setMediaItem(track.toMediaItem(source))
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

    pendingSource?.let { (track, source) ->
        PlaybackSourceDialog(
            trackName = track.name,
            source = source,
            onDismiss = { pendingSource = null },
            onRetry = {
                pendingSource = null
                scope.launch {
                    val retried = withContext(Dispatchers.IO) {
                        PlatformManager.resolvePlayback(track, "exhigh")
                    }
                    pendingSource = track to retried
                    if (retried is PlaybackSource.Full) {
                        PlayerController.controller?.let { controller ->
                            controller.setMediaItem(track.toMediaItem(retried))
                            controller.prepare()
                            controller.play()
                        }
                    }
                }
            },
        )
    }
}

/** 单条平台搜索结果：歌名、歌手、来源平台与 VIP 标识。 */
@Composable
fun PlatformTrackRow(
    track: PlatformTrack,
    onPlay: () -> Unit,
) {
    val currentIdentity = LocalPlayerState.current?.currentMediaItem?.playbackIdentity()
    val isActive = currentIdentity != null && currentIdentity == track.playbackIdentity()
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(MaterialTheme.shapes.small)
            .background(
                if (isActive) MaterialTheme.colorScheme.secondaryContainer else Color.Transparent
            )
            // 整行可点：只让右侧小图标可点会让用户以为"点了没反应"。
            .clickable(onClick = onPlay)
            .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(
                text = track.name.ifBlank { "未知歌曲" },
                style = MaterialTheme.typography.bodyLarge,
                color = if (isActive) MaterialTheme.colorScheme.primary else Color.Unspecified,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Row(verticalAlignment = Alignment.CenterVertically) {
                AssistChip(
                    onClick = {},
                    label = {
                        Text(track.platform.displayName, style = MaterialTheme.typography.labelSmall)
                    },
                    colors = AssistChipDefaults.assistChipColors(
                        labelColor = MaterialTheme.colorScheme.primary,
                    ),
                )
                Spacer(Modifier.width(6.dp))
                Text(
                    text = track.displaySubtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (track.isVip) {
                    Spacer(Modifier.width(6.dp))
                    Text(
                        text = "VIP",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.tertiary,
                    )
                }
                if (isActive) {
                    Spacer(Modifier.width(6.dp))
                    Text(
                        text = "播放中",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
            }
        }
        IconButton(onClick = onPlay) {
            Icon(
                imageVector = com.rcmiku.music.ui.icons.PlayArrow,
                contentDescription = stringResource(R.string.play),
            )
        }
    }
}
