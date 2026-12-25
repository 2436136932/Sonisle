package com.rcmiku.music.ui.screen

import android.widget.Toast
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.snapping.SnapPosition
import androidx.compose.foundation.gestures.snapping.rememberSnapFlingBehavior
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyHorizontalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.navigation.NavHostController
import com.rcmiku.music.R
import com.rcmiku.music.platform.PlatformManager
import com.rcmiku.music.platform.toMediaItem
import com.rcmiku.music.playback.PlayerController
import com.rcmiku.music.ui.components.ListItem
import com.rcmiku.music.ui.components.ListThumbnailImage
import com.rcmiku.music.ui.components.NavigationTitle
import com.rcmiku.music.ui.components.PlaybackSourceDialog
import com.rcmiku.music.ui.components.TopBar
import com.rcmiku.music.ui.components.TopListButton
import com.rcmiku.music.ui.components.TopListHeight
import com.rcmiku.music.ui.navigation.PlaylistNav
import com.rcmiku.music.ui.navigation.Screen
import com.rcmiku.music.viewModel.ExploreScreenViewModel
import com.rcmiku.ncmapi.platform.PlatformId
import com.rcmiku.ncmapi.platform.PlatformPlaylist
import com.rcmiku.ncmapi.platform.PlatformTrack
import com.rcmiku.ncmapi.platform.PlaybackSource
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** 发现页的两栏内容。 */
private enum class ExploreFeed { HOT, FAVORITES }

/** 「我喜欢」单页条数。收藏可能上千首，必须分页取。 */
private const val FAVORITE_PAGE = 50

/** 收藏夹单页条数。B 站该接口超过 40 会直接报 -400。 */
private const val FOLDER_PAGE = 40

/**
 * 发现页。
 *
 * 顶部下拉框切换平台（网易云 / QQ 音乐 / 哔哩哔哩），
 * 下方分「热门」与「我喜欢」。选中网易云时额外展示完整排行榜入口，
 * 保留原有的榜单浏览能力。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ExploreScreen(
    navController: NavHostController,
    exploreScreenViewModel: ExploreScreenViewModel = hiltViewModel(),
) {
    val topListState by exploreScreenViewModel.topList.collectAsStateWithLifecycle()
    val gridState = rememberLazyGridState()
    val scope = rememberCoroutineScope()
    val context = LocalContext.current

    var selected by remember { mutableStateOf(PlatformId.NETEASE) }
    var feed by remember { mutableStateOf(ExploreFeed.HOT) }
    var menuOpen by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(false) }
    var tracks by remember { mutableStateOf<List<PlatformTrack>>(emptyList()) }
    // 网易云「我喜欢」先列歌单，点进歌单再看歌曲（与网页端「我的音乐」一致）。
    var playlists by remember { mutableStateOf<List<PlatformPlaylist>>(emptyList()) }
    var error by remember { mutableStateOf<String?>(null) }
    var loggedIn by remember { mutableStateOf(false) }
    var pendingSource by remember { mutableStateOf<Pair<PlatformTrack, PlaybackSource>?>(null) }
    // 换源后保留候选列表，供用户切换其他版本。
    var substituteCandidates by remember {
        mutableStateOf<List<PlatformManager.SubstituteCandidate>>(emptyList())
    }
    var substituteSource by remember { mutableStateOf<PlatformId?>(null) }
    // 触发换源的原始曲目。
    //
    // 用户换成另一个版本后，传入 play() 的曲目会变成那个候选本身（B 站视频标题），
    // 用它当搜索基准几乎找不到任何东西，于是"换版本"按钮在第二次点击后就消失了。
    // 必须始终以最初那条曲目为基准。
    var substituteOrigin by remember { mutableStateOf<PlatformTrack?>(null) }
    var showSubstituteSheet by remember { mutableStateOf(false) }
    // 进入某个收藏夹后的曲目列表；为空表示停留在收藏夹列表。
    var folderTracks by remember { mutableStateOf<List<PlatformTrack>?>(null) }
    var folderTitle by remember { mutableStateOf("") }
    var folderId by remember { mutableStateOf("") }
    // 分页：收藏可能远超一页，必须能继续加载，否则只显示前 50 首。
    var loadingMore by remember { mutableStateOf(false) }
    var endReached by remember { mutableStateOf(false) }
    // 从账号页返回时重新加载：登录 / 退出后这里可能还停在旧状态。
    var resumeTick by remember { mutableStateOf(0) }
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(lifecycleOwner) {
        // 首次进入由 selected/feed 的 LaunchedEffect 负责加载，这里只处理再次回到前台。
        var first = true
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            if (first) first = false else resumeTick++
        }
    }

    suspend fun load() {
        loading = true
        error = null
        tracks = emptyList()
        playlists = emptyList()
        folderTracks = null
        endReached = false
        loggedIn = withContext(Dispatchers.IO) {
            PlatformManager.platform(selected)?.isLoggedIn() == true
        }
        // 未登录时不必请求接口，界面会显示登录入口。
        if (feed == ExploreFeed.FAVORITES && !loggedIn) {
            loading = false
            return
        }
        if (selected == PlatformId.NETEASE && feed == ExploreFeed.FAVORITES) {
            val result = withContext(Dispatchers.IO) {
                PlatformManager.userPlaylists(selected, 0, 100)
            }
            result.fold(
                onSuccess = {
                    playlists = it
                    endReached = true
                },
                onFailure = { error = it.message ?: "歌单加载失败" },
            )
            loading = false
            return
        }
        val result = withContext(Dispatchers.IO) {
            when (feed) {
                ExploreFeed.HOT -> PlatformManager.hotTracks(selected, 0, FAVORITE_PAGE)
                ExploreFeed.FAVORITES -> PlatformManager.favorites(selected, 0, FAVORITE_PAGE)
            }
        }
        result.fold(
            onSuccess = {
                tracks = it
                // 不满一页说明已经到底；热门榜固定一页，不做续页。
                endReached = feed == ExploreFeed.HOT || it.size < FAVORITE_PAGE
            },
            onFailure = { error = it.message ?: "加载失败" },
        )
        loading = false
    }

    /** 追加下一页。收藏夹与「我喜欢」各自用不同的单页上限。 */
    fun loadMore() {
        if (selected == PlatformId.NETEASE && feed == ExploreFeed.FAVORITES) return
        if (loadingMore || endReached || loading) return
        val currentFolder = folderTracks
        scope.launch {
            loadingMore = true
            if (currentFolder == null) {
                val result = withContext(Dispatchers.IO) {
                    PlatformManager.favorites(selected, tracks.size, FAVORITE_PAGE)
                }
                result.onSuccess { more ->
                    // 接口偶尔会重复返回已有序目，按 stableKey 去重。
                    // 注意先取旧长度再赋值，否则「没有新增」的判断会永远为真。
                    val before = tracks.size
                    val merged = tracks + more.filter { m -> tracks.none { it.stableKey == m.stableKey } }
                    tracks = merged
                    endReached = more.size < FAVORITE_PAGE || merged.size == before
                }.onFailure {
                    // 失败时停止自动续页，否则底部会一直转圈。
                    com.rcmiku.ncmapi.utils.DebugLog.append(
                        "favorites loadMore failed: ${it.message}"
                    )
                    endReached = true
                }
            } else {
                val result = withContext(Dispatchers.IO) {
                    PlatformManager.playlistTracks(
                        selected,
                        folderId,
                        currentFolder.size,
                        FOLDER_PAGE,
                    )
                }
                result.onSuccess { more ->
                    val before = currentFolder.size
                    val merged = currentFolder +
                        more.filter { m -> currentFolder.none { it.stableKey == m.stableKey } }
                    folderTracks = merged
                    endReached = more.size < FOLDER_PAGE || merged.size == before
                }.onFailure {
                    com.rcmiku.ncmapi.utils.DebugLog.append(
                        "folder loadMore failed: ${it.message}"
                    )
                    endReached = true
                }
            }
            loadingMore = false
        }
    }

    /** 进入某个收藏夹，读取其中的音视频。 */
    fun openFolder(track: PlatformTrack) {
        val id = track.extra["folderId"] ?: track.platformId.removePrefix("folder:")
        folderId = id
        folderTitle = track.name
        endReached = false
        scope.launch {
            loading = true
            error = null
            val result = withContext(Dispatchers.IO) {
                // B 站收藏夹单页上限 40，其余平台没有这个限制。
                PlatformManager.playlistTracks(selected, id, 0, FOLDER_PAGE)
            }
            result.fold(
                onSuccess = {
                    folderTracks = it
                    endReached = it.size < FOLDER_PAGE
                },
                onFailure = { error = it.message ?: "收藏夹读取失败" },
            )
            loading = false
        }
    }

    LaunchedEffect(selected, feed, resumeTick) { load() }

    /**
     * 解析播放地址并开始播放。
     *
     * @param asSubstitute 用户主动选择了某个平台的替代版本时传入该平台，
     *   这样顶部"当前播放来自 X"的提示不会消失。
     */
    fun play(track: PlatformTrack, asSubstitute: PlatformId? = null) {
        // 立即给反馈，避免用户以为没点上。
        Toast.makeText(context, "正在获取播放地址…", Toast.LENGTH_SHORT).show()
        com.rcmiku.ncmapi.utils.DebugLog.append(
            "ui.play enter platform=${track.platform.key} id=${track.platformId} name=${track.name}"
        )
        scope.launch {
            val source = runCatching {
                withContext(Dispatchers.IO) {
                    PlatformManager.resolvePlayback(track, "exhigh")
                }
            }.onFailure {
                com.rcmiku.ncmapi.utils.DebugLog.append(
                    "ui.play resolve threw ${it.stackTraceToString().take(900)}"
                )
            }.getOrNull()
            com.rcmiku.ncmapi.utils.DebugLog.append(
                "ui.play resolved=${source?.javaClass?.simpleName}"
            )

            when (source) {
                // 能正常播放就直接播，不打断用户。
                is PlaybackSource.Full -> {
                    // 跨平台换源：记录下来源与全部候选，用户可以换成别的版本。
                    val swapped = source.substitutedFrom
                    // 自动换源，或用户手动选了某个平台的替代版本。
                    val effective = swapped ?: asSubstitute
                    if (effective != null) {
                        substituteSource = source.servedBy
                        // 用户主动选了候选（asSubstitute != null）时沿用原来的基准；
                        // 自动换源说明是新点的歌，基准换成这条曲目。
                        val origin = if (asSubstitute != null) (substituteOrigin ?: track) else track
                        substituteOrigin = origin
                        scope.launch {
                            // 只列"当前正在提供音源的平台"内的其他版本。
                            // 换到 B 站后，其他平台的同名曲大多同样播不了，列出来没有意义。
                            val list = withContext(Dispatchers.IO) {
                                PlatformManager.findSubstitutes(
                                    track = origin,
                                    onlyPlatform = source.servedBy,
                                )
                            }
                            substituteCandidates = list
                        }
                        if (swapped != null && swapped != source.servedBy) {
                            Toast.makeText(
                                context,
                                "已改用${source.servedBy.displayName}的音源",
                                Toast.LENGTH_SHORT,
                            ).show()
                        }
                    } else {
                        substituteSource = null
                        substituteOrigin = null
                        substituteCandidates = emptyList()
                    }
                    val controller = PlayerController.awaitController()
                    val playable = source.url.startsWith("http") ||
                        source.url.startsWith("file") ||
                        source.url.startsWith("content")
                    if (controller == null) {
                        pendingSource = track to PlaybackSource.Failed(
                            message = "播放器尚未就绪，请稍后重试",
                            platform = selected,
                        )
                    } else if (!playable) {
                        // 地址不合法时不能交给播放器，否则会直接崩溃。
                        pendingSource = track to PlaybackSource.Failed(
                            message = "播放地址无效",
                            platform = selected,
                        )
                    } else {
                        runCatching {
                            // 用 setMediaItem + playMediaAt 这套标准写法。
                            // 之前是 setMediaItem 后立刻 prepare()+play()，
                            // 但 setMediaItem 是异步的，prepare 可能作用在旧条目上，
                            // 结果是 READY 却不播放（日志里 state=3 且 isPlaying=false）。
                            // 用实际提供音频的曲目构造 MediaItem。
                            // MediaItem 的元数据使用实际提供音源的曲目（歌词/收藏/上报），
                            // 同时记录原曲目身份，列表高亮才能回到用户点击的那首歌。
                            val highlightOrigin = if (asSubstitute != null) {
                                substituteOrigin ?: track
                            } else {
                                track
                            }
                            val item = track.toMediaItem(source, highlightOrigin)
                            controller.setMediaItem(item)
                            controller.prepare()
                            controller.seekTo(0)
                            controller.play()
                            // 再补一次，避免首次绑定会话时指令丢失。
                            controller.playWhenReady = true
                        }.onFailure {
                            com.rcmiku.ncmapi.utils.DebugLog.append(
                                "play failed track=${track.stableKey} " +
                                    "urlLen=${source.url.length} " +
                                    it.stackTraceToString().take(1200)
                            )
                            pendingSource = track to PlaybackSource.Failed(
                                message = "播放失败：${it.message ?: "未知错误"}",
                                platform = selected,
                            )
                        }
                    }
                }

                // 只有播不了的时候才弹窗说明原因（会员、版权、试听）。
                is PlaybackSource.Trial,
                is PlaybackSource.Unavailable,
                is PlaybackSource.Failed,
                -> pendingSource = track to source

                // 解析过程本身出错（例如网络或接口异常）。
                null -> pendingSource = track to PlaybackSource.Failed(
                    message = "无法获取播放地址，请检查登录状态或稍后重试",
                    platform = selected,
                )
            }
        }
    }

    Scaffold(topBar = {
        TopBar(navController = navController, titleRes = R.string.explore)
    }) { padding ->
        LazyColumn(
            modifier = Modifier.padding(padding).fillMaxSize(),
            contentPadding = PaddingValues(bottom = 12.dp),
        ) {
            // 平台切换：放在发现页最上方，一眼可见。
            item {
                Box(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                    TextButton(onClick = { menuOpen = true }) {
                        Text(
                            text = selected.displayName,
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Icon(Icons.Default.ArrowDropDown, contentDescription = null)
                    }
                    DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                        PlatformId.entries.forEach { platform ->
                            val isLoggedIn = remember(platform, loggedIn) {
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
            }

            item {
                TabRow(selectedTabIndex = feed.ordinal) {
                    Tab(
                        selected = feed == ExploreFeed.HOT,
                        onClick = { feed = ExploreFeed.HOT },
                        text = { Text(stringResource(R.string.platform_hot)) },
                    )
                    Tab(
                        selected = feed == ExploreFeed.FAVORITES,
                        onClick = { feed = ExploreFeed.FAVORITES },
                        text = { Text(stringResource(R.string.platform_favorites)) },
                    )
                }
            }

            // 换源提示：告诉用户实际来自哪个平台，并提供切换入口。
            substituteSource?.let { source ->
                item {
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 12.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "当前播放来自${source.displayName}",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.weight(1f),
                        )
                        if (substituteCandidates.isNotEmpty()) {
                            TextButton(onClick = { showSubstituteSheet = true }) {
                                Text("换版本")
                            }
                        }
                    }
                }
            }

            // 网易云保留完整排行榜入口，其他平台没有多榜单概念。
            if (selected == PlatformId.NETEASE && feed == ExploreFeed.HOT) {
                topListState?.onSuccess { topList ->
                    item {
                        NavigationTitle(
                            title = stringResource(R.string.top_list),
                            onClick = { navController.navigate(Screen.TopList.route) },
                        )
                        LazyHorizontalGrid(
                            rows = GridCells.Fixed(2),
                            contentPadding = PaddingValues(6.dp),
                            state = gridState,
                            flingBehavior = rememberSnapFlingBehavior(
                                gridState,
                                snapPosition = SnapPosition.Start,
                            ),
                            modifier = Modifier.height((TopListHeight + 12.dp) * 2 + 12.dp),
                        ) {
                            items(topList.list) { topList ->
                                TopListButton(
                                    title = topList.name,
                                    onClick = {
                                        navController.navigate(
                                            PlaylistNav(
                                                playlistId = topList.id,
                                                limit = topList.trackCount,
                                            )
                                        )
                                    },
                                    modifier = Modifier.padding(6.dp).width(180.dp),
                                )
                            }
                        }
                    }
                }
            }

            when {
                loading -> item {
                    Box(
                        Modifier.fillMaxWidth().height(120.dp),
                        contentAlignment = Alignment.Center,
                    ) { CircularProgressIndicator() }
                }

                feed == ExploreFeed.FAVORITES && !loggedIn -> item {
                    Column(
                        Modifier.fillMaxWidth().padding(24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text(
                            text = stringResource(
                                R.string.platform_login_first,
                                selected.displayName,
                            ),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Spacer(Modifier.height(12.dp))
                        TextButton(
                            onClick = { navController.navigate(Screen.PlatformAccounts.route) }
                        ) { Text(stringResource(R.string.login)) }
                    }
                }

                error != null -> item {
                    Column(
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
                }

                selected == PlatformId.NETEASE && feed == ExploreFeed.FAVORITES -> {
                    if (playlists.isEmpty()) {
                        item {
                            Box(
                                Modifier.fillMaxWidth().padding(24.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = "这个账号还没有歌单",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    } else {
                        items(playlists, key = { it.stableKey }) { playlist ->
                            ListItem(
                                title = playlist.name,
                                subtitle = stringResource(R.string.track_count, playlist.trackCount),
                                thumbnailContent = { ListThumbnailImage(playlist.coverUrl) },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        playlist.platformId.toLongOrNull()?.let { id ->
                                            navController.navigate(
                                                PlaylistNav(
                                                    playlistId = id,
                                                    limit = playlist.trackCount.coerceAtLeast(1),
                                                )
                                            )
                                        }
                                    },
                            )
                        }
                    }
                }

                tracks.isEmpty() -> item {
                    Column(
                        Modifier.fillMaxWidth().padding(24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text(
                            text = stringResource(R.string.platform_no_tracks),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Spacer(Modifier.height(8.dp))
                        // 空列表有两种可能：确实没收藏，或者接口返回了但字段没解析出来。
                        // 把诊断信息显示出来，避免只能靠猜。
                        Text(
                            text = buildString {
                                append("诊断：平台=")
                                append(selected.displayName)
                                append("，登录=")
                                append(if (loggedIn) "是" else "否")
                                if (feed == ExploreFeed.FAVORITES) {
                                    append("，收藏接口返回空")
                                }
                            },
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }

                else -> {
                    val inner = folderTracks
                    if (inner != null) {
                        // 已进入某个收藏夹：顶部返回，下面是夹内音视频。
                        item {
                            Row(
                                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                TextButton(onClick = {
                                    folderTracks = null
                                    // 回到外层列表时重算是否还有下一页，
                                    // 否则会沿用收藏夹的判定结果而提前停止续页。
                                    endReached = tracks.size < FAVORITE_PAGE
                                }) {
                                    Text("← ${stringResource(R.string.platform_favorites)}")
                                }
                                Text(
                                    text = "$folderTitle · ${inner.size}",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                        if (inner.isEmpty()) {
                            item {
                                Box(
                                    Modifier.fillMaxWidth().padding(24.dp),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text(
                                        text = "这个收藏夹是空的",
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        } else {
                            items(inner, key = { it.stableKey }) { track ->
                                Box(Modifier.padding(horizontal = 12.dp)) {
                                    PlatformTrackRow(track) { play(track) }
                                }
                            }
                            // 收藏夹可能超过一页，滚到底自动续页。
                            if (!endReached) {
                                item {
                                    LaunchedEffect(inner.size) { loadMore() }
                                    LoadMoreRow()
                                }
                            }
                        }
                    } else {
                        // 收藏夹 / 普通曲目列表。
                        items(tracks, key = { it.stableKey }) { track ->
                            Box(Modifier.padding(horizontal = 12.dp)) {
                                PlatformTrackRow(track) {
                                    // B 站的收藏条目是收藏夹，点进去看内容；其余直接播放。
                                    if (track.extra["isFolder"] == "1") {
                                        openFolder(track)
                                    } else {
                                        play(track)
                                    }
                                }
                            }
                        }
                        // 「我喜欢」可能上千首，滚到底自动续页。
                        if (!endReached && tracks.isNotEmpty()) {
                            item {
                                LaunchedEffect(tracks.size) { loadMore() }
                                LoadMoreRow()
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
        )
    }

    // 版本选择：默认已自动播放最接近的，这里给用户在同一平台内换的权利。
    if (showSubstituteSheet) {
        val sourceName = substituteSource?.displayName.orEmpty()
        AlertDialog(
            onDismissRequest = { showSubstituteSheet = false },
            title = { Text(if (sourceName.isBlank()) "选择其他版本" else "${sourceName}的其他版本") },
            text = {
                if (substituteCandidates.isEmpty()) {
                    Text("暂时没有找到其他版本")
                } else {
                    LazyColumn(Modifier.heightIn(max = 320.dp)) {
                        items(substituteCandidates, key = { "${it.platform.key}:${it.track.stableKey}" }) { c ->
                            Column(
                                Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        showSubstituteSheet = false
                                        // 手动选版本时也要带上原曲名，
                                        // 否则 B 站视频没有字幕时就借不到歌词。
                                        val origin = substituteOrigin
                                        val enriched = if (origin != null) {
                                            c.track.copy(
                                                extra = c.track.extra + mapOf(
                                                    "originalName" to origin.name,
                                                    "originalArtists" to origin.artists,
                                                ),
                                            )
                                        } else {
                                            c.track
                                        }
                                        // 带上平台，保证换版本后顶部提示仍然可见。
                                        play(enriched, asSubstitute = c.platform)
                                    }
                                    .padding(vertical = 8.dp)
                            ) {
                                Text(
                                    text = c.track.name,
                                    style = MaterialTheme.typography.bodyMedium,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = "${c.platform.displayName} · ${c.track.displaySubtitle}",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showSubstituteSheet = false }) { Text("关闭") }
            },
        )
    }
}

/** 列表底部的续页指示，滚到它就会触发加载。 */
@Composable
private fun LoadMoreRow() {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 16.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
        Spacer(Modifier.width(10.dp))
        Text(
            text = "正在加载更多…",
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}
