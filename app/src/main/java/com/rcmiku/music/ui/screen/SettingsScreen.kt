package com.rcmiku.music.ui.screen

import android.os.Build
import android.content.Intent
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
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
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.navigation.NavHostController
import androidx.media3.common.util.UnstableApi
import com.rcmiku.music.BuildConfig
import android.widget.Toast
import com.rcmiku.music.R
import com.rcmiku.music.constants.SettingItemCorner
import com.rcmiku.music.constants.SettingItemHeight
import com.rcmiku.music.constants.SettingItemSubCorner
import com.rcmiku.music.constants.audioCacheMaxSizeKey
import com.rcmiku.music.constants.audioQualityKey
import com.rcmiku.music.constants.autoCheckUpdateKey
import com.rcmiku.music.constants.autoSkipNextOnErrorKey
import com.rcmiku.music.constants.dynamicThemeColorKey
import com.rcmiku.music.constants.ncmCookieKey
import com.rcmiku.music.constants.themeSeedColorKey
import com.rcmiku.music.constants.unblockBaseUrlKey
import com.rcmiku.music.constants.use40DpIconKey
import com.rcmiku.music.ui.components.Dialog
import com.rcmiku.music.ui.components.CacheManagementDialog
import com.rcmiku.music.ui.components.SongQualityDialog
import com.rcmiku.music.ui.components.ThemeSeedDialog
import com.rcmiku.music.ui.components.UpdateAvailableDialog
import com.rcmiku.music.ui.components.UpdateResultDialog
import com.rcmiku.music.ui.components.UrlEditDialog
import com.rcmiku.music.ui.components.formatCacheSize
import com.rcmiku.music.ui.icons.AudioLines
import com.rcmiku.music.ui.icons.Dns
import com.rcmiku.music.ui.icons.Github
import com.rcmiku.music.ui.icons.GraphicEq
import com.rcmiku.music.ui.icons.Login
import com.rcmiku.music.ui.icons.Logout
import com.rcmiku.music.ui.icons.PlayPause
import com.rcmiku.music.ui.icons.Search
import com.rcmiku.music.ui.icons.SkipNext
import com.rcmiku.music.ui.icons.Update
import com.rcmiku.music.ui.icons.UserRound
import com.rcmiku.music.ui.icons.VipUser
import com.rcmiku.music.update.UpdateInfo
import com.rcmiku.music.platform.PlatformManager
import com.rcmiku.music.update.UpdateApi
import com.rcmiku.music.update.ApkDownloadState
import com.rcmiku.music.update.UpdateInstaller
import com.rcmiku.music.update.markUpdateSeen
import com.rcmiku.music.update.openUpdatePage
import com.rcmiku.music.ui.navigation.Screen
import com.rcmiku.music.ui.theme.AppThemeSeed
import com.rcmiku.music.playback.AudioCache
import com.rcmiku.music.utils.CacheCleaner
import com.rcmiku.music.utils.getItemShape
import com.rcmiku.music.utils.rememberEnumPreference
import com.rcmiku.music.utils.rememberPreference
import com.rcmiku.ncmapi.api.player.SongLevel
import com.rcmiku.ncmapi.utils.DebugLog
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@androidx.annotation.OptIn(UnstableApi::class)
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(navController: NavHostController) {
    val uriHandler = LocalUriHandler.current
    val context = LocalContext.current
    val coroutineScope = rememberCoroutineScope()

    var use40DpIcon by rememberPreference(use40DpIconKey, false)
    var audioQuality by rememberEnumPreference(audioQualityKey, defaultValue = SongLevel.STANDARD)
    var useDynamicThemeColor by rememberPreference(dynamicThemeColorKey, false)
    var themeSeed by rememberEnumPreference(themeSeedColorKey, defaultValue = AppThemeSeed.PURPLE)
    var autoSkipNextOnError by rememberPreference(autoSkipNextOnErrorKey, false)
    var ncmCookie by rememberPreference(ncmCookieKey, "")
    var unblockBaseUrl by rememberPreference(unblockBaseUrlKey, "https://unm-server.focalors.ltd")
    var audioCacheMaxSize by rememberPreference(
        audioCacheMaxSizeKey,
        AudioCache.DEFAULT_MAX_SIZE_BYTES,
    )
    var audioCacheSpace by remember { mutableStateOf(0L) }
    var totalCacheSpace by remember { mutableStateOf(0L) }
    var showClearCacheDialog by remember { mutableStateOf(false) }
    var clearingCache by remember { mutableStateOf(false) }

    var showQualityDialog by remember { mutableStateOf(false) }
    var showThemeSeedDialog by remember { mutableStateOf(false) }
    var showUnblockUrlDialog by remember { mutableStateOf(false) }
    var showCacheDialog by remember { mutableStateOf(false) }
    var logout by rememberSaveable { mutableStateOf(false) }

    var autoCheckUpdate by rememberPreference(autoCheckUpdateKey, true)
    var checkingUpdate by remember { mutableStateOf(false) }
    var updateResultMessage by remember { mutableStateOf<String?>(null) }
    var updateDialogInfo by remember { mutableStateOf<UpdateInfo?>(null) }
    var updateDownloadState by remember { mutableStateOf<ApkDownloadState>(ApkDownloadState.Idle) }

    // 已登录的平台数量：从账号页返回后要能刷新，否则设置里的文案会停在旧状态。
    var loggedInPlatformCount by remember { mutableStateOf(0) }
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(lifecycleOwner) {
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            loggedInPlatformCount = withContext(Dispatchers.IO) {
                PlatformManager.all().count { it.isLoggedIn() }
            }
        }
    }
    val updateSubtitle = if (checkingUpdate) {
        stringResource(R.string.update_checking)
    } else {
        stringResource(R.string.version_label, BuildConfig.VERSION_NAME)
    }

    val dynamicColorAvailable = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
    val appearanceTitle = "\u5916\u89c2\u8bbe\u7f6e"
    val appearanceSubtitle = when {
        useDynamicThemeColor && dynamicColorAvailable -> "\u58c1\u7eb8\u52a8\u6001\u53d6\u8272"
        useDynamicThemeColor -> "\u58c1\u7eb8\u52a8\u6001\u53d6\u8272 (\u5f53\u524d\u4e0d\u53ef\u7528)"
        else -> "\u4e3b\u9898\u8272: ${themeSeed.label}"
    }

    suspend fun refreshCacheSpace() {
        audioCacheSpace = withContext(Dispatchers.IO) {
            AudioCache.cacheSpace(context.applicationContext)
        }
        // 顺带刷新总占用（音频 + 图片），清理项要显示这个数。
        totalCacheSpace = CacheCleaner.totalSize(context.applicationContext)
    }

    LaunchedEffect(Unit) {
        refreshCacheSpace()
    }

    val baseSettingItems = listOf(
        SettingItemData(
            title = appearanceTitle,
            subtitle = appearanceSubtitle,
            imageVector = GraphicEq,
            onClick = { showThemeSeedDialog = true }
        ),
        SettingItemData(
            // 统一入口：点「登录」进入多平台账号页，不再只跳网易云。
            title = stringResource(if (loggedInPlatformCount > 0) R.string.platform_accounts else R.string.login),
            subtitle = if (loggedInPlatformCount > 0) {
                stringResource(R.string.platform_logged_in_count, loggedInPlatformCount)
            } else {
                stringResource(R.string.platform_accounts_hint)
            },
            imageVector = if (loggedInPlatformCount > 0) Logout else Login,
            onClick = { navController.navigate(Screen.PlatformAccounts.route) }
        ),
        SettingItemData(
            title = stringResource(R.string.command_button),
            subtitle = stringResource(R.string.command_button_subtitle),
            imageVector = PlayPause,
            trailingContent = {
                Switch(
                    checked = use40DpIcon,
                    onCheckedChange = { use40DpIcon = it }
                )
                Spacer(Modifier.width(12.dp))
            },
            onClick = { use40DpIcon = !use40DpIcon }
        ),
        SettingItemData(
            title = stringResource(R.string.audio_quality),
            subtitle = when (audioQuality) {
                SongLevel.STANDARD -> stringResource(R.string.standard)
                SongLevel.HIGHER -> stringResource(R.string.higer)
                SongLevel.EXHIGH -> stringResource(R.string.exhigh)
                SongLevel.LOSSLESS -> stringResource(R.string.lossless)
                SongLevel.HIRES -> stringResource(R.string.hi_res)
            },
            imageVector = GraphicEq,
            onClick = { showQualityDialog = true }
        ),
        SettingItemData(
            title = stringResource(R.string.cache_management),
            subtitle = stringResource(
                R.string.cache_summary,
                formatCacheSize(audioCacheSpace),
                formatCacheSize(audioCacheMaxSize),
            ),
            imageVector = AudioLines,
            onClick = {
                showCacheDialog = true
                coroutineScope.launch { refreshCacheSpace() }
            },
        ),
        SettingItemData(
            title = "清理缓存",
            subtitle = when {
                clearingCache -> "正在清理…"
                totalCacheSpace <= 0L -> "当前没有可清理的缓存"
                else -> "音频与图片缓存共占用 ${formatCacheSize(totalCacheSpace)}"
            },
            imageVector = AudioLines,
            onClick = {
                showClearCacheDialog = true
                coroutineScope.launch { refreshCacheSpace() }
            },
        ),
        SettingItemData(
            title = stringResource(R.string.auto_skip),
            imageVector = SkipNext,
            trailingContent = {
                Switch(
                    checked = autoSkipNextOnError,
                    onCheckedChange = { autoSkipNextOnError = it }
                )
                Spacer(Modifier.width(12.dp))
            },
            onClick = { autoSkipNextOnError = !autoSkipNextOnError }
        ),
        SettingItemData(
            title = stringResource(R.string.unblock_server),
            subtitle = unblockBaseUrl,
            imageVector = Dns,
            onClick = { showUnblockUrlDialog = true }
        ),
        SettingItemData(
            title = stringResource(R.string.check_update),
            subtitle = updateSubtitle,
            imageVector = Update,
            onClick = {
                if (!checkingUpdate) {
                    checkingUpdate = true
                    coroutineScope.launch {
                        try {
                            UpdateApi.checkForUpdate(BuildConfig.VERSION_NAME).fold(
                                onSuccess = { info ->
                                    if (info != null) {
                                        updateDialogInfo = info
                                    } else {
                                        updateResultMessage = context.getString(R.string.update_up_to_date)
                                    }
                                },
                                onFailure = {
                                    updateResultMessage = context.getString(R.string.update_failed)
                                },
                            )
                        } finally {
                            checkingUpdate = false
                        }
                    }
                }
            }
        ),
        SettingItemData(
            title = stringResource(R.string.update_auto_check),
            subtitle = stringResource(R.string.update_auto_check_summary),
            imageVector = Update,
            trailingContent = {
                Switch(
                    checked = autoCheckUpdate,
                    onCheckedChange = { autoCheckUpdate = it }
                )
                Spacer(Modifier.width(12.dp))
            },
            onClick = { autoCheckUpdate = !autoCheckUpdate }
        )
    )

    val settingsItems = listOf(
        SettingItemData(
            title = stringResource(R.string.offline_manager),
            imageVector = AudioLines,
            onClick = { navController.navigate(Screen.Offline.route) }
        ),
        SettingItemData(
            title = stringResource(R.string.multi_platform_search),
            imageVector = Search,
            onClick = { navController.navigate(Screen.MultiSearch.route) }
        ),
        SettingItemData(
            // 平台接口出问题时，把诊断日志复制出来就能定位字段或鉴权问题。
            title = "复制诊断日志",
            subtitle = "闪退或播放失败后，复制这里的内容发给开发者",
            imageVector = Search,
            onClick = {
                val log = com.rcmiku.ncmapi.utils.DebugLog.export()
                val clipboard = context.getSystemService(
                    android.content.Context.CLIPBOARD_SERVICE
                ) as android.content.ClipboardManager
                clipboard.setPrimaryClip(
                    android.content.ClipData.newPlainText("SonisleLog", log)
                )
                Toast.makeText(
                    context,
                    if (log.isBlank()) "暂无日志，请先复现一次问题" else "日志已复制",
                    Toast.LENGTH_SHORT,
                ).show()
            }
        ),
        SettingItemData(
            title = "2436136932",
            imageVector = UserRound,
            onClick = { uriHandler.openUri("https://github.com/2436136932") }
        ),
        SettingItemData(
            title = stringResource(R.string.contact_author),
            imageVector = VipUser,
            onClick = { uriHandler.openUri("https://github.com/2436136932/Sonisle/issues") }
        ),
        SettingItemData(
            title = stringResource(R.string.source_code),
            imageVector = Github,
            onClick = { uriHandler.openUri("https://github.com/2436136932/Sonisle") }
        ),
        SettingItemData(
            title = stringResource(R.string.export_debug_log),
            imageVector = Dns,
            onClick = {
                val shareIntent = Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    putExtra(Intent.EXTRA_SUBJECT, context.getString(R.string.debug_log_subject))
                    putExtra(
                        Intent.EXTRA_TEXT,
                        DebugLog.export().ifBlank { context.getString(R.string.no_debug_log) }
                    )
                }
                context.startActivity(Intent.createChooser(shareIntent, null))
            }
        )
    )

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.settings)) },
                navigationIcon = {
                    IconButton(onClick = { navController.navigateUp() }) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = null
                        )
                    }
                },
            )
        }
    ) { padding ->
        LazyColumn(
            modifier = Modifier.padding(horizontal = 12.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
            contentPadding = padding
        ) {
            item {
                Text(
                    stringResource(R.string.basic_settings),
                    modifier = Modifier.padding(12.dp),
                    style = MaterialTheme.typography.titleSmall
                )
            }

            itemsIndexed(baseSettingItems) { index, item ->
                val shape = getItemShape(
                    prevItem = baseSettingItems.getOrNull(index - 1),
                    nextItem = baseSettingItems.getOrNull(index + 1),
                    corner = SettingItemCorner,
                    subCorner = SettingItemSubCorner,
                )

                SettingCard(
                    title = item.title,
                    description = item.subtitle,
                    shape = shape,
                    imageVector = item.imageVector,
                    onClick = item.onClick,
                    trailingContent = item.trailingContent
                )
            }

            item {
                Text(
                    stringResource(R.string.about),
                    modifier = Modifier.padding(12.dp),
                    style = MaterialTheme.typography.titleSmall
                )
            }

            itemsIndexed(settingsItems) { index, item ->
                val shape = getItemShape(
                    prevItem = settingsItems.getOrNull(index - 1),
                    nextItem = settingsItems.getOrNull(index + 1),
                    corner = SettingItemCorner,
                    subCorner = SettingItemSubCorner,
                )
                SettingCard(
                    title = item.title,
                    description = item.subtitle,
                    imageVector = item.imageVector,
                    shape = shape,
                    onClick = item.onClick,
                    trailingContent = item.trailingContent,
                )
            }
        }
    }

    if (showQualityDialog) {
        SongQualityDialog(
            currentLevel = audioQuality,
            onDismiss = { showQualityDialog = false },
            onQualitySelected = { audioQuality = it }
        )
    }

    if (showThemeSeedDialog) {
        ThemeSeedDialog(
            currentSeed = themeSeed,
            dynamicColorAvailable = dynamicColorAvailable,
            dynamicColorEnabled = useDynamicThemeColor,
            onDismiss = { showThemeSeedDialog = false },
            onDynamicColorChange = { useDynamicThemeColor = it },
            onSeedSelected = { themeSeed = it }
        )
    }

    if (showCacheDialog) {
        CacheManagementDialog(
            cacheSpaceBytes = audioCacheSpace,
            currentMaxBytes = audioCacheMaxSize,
            onMaxSizeSelected = { maxSizeBytes ->
                audioCacheMaxSize = maxSizeBytes
                coroutineScope.launch {
                    withContext(Dispatchers.IO) {
                        AudioCache.setMaxSize(context.applicationContext, maxSizeBytes)
                    }
                    refreshCacheSpace()
                }
            },
            onClearCache = {
                coroutineScope.launch {
                    withContext(Dispatchers.IO) {
                        AudioCache.clear(context.applicationContext)
                    }
                    refreshCacheSpace()
                }
            },
            onDismiss = { showCacheDialog = false },
        )
    }

    if (showClearCacheDialog) {
        Dialog(
            dialogTitle = "清理缓存",
            dialogText = if (totalCacheSpace <= 0L) {
                "当前没有可清理的缓存。"
            } else {
                "将清除 ${formatCacheSize(totalCacheSpace)} 的音频与图片缓存。\n" +
                    "已下载的歌曲和所有设置不受影响；\n" +
                    "正在播放的歌曲可能需要重新缓冲。"
            },
            onConfirmation = {
                showClearCacheDialog = false
                if (totalCacheSpace > 0L) {
                    clearingCache = true
                    coroutineScope.launch {
                        CacheCleaner.clearAll(context.applicationContext)
                        refreshCacheSpace()
                        clearingCache = false
                    }
                }
            },
            onDismissRequest = { showClearCacheDialog = false },
        )
    }

    if (logout) {
        Dialog(
            onConfirmation = {
                ncmCookie = ""
                logout = false
            },
            onDismissRequest = {
                logout = false
            },
            dialogTitle = stringResource(R.string.logout),
        )
    }

    if (showUnblockUrlDialog) {
        UrlEditDialog(
            title = stringResource(R.string.unblock_server),
            currentUrl = unblockBaseUrl,
            defaultUrl = "https://unm-server.focalors.ltd",
            onDismiss = { showUnblockUrlDialog = false },
            onConfirm = { unblockBaseUrl = it }
        )
    }

    updateDialogInfo?.let { info ->
        UpdateAvailableDialog(
            info = info,
            downloadState = updateDownloadState,
            onDismiss = {
                coroutineScope.launch { context.markUpdateSeen(info.latestVersionName) }
                updateDialogInfo = null
                updateDownloadState = ApkDownloadState.Idle
            },
            onDownload = {
                // 应用内直接下载并安装，不跳浏览器。
                updateDownloadState = ApkDownloadState.Downloading(0, info.apkSizeBytes)
                coroutineScope.launch {
                    val started = UpdateInstaller.startDownload(context, info)
                    if (started.isFailure) {
                        updateDownloadState = ApkDownloadState.Failed(
                            started.exceptionOrNull()?.message ?: "无法开始下载"
                        )
                        return@launch
                    }
                    updateDownloadState = UpdateInstaller.awaitDownload(
                        context = context,
                        downloadId = started.getOrThrow(),
                        expectedBytes = info.apkSizeBytes,
                        onProgress = { updateDownloadState = it },
                    )
                    context.markUpdateSeen(info.latestVersionName)
                }
            },
            onInstall = {
                val ready = updateDownloadState as? ApkDownloadState.Ready
                    ?: return@UpdateAvailableDialog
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

    updateResultMessage?.let { message ->
        UpdateResultDialog(
            title = stringResource(R.string.check_update),
            message = message,
            onDismiss = { updateResultMessage = null },
        )
    }
}

@Composable
fun SettingCard(
    title: String,
    description: String? = null,
    imageVector: ImageVector,
    shape: Shape,
    onClick: (() -> Unit)? = null,
    trailingContent: @Composable (() -> Unit)? = null,
) {
    Card(
        shape = shape,
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer)
    ) {
        SettingItem(
            imageVector = imageVector,
            title = title,
            description = description,
            onClick = onClick,
            trailingContent = trailingContent
        )
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun SettingItem(
    imageVector: ImageVector,
    title: String,
    description: String? = null,
    onClick: (() -> Unit)? = null,
    trailingContent: @Composable (() -> Unit)? = null
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = SettingItemHeight)
            .combinedClickable(onClick = { onClick?.invoke() }),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Image(
            imageVector = imageVector,
            contentDescription = null,
            colorFilter = ColorFilter.tint(MaterialTheme.colorScheme.surfaceTint),
            modifier = Modifier.padding(start = 12.dp)
        )
        Column(
            modifier = Modifier
                .weight(1f)
                .padding(12.dp),
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleMedium,
                overflow = TextOverflow.Ellipsis,
                maxLines = 1
            )
            if (description != null) {
                Text(
                    text = description,
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.secondary
                )
            }
        }
        trailingContent?.invoke()
    }
}

data class SettingItemData(
    val title: String,
    val subtitle: String? = null,
    val imageVector: ImageVector,
    val onClick: (() -> Unit)? = null,
    val trailingContent: @Composable (() -> Unit)? = null
)
