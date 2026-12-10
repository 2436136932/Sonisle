package com.rcmiku.ncmapi.platform

/**
 * 一个音乐平台需要实现的接口。
 *
 * 只声明真正做得稳的能力：做不到就返回明确的失败原因，不要假装成功，
 * 否则界面会把"同步失败"显示成"没有收藏"。
 */
interface MusicPlatform {
    val id: PlatformId

    val capabilities: PlatformCapabilities

    /** 是否已登录。各平台以自己的会话 Cookie / token 判断。 */
    fun isLoggedIn(): Boolean

    /** 读取账号信息，用于账号卡片展示。 */
    suspend fun account(): Result<PlatformAccountState>

    /** 退出登录，清空本平台会话。 */
    fun logout()

    /** 搜索歌曲。 */
    suspend fun searchTracks(keyword: String, offset: Int, limit: Int): Result<List<PlatformTrack>>

    /** 搜索歌单。不支持时返回失败，由界面隐藏入口。 */
    suspend fun searchPlaylists(keyword: String, offset: Int, limit: Int): Result<List<PlatformPlaylist>>

    /** 解析播放地址。必须区分完整音频与试听。 */
    suspend fun resolvePlayback(
        track: PlatformTrack,
        preferredQuality: String,
    ): Result<PlaybackSource>

    /** 歌词。 */
    suspend fun lyrics(track: PlatformTrack): Result<PlatformLyric>

    /** 账号收藏的歌曲。 */
    suspend fun favoriteTracks(offset: Int, limit: Int): Result<List<PlatformTrack>>

    /** 写入 / 取消收藏。 */
    suspend fun setFavorite(track: PlatformTrack, liked: Boolean): Result<Unit>

    /** 账号自建歌单。 */
    suspend fun userPlaylists(offset: Int, limit: Int): Result<List<PlatformPlaylist>>

    /** 歌单内的歌曲。 */
    suspend fun playlistTracks(
        playlistId: String,
        offset: Int,
        limit: Int,
    ): Result<List<PlatformTrack>>

    /**
     * 平台热门歌曲 / 榜单。
     *
     * 各平台榜单接口差异大，做不到的返回失败并说明原因，
     * 界面据此隐藏或提示，不假装有数据。
     */
    suspend fun hotTracks(offset: Int, limit: Int): Result<List<PlatformTrack>> =
        Result.failure(UnsupportedOperationException("该平台暂不支持热门榜单"))

    /**
     * 「我喜欢」是否应该按收藏夹分组展示。
     *
     * B 站的收藏本来就是多个收藏夹，直接把所有内容混成一个列表会丢失结构，
     * 用户也没法只挑某一个收藏夹来听。
     */
    val favoritesAreFolders: Boolean
        get() = false
}

/** 统一后的歌单模型。 */
data class PlatformPlaylist(
    val platform: PlatformId,
    val platformId: String,
    val name: String,
    val coverUrl: String = "",
    val trackCount: Int = 0,
    val creatorName: String = "",
    /** 是否由当前账号创建（与"收藏"区分）。 */
    val isOwnedByUser: Boolean = false,
) {
    val stableKey: String get() = "${platform.key}:$platformId"
}
