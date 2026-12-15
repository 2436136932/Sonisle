package com.rcmiku.music.ui.components

import androidx.activity.compose.BackHandler
import com.rcmiku.music.platform.platformTrack
import androidx.compose.animation.core.EaseInOutBack
import androidx.compose.animation.core.EaseInOutCubic
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.keyframes
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.basicMarquee
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.media3.common.MediaMetadata
import coil3.compose.AsyncImage
import com.rcmiku.music.LocalPlayerController
import com.rcmiku.music.LocalPlayerState
import com.rcmiku.music.constants.MediaItemHeight
import com.rcmiku.music.utils.LyricOffsetStore
import com.rcmiku.music.utils.parseLrc
import com.rcmiku.music.viewModel.LyricViewModel
import kotlinx.coroutines.launch

@Composable
fun Lyric(
    position: Long,
    modifier: Modifier = Modifier,
    imageModifier: Modifier = Modifier,
    mediaMetadata: MediaMetadata,
    onBackPressed: () -> Unit = {},
    lyricViewModel: LyricViewModel = hiltViewModel()
) {
    val mediaController = LocalPlayerController.current.controller
    val playerState = LocalPlayerState.current
    val currentMediaId = playerState?.currentMediaItem?.mediaId
    val listState = rememberLazyListState()
    val coroutineScope = rememberCoroutineScope()
    val lyric by lyricViewModel.lyric.collectAsStateWithLifecycle()
    val lrcLine = lyric?.lrc?.lyric?.parseLrc()
    var currentIndex by remember { mutableIntStateOf(0) }
    var autoScrollEnabled by remember { mutableStateOf(true) }

    // 歌词偏移：按曲目单独保存，重新进入这首歌时沿用上次的调整。
    val context = LocalContext.current
    var offsetMs by remember(currentMediaId) { mutableLongStateOf(0L) }
    LaunchedEffect(currentMediaId) {
        offsetMs = currentMediaId?.let { LyricOffsetStore.read(context, it) } ?: 0L
    }
    fun updateOffset(delta: Long) {
        val next = (offsetMs + delta).coerceIn(-LyricOffsetStore.LIMIT_MS, LyricOffsetStore.LIMIT_MS)
        offsetMs = next
        val id = currentMediaId ?: return
        coroutineScope.launch { LyricOffsetStore.write(context, id, next) }
    }

    LaunchedEffect(currentMediaId) {
        currentIndex = 0
        coroutineScope.launch {
            // 优先按曲目所属平台取词：换源后 mediaId 属于别的平台，
            // 只按数字 ID 查网易云会查不到（B 站歌词来自视频字幕）。
            val platformTrack = playerState?.currentMediaItem?.platformTrack()
            if (platformTrack != null) {
                lyricViewModel.fetchLyricForTrack(platformTrack)
            } else {
                // 网易云普通曲目没有平台扩展信息，按数字 ID 取。
                currentMediaId?.toLongOrNull()?.let {
                    lyricViewModel.fetchLyric(it)
                }
            }
        }
    }

    BackHandler {
        onBackPressed()
    }

    KeepScreenOn()

    Surface(
        color = MaterialTheme.colorScheme.surfaceContainer,
        modifier = Modifier.fillMaxHeight(),
    ) {
        Column(
            modifier = Modifier
                .statusBarsPadding()
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .padding(12.dp)
                    .clip(MaterialTheme.shapes.small)
                    .clickable { onBackPressed() }
            ) {
                AsyncImage(
                    model = mediaMetadata.artworkUri,
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    modifier = imageModifier
                        .size(MediaItemHeight)
                        .clip(MaterialTheme.shapes.small)
                )
                Spacer(modifier = Modifier.width(12.dp))
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .then(modifier)
                ) {
                    Text(
                        text = mediaMetadata.title.toString(),
                        maxLines = 1,
                        style = MaterialTheme.typography.titleMedium,
                        modifier = Modifier.basicMarquee()
                    )
                    Text(
                        text = mediaMetadata.artist.toString(),
                        maxLines = 1,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.basicMarquee()
                    )
                }
            }

            // 时间轴微调：借来的歌词常与视频有偏差，按 0.25 秒为单位调整。
            if (lrcLine != null) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 2.dp),
                ) {
                    Text(
                        text = "歌词偏移",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.weight(1f),
                    )
                    TextButton(onClick = { updateOffset(-LyricOffsetStore.STEP_MS) }) {
                        Text("−0.25s")
                    }
                    Text(
                        text = LyricOffsetStore.format(offsetMs),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.primary,
                    )
                    TextButton(onClick = { updateOffset(LyricOffsetStore.STEP_MS) }) {
                        Text("+0.25s")
                    }
                    if (offsetMs != 0L) {
                        TextButton(onClick = {
                            offsetMs = 0L
                            currentMediaId?.let {
                                coroutineScope.launch { LyricOffsetStore.write(context, it, 0L) }
                            }
                        }) {
                            Text("重置")
                        }
                    }
                }
            }

            lrcLine?.let { lrcLines ->

                LaunchedEffect(listState.isScrollInProgress) {
                    autoScrollEnabled = !listState.isScrollInProgress
                }

                LaunchedEffect(position) {
                    // 偏移量：正值表示歌词整体延后（歌词比声音快时调大）。
                    val index = lrcLines.indexOfLast { it.time + offsetMs <= position }
                    if (index != currentIndex) {
                        currentIndex = index
                        if (autoScrollEnabled) {
                            coroutineScope.launch {
                                if (index > 0) {
                                    val targetIndex = maxOf(currentIndex - 2, 0)
                                    val visibleItem =
                                        listState.layoutInfo.visibleItemsInfo.firstOrNull { it.index == targetIndex }
                                    if (visibleItem == null) {
                                        listState.scrollToItem(targetIndex)
                                    } else {
                                        val itemOffset = visibleItem.offset
                                        listState.animateScrollBy(
                                            itemOffset.toFloat(),
                                            animationSpec = tween(
                                                durationMillis = 500,
                                                easing = EaseInOutCubic
                                            )
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                LazyColumn(
                    state = listState,
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(horizontal = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    items(
                        count = lrcLines.size,
                    ) { index ->
                        val isCurrent = index == currentIndex
                        val currentText = lrcLines[index].text.isNotEmpty()

                        if (currentText)
                            Text(
                                text = lrcLines[index].text,
                                color = if (isCurrent) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.secondary,
                                fontWeight = FontWeight.SemiBold,
                                fontSize = 24.sp,
                                lineHeight = 1.2.em,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(MaterialTheme.shapes.small)
                                    .clickable {
                                        lrcLines[index].time.let {
                                            // 点击某行时同样带上偏移，否则会跳到错的位置。
                                            mediaController?.seekTo(it + offsetMs)
                                            coroutineScope.launch {
                                                currentIndex = index
                                            }
                                        }
                                    }
                                    .padding(vertical = 8.dp, horizontal = 4.dp)
                                    .alpha(if (isCurrent) 1f else 0.5f)
                            )
                        else
                            Row(modifier = Modifier.padding(horizontal = 12.dp)) {
                                if (isCurrent) {
                                    lrcLines.getOrNull(index + 1)?.time?.let { time ->
                                        ThreeDotsAnimation(
                                            times = lrcLines[index].time to time,
                                        )
                                    }
                                }
                            }
                    }
                    item {
                        Spacer(Modifier.padding(vertical = 24.dp))
                    }
                }
            }

            // 没有歌词时说明原因，避免用户只看到一片空白。
            if (lrcLine == null) {
                val hint by lyricViewModel.message.collectAsStateWithLifecycle()
                Box(
                    modifier = Modifier.fillMaxSize(),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = hint ?: "暂无歌词",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

@Composable
fun ThreeDotsAnimation(
    modifier: Modifier = Modifier,
    dotColor: Color = MaterialTheme.colorScheme.primary,
    dotSize: Dp = 10.dp,
    times: Pair<Long, Long>,
) {
    if (times.let { it.second - it.first } < 6000L)
        return

    val duration = times.second - times.first
    val transition = rememberInfiniteTransition()
    val scale by
    transition.animateFloat(
        initialValue = 1f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = keyframes {
                durationMillis = 3000
                1f at 0 using EaseInOutBack
                1.2f at 1500 using EaseInOutBack
                1f at 3000 using EaseInOutBack
            },
            repeatMode = RepeatMode.Reverse
        )
    )

    val alphaAnimations = List(3) { index ->
        transition.animateFloat(
            initialValue = 0.4f,
            targetValue = 1f,
            animationSpec = infiniteRepeatable(
                animation = keyframes {
                    durationMillis = duration.toInt()
                    val start = index * (duration.toInt() / 3)
                    0.5f at start
                    1.0f at start + duration.toInt() / 6
                },
                repeatMode = RepeatMode.Restart
            )
        )
    }

    Canvas(
        modifier = modifier
            .size(48.dp, 16.dp)
            .scale(scale)
    ) {
        val space = 16.dp.toPx()
        val centerY = size.height / 2
        val baseRadius = dotSize.toPx() / 2

        repeat(3) { i ->
            drawCircle(
                color = dotColor.copy(alpha = alphaAnimations[i].value),
                radius = baseRadius,
                center = Offset(
                    x = size.width / 2 - space + i * space,
                    y = centerY
                )
            )
        }
    }
}
