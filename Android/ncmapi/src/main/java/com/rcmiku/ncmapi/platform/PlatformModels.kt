package com.rcmiku.ncmapi.platform

/**
 * 一个音乐平台的标识。
 *
 * 每个平台都有自己的账号体系、曲库和播放地址，不能互相替代：
 * 登录 QQ 音乐不会让网易云的会员歌曲变得可播放。
 */
enum class PlatformId(
    val key: String,
    val displayName: String,
    /** 平台主域名，用于 WebView 登录与 Cookie 归属判断。 */
    val cookieHosts: List<String>,
) {
    NETEASE("netease", "网易云音乐", listOf("music.163.com", "y.music.163.com")),
    // QQ 音乐登录经过 graph.qq.com -> xui.ptlogin2.qq.com，票据落在 qq.com 域下。
    QQ("qq", "QQ 音乐", listOf("y.qq.com", "qq.com", "ptlogin2.qq.com", "graph.qq.com")),
    BILIBILI("bilibili", "哔哩哔哩", listOf("bilibili.com", "passport.bilibili.com")),
    ;

    companion object {
        fun fromKey(key: String?): PlatformId? = entries.firstOrNull { it.key == key }
    }
}

/** 平台能力声明。界面据此决定显示哪些入口，避免给出做不到的承诺。 */
data class PlatformCapabilities(
    /** 支持搜索歌曲。 */
    val search: Boolean = false,
    /** 支持按关键词搜索歌单。 */
    val searchPlaylist: Boolean = false,
    /** 支持读取当前账号的红心 / 收藏。 */
    val favorites: Boolean = false,
    /** 支持把歌曲写入当前账号的收藏。 */
    val writeFavorite: Boolean = false,
    /** 支持读取账号自建歌单。 */
    val userPlaylists: Boolean = false,
    /** 支持歌词。 */
    val lyrics: Boolean = false,
    /** 支持多档音质选择。 */
    val qualitySelection: Boolean = false,
    /** 支持榜单。 */
    val charts: Boolean = false,
    /** 支持评论。 */
    val comments: Boolean = false,
)

/**
 * 统一后的歌曲模型。
 *
 * 各平台字段差异很大（QQ 用 songmid，B 站用 bvid），
 * 这里保留平台原始 ID 用于回查，同时提供展示与播放需要的公共字段。
 */
data class PlatformTrack(
    val platform: PlatformId,
    /** 平台内唯一 ID，用于取播放地址、歌词、收藏。 */
    val platformId: String,
    val name: String,
    val artists: String,
    val album: String = "",
    val albumId: String = "",
    val coverUrl: String = "",
    /** 时长，毫秒。0 表示未知。 */
    val durationMs: Long = 0,
    /** 平台标记的 VIP / 付费，仅用于展示，不代表可播。 */
    val isVip: Boolean = false,
    /** 额外原始信息，供平台自己的接口使用。 */
    val extra: Map<String, String> = emptyMap(),
) {
    /** 稳定的跨平台标识，用于收藏、缓存键与同版本匹配。 */
    val stableKey: String get() = "${platform.key}:$platformId"

    val displaySubtitle: String
        get() = buildString {
            append(artists.ifBlank { "未知歌手" })
            if (album.isNotBlank()) {
                append(" · ")
                append(album)
            }
        }
}

/** 播放地址查询结果。区分"拿到完整音频"和"只有试听"，避免把试听当完整播放。 */
sealed interface PlaybackSource {
    /** 完整可播放地址。 */
    data class Full(
        val url: String,
        val qualityLabel: String,
        val bitrateKbps: Int = 0,
        val format: String = "",
        /** 这个地址来自哪个平台；跨平台回退时与请求的平台可能不同。 */
        val servedBy: PlatformId,
        /**
         * 跨平台回退时，原本请求的平台。
         *
         * 非 null 表示这条音频是从别的平台找来的同版本，
         * 界面要明确告诉用户，避免"以为听的是 A 平台，其实是 B 平台"。
         */
        val substitutedFrom: PlatformId? = null,
        /**
         * 音频的 MIME 类型。
         *
         * B 站的 dash 地址没有文件扩展名，不声明类型时播放器会一直停在加载中。
         */
        val mimeType: String = "",
        /**
         * 跨平台换源时，实际提供音频的那个曲目。
         *
         * 必须带上：歌词、收藏、播放上报都应针对真正在播的平台。
         * 之前只带地址，导致换了源之后歌词仍然按原平台去查，查不到。
         */
        val substitutedTrack: PlatformTrack? = null,
    ) : PlaybackSource

    /** 只有试听片段。 */
    data class Trial(
        val url: String,
        val qualityLabel: String,
        val trialSeconds: Int = 0,
        val servedBy: PlatformId,
    ) : PlaybackSource

    /** 平台明确拒绝：版权、会员、地区或需要登录。 */
    data class Unavailable(
        val reason: UnavailableReason,
        val message: String,
        val platform: PlatformId,
    ) : PlaybackSource

    /** 网络或接口异常，可以重试。 */
    data class Failed(
        val message: String,
        val platform: PlatformId,
    ) : PlaybackSource
}

enum class UnavailableReason {
    /** 需要登录。 */
    LOGIN_REQUIRED,
    /** 需要会员 / 付费。 */
    VIP_REQUIRED,
    /** 版权或地区限制。 */
    COPYRIGHT,
    /** 平台没有该歌曲。 */
    NOT_FOUND,
    /** 该平台不支持播放。 */
    UNSUPPORTED,
}

/** 一个平台的账号状态。 */
data class PlatformAccountState(
    val platform: PlatformId,
    val loggedIn: Boolean,
    val nickname: String = "",
    val avatarUrl: String = "",
    val userId: String = "",
    /** VIP 类型，各平台含义不同，仅用于展示。 */
    val vipLabel: String = "",
    val errorMessage: String = "",
)

/** 歌词。原文与翻译分开，界面可独立开关。 */
data class PlatformLyric(
    val platform: PlatformId,
    val raw: String = "",
    val translated: String = "",
)
