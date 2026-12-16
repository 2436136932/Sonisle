package com.rcmiku.music.ui.screen

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.rcmiku.music.R
import com.rcmiku.music.offline.OfflineRepository
import com.rcmiku.music.offline.OfflineTrack
import com.rcmiku.music.playback.PlayerController
import com.rcmiku.music.platform.PlatformManager
import com.rcmiku.music.platform.toMediaItem
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private fun formatBytes(bytes: Long): String = when {
    bytes >= 1024L * 1024L * 1024L -> "%.2f GB".format(bytes / 1024.0 / 1024.0 / 1024.0)
    bytes >= 1024L * 1024L -> "%.1f MB".format(bytes / 1024.0 / 1024.0)
    bytes >= 1024L -> "%.0f KB".format(bytes / 1024.0)
    else -> "$bytes B"
}

/**
 * 离线音乐页。
 *
 * 只列出真正下载完成的歌曲；支持搜索、删除、显示已下载音质与总占用空间。
 * 点击用本地文件播放，不依赖网络与平台接口。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OfflineScreen(navController: NavController) {
    val context = LocalContext.current
    val repository = remember { OfflineRepository.getInstance(context.applicationContext) }
    val tracks by repository.tracks.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    var query by rememberSaveable { mutableStateOf("") }

    LaunchedEffect(Unit) {
        withContext(Dispatchers.IO) { runCatching { repository.load() } }
    }

    val filtered = remember(tracks, query) {
        val keyword = query.trim()
        if (keyword.isEmpty()) {
            tracks
        } else {
            tracks.filter { entry ->
                entry.name.contains(keyword, ignoreCase = true) ||
                    entry.artists.contains(keyword, ignoreCase = true) ||
                    entry.album.contains(keyword, ignoreCase = true)
            }
        }
    }
    val totalBytes = remember(tracks) { tracks.sumOf { it.bytes } }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.offline_manager)) },
                navigationIcon = {
                    IconButton(onClick = { navController.navigateUp() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = null)
                    }
                },
            )
        },
    ) { padding ->
        Column(modifier = Modifier.fillMaxSize().padding(padding)) {
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                singleLine = true,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
                placeholder = { Text(stringResource(R.string.offline_search_hint)) },
            )
            Text(
                text = stringResource(R.string.offline_summary, tracks.size, formatBytes(totalBytes)),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
            )

            if (tracks.isEmpty()) {
                Column(
                    modifier = Modifier.fillMaxSize(),
                    verticalArrangement = Arrangement.Center,
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(
                        text = stringResource(R.string.offline_empty),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                return@Column
            }
            if (filtered.isEmpty()) {
                Column(
                    modifier = Modifier.fillMaxSize(),
                    verticalArrangement = Arrangement.Center,
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(
                        text = stringResource(R.string.offline_no_result),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                return@Column
            }

            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                items(filtered, key = { "${it.platformKey}:${it.platformId}" }) { entry ->
                    OfflineTrackCard(
                        entry = entry,
                        onPlay = {
                            val track = entry.toPlatformTrack() ?: return@OfflineTrackCard
                            val file = repository.localFile(track) ?: return@OfflineTrackCard
                            scope.launch {
                                PlayerController.controller?.let { controller ->
                                    controller.setMediaItem(track.toMediaItem(file.toURI().toString()))
                                    controller.prepare()
                                    controller.play()
                                }
                            }
                        },
                        onRemove = {
                            scope.launch(Dispatchers.IO) {
                                runCatching { repository.remove(entry) }
                            }
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun OfflineTrackCard(
    entry: OfflineTrack,
    onPlay: () -> Unit,
    onRemove: () -> Unit,
) {
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text(
                    text = entry.name,
                    style = MaterialTheme.typography.titleSmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = buildString {
                        append(entry.artists)
                        if (entry.qualityLabel.isNotBlank()) {
                            append(" · ")
                            append(entry.qualityLabel)
                        }
                        if (entry.bytes > 0) {
                            append(" · ")
                            append(formatBytes(entry.bytes))
                        }
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            TextButton(onClick = onPlay) {
                Text(stringResource(R.string.play_offline))
            }
            TextButton(onClick = onRemove) {
                Text(stringResource(R.string.offline_remove))
            }
        }
    }
}
