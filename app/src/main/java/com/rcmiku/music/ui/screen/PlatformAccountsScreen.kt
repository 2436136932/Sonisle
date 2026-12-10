package com.rcmiku.music.ui.screen

import android.annotation.SuppressLint
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.navigation.NavController
import com.rcmiku.music.R
import com.rcmiku.music.platform.PlatformManager
import com.rcmiku.ncmapi.platform.PlatformAccountState
import com.rcmiku.ncmapi.platform.PlatformId
import com.rcmiku.ncmapi.utils.CookieKeys
import com.rcmiku.ncmapi.utils.parseCookieString
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 多平台账号页。
 *
 * 登录方式按"同机优先"设计：直接在这台手机的 WebView 里打开平台官方登录页，
 * 用户用手机号 / 短信 / 平台自带的扫码完成登录。
 * 平台只允许 App 内扫码时（例如需要另一台设备扫），在下方提供明确提示，
 * 不会把"打开了网页"当成"已登录"。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PlatformAccountsScreen(navController: NavController) {
    var accounts by remember { mutableStateOf<List<PlatformAccountState>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var loginTarget by remember { mutableStateOf<PlatformId?>(null) }
    val scope = rememberCoroutineScope()

    suspend fun refresh() {
        loading = true
        accounts = withContext(Dispatchers.IO) { PlatformManager.accountStates() }
        loading = false
    }

    LaunchedEffect(Unit) { refresh() }

    if (loginTarget != null) {
        PlatformLoginWebView(
            platform = loginTarget!!,
            onBack = { loginTarget = null },
            onSuccess = {
                loginTarget = null
                scope.launch { refresh() }
            },
        )
        return
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.platform_accounts)) },
                navigationIcon = {
                    IconButton(onClick = { navController.navigateUp() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = null)
                    }
                },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .padding(padding)
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = stringResource(R.string.platform_accounts_hint),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            if (loading) {
                Box(Modifier.fillMaxWidth().height(120.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator()
                }
            }

            PlatformId.entries.forEach { platform ->
                val state = accounts.firstOrNull { it.platform == platform }
                PlatformAccountCard(
                    platform = platform,
                    state = state,
                    onLogin = { loginTarget = platform },
                    onLogout = {
                        PlatformManager.logout(platform)
                        scope.launch { refresh() }
                    },
                )
            }
        }
    }
}

@Composable
private fun PlatformAccountCard(
    platform: PlatformId,
    state: PlatformAccountState?,
    onLogin: () -> Unit,
    onLogout: () -> Unit,
) {
    val loggedIn = state?.loggedIn == true
    Card(
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainer
        ),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(
                        text = platform.displayName,
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = when {
                            loggedIn -> state?.nickname.orEmpty().ifBlank { "已登录" }
                            state?.errorMessage?.isNotBlank() == true -> state.errorMessage
                            else -> "未登录"
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = if (loggedIn) {
                            MaterialTheme.colorScheme.primary
                        } else {
                            MaterialTheme.colorScheme.onSurfaceVariant
                        },
                    )
                }
                if (state?.vipLabel?.isNotBlank() == true) {
                    Text(
                        text = state.vipLabel,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.tertiary,
                    )
                    Spacer(Modifier.width(8.dp))
                }
                if (loggedIn) {
                    OutlinedButton(onClick = onLogout) {
                        Text(stringResource(R.string.logout))
                    }
                } else {
                    Button(onClick = onLogin) {
                        Text(stringResource(R.string.login))
                    }
                }
            }
        }
    }
}

/**
 * 单个平台的登录 WebView。
 *
 * 登录成功的判断是"拿到了该平台的关键 Cookie"，而不是"页面加载完成"。
 * 关键 Cookie 缺失时提示用户继续完成登录，不误判成功。
 */
@SuppressLint("SetJavaScriptEnabled")
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PlatformLoginWebView(
    platform: PlatformId,
    onBack: () -> Unit,
    onSuccess: () -> Unit,
) {
    val context = androidx.compose.ui.platform.LocalContext.current
    var webView: WebView? = null
    var status by remember { mutableStateOf("") }
    // 防止 OAuth 回调重复上报同一个 code。
    var codeSubmitted by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    /**
     * 判断登录是否真正成功。
     *
     * 依据是平台实际下发的主凭证，而不是"页面加载完了"：
     * - 网易云：MUSIC_U
     * - QQ 音乐：uin 必须有，票据可能叫 qm_keyst 或 qqmusic_key（不同入口写法不同）
     * - B 站：SESSDATA
     */
    fun requiredCookiesPresent(cookies: Map<String, String>): Boolean = when (platform) {
        PlatformId.NETEASE -> cookies[CookieKeys.MUSIC_U].orEmpty().isNotBlank()

        PlatformId.QQ -> {
            val uin = cookies["uin"].orEmpty().ifBlank { cookies["wxuin"].orEmpty() }
            val key = cookies["qm_keyst"].orEmpty()
                .ifBlank { cookies["qqmusic_key"].orEmpty() }
                .ifBlank { cookies["qqmusic_key_1"].orEmpty() }
            uin.isNotBlank() && key.isNotBlank()
        }

        PlatformId.BILIBILI -> cookies["SESSDATA"].orEmpty().isNotBlank()
    }

    fun collectCookies(): Map<String, String> {
        val manager = CookieManager.getInstance()
        manager.flush()
        // 除了平台已知域名，也采集 WebView 当前所在页面的域名。
        // QQ 的 OAuth 登录会经过 ptlogin2 / graph.qq.com 等多个域，
        // 票据不一定落在最初配置的那几个 host 上。
        val currentHost = runCatching {
            android.net.Uri.parse(webView?.url.orEmpty()).host
        }.getOrNull()
        val hosts = platform.cookieHosts.toMutableSet()
        if (!currentHost.isNullOrBlank()) hosts.add(currentHost)
        val urls = hosts.flatMap { host -> listOf("https://$host", "https://www.$host") }
        return buildMap {
            urls.forEach { url ->
                manager.getCookie(url)?.let { putAll(parseCookieString(it)) }
            }
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("${platform.displayName} · ${stringResource(R.string.login)}") },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = null)
                    }
                },
                actions = {
                    TextButton(
                        onClick = {
                            val cookies = collectCookies()
                            if (requiredCookiesPresent(cookies)) {
                                PlatformManager.saveSession(platform, cookies)
                                Toast.makeText(context, "登录成功", Toast.LENGTH_SHORT).show()
                                onSuccess()
                            } else {
                                // 把实际抓到的 Cookie 名显示出来，避免只能靠猜判断失败原因。
                                val names = cookies.keys.sorted().joinToString(", ")
                                status = context.getString(R.string.login_not_ready) +
                                    "\n已获取 Cookie：" +
                                    (names.ifBlank { "（无）" })
                            }
                        }
                    ) {
                        Text(stringResource(R.string.login_done))
                    }
                },
            )
        },
        contentWindowInsets = WindowInsets.safeDrawing,
    ) { padding ->
        Column(Modifier.padding(padding).fillMaxSize()) {
            if (status.isNotBlank()) {
                Text(
                    text = status,
                    modifier = Modifier.fillMaxWidth().padding(12.dp),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }
            AndroidView(
                modifier = Modifier.fillMaxSize(),
                factory = { ctx ->
                    WebView(ctx).apply {
                        layoutParams = ViewGroup.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT,
                        )
                        webViewClient = object : WebViewClient() {
                            /**
                             * 拦截非 http(s) 跳转。
                             *
                             * QQ 登录页会尝试打开 wtloginmqq:// 拉起手机 QQ，
                             * WebView 不认识这个 scheme，直接报 ERR_UNKNOWN_URL_SCHEME，
                             * 页面就停在一个错误页上，用户没法继续。
                             * 这里吞掉这类跳转，让用户留在网页登录界面。
                             */
                            override fun shouldOverrideUrlLoading(
                                view: WebView?,
                                request: android.webkit.WebResourceRequest?,
                            ): Boolean {
                                val scheme = runCatching {
                                    android.net.Uri.parse(request?.url?.toString().orEmpty())
                                        .scheme?.lowercase()
                                }.getOrNull()
                                if (scheme != null && scheme != "http" && scheme != "https") {
                                    status = "已阻止唤起 QQ 客户端，请用页面上的账号密码或扫码登录"
                                    return true
                                }
                                return false
                            }

                            override fun onPageFinished(view: WebView?, url: String?) {
                                val cookies = collectCookies()
                                if (requiredCookiesPresent(cookies)) {
                                    PlatformManager.saveSession(platform, cookies)
                                    Toast.makeText(ctx, "登录成功", Toast.LENGTH_SHORT).show()
                                    onSuccess()
                                    return
                                }

                                // QQ 的 OAuth 回调会把 code 带在 URL 上，但不会直接下发 qm_keyst。
                                // 必须把这个 code 上报给 QQ 音乐，服务端才会回写登录票据。
                                if (platform == PlatformId.QQ && url != null && !codeSubmitted) {
                                    val code = android.net.Uri.parse(url)
                                        .getQueryParameter("code")
                                    if (!code.isNullOrBlank()) {
                                        codeSubmitted = true
                                        scope.launch {
                                            val ok = withContext(Dispatchers.IO) {
                                                com.rcmiku.ncmapi.platform.qq.QqLoginHelper
                                                    .exchangeCodeForCookie(code)
                                            }
                                            if (ok) {
                                                // 上报成功后让页面再请求一次，票据会落到 Cookie 里。
                                                view?.loadUrl("https://y.qq.com/")
                                            } else {
                                                status = "QQ 登录凭证换取失败，请重试或改用扫码登录"
                                                codeSubmitted = false
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        settings.apply {
                            javaScriptEnabled = true
                            domStorageEnabled = true
                            databaseEnabled = true
                            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
                            // QQ 的登录页在移动 UA 下会优先尝试拉起 QQ 客户端；
                            // 用桌面 UA 让它走网页登录（账号密码 / 扫码）。
                            userAgentString = DESKTOP_USER_AGENT
                            useWideViewPort = true
                            loadWithOverviewMode = true
                        }
                        CookieManager.getInstance().setAcceptCookie(true)
                        // OAuth 回调依赖 Cookie，跨域跳转时必须允许第三方 Cookie。
                        CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)
                        webView = this
                        loadUrl(loginUrl(platform))
                    }
                },
            )
        }
    }
}

/**
 * 登录用的桌面 UA。
 *
 * QQ 的登录页会依据 UA 决定走"拉起 QQ 客户端"还是"网页登录"。
 * 移动 UA 下它会尝试 wtloginmqq:// 深度链接，WebView 不支持，
 * 页面直接停在 ERR_UNKNOWN_URL_SCHEME 错误页。
 * 用桌面 UA 可以稳定走网页登录，账号密码和扫码都可用。
 */
private const val DESKTOP_USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"

/**
 * 各平台官方登录页。
 *
 * QQ 音乐不能用 y.qq.com 的 PC 页面：它依赖弹 QQ 客户端，手机 WebView 走不通。
 * 正确做法是走 QQ 互联 OAuth，回调到 y.qq.com/portal/wx_redirect.html
 * （这是 QQ 音乐网页版实际使用的回调地址，callback.html 是 404）。
 * 登录成功后该页面会带上 code，需要再上报一次才会下发 qm_keyst。
 */
private fun loginUrl(platform: PlatformId): String = when (platform) {
    PlatformId.NETEASE -> "https://music.163.com/m/login"
    PlatformId.QQ ->
        "https://graph.qq.com/oauth2.0/authorize" +
            "?response_type=code" +
            "&client_id=100497308" +
            "&redirect_uri=" +
            java.net.URLEncoder.encode(
                "https://y.qq.com/portal/wx_redirect.html?login_type=1&surl=https%3A%2F%2Fy.qq.com%2F",
                "UTF-8",
            ) +
            "&state=state" +
            "&display=pc" +
            "&scope=get_user_info%2Cget_app_friends"
    PlatformId.BILIBILI -> "https://passport.bilibili.com/login"
}
