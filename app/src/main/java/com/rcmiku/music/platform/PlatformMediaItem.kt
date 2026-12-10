package com.rcmiku.music.platform

import android.os.Bundle
import androidx.core.net.toUri
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import com.rcmiku.music.constants.MediaSessionConstants
import com.rcmiku.ncmapi.platform.PlatformTrack
import com.rcmiku.ncmapi.utils.json

/** 播放时把平台信息塞进 MediaItem，播放服务据此决定用哪个平台取流。 */
const val EXTRA_PLATFORM_KEY = "platformKey"
const val EXTRA_PLATFORM_ID = "platformId"
const val EXTRA_PLATFORM_TRACK = "platformTrack"

/**
 * 平台歌曲转 MediaItem。
 *
 * [uri] 可以直接给本地文件（离线播放），也可以留空由播放服务按平台解析。
 * mediaId 用 "platform:platformId"，避免不同平台的数字 ID 撞车。
 */
fun PlatformTrack.toMediaItem(uri: String? = null, mimeType: String? = null): MediaItem {
    val builder = MediaItem.Builder()
        // 网易云沿用纯数字 mediaId：播放上报、收藏切换都依赖 mediaId.toLongOrNull()，
        // 加前缀会让这些既有逻辑静默失效。其他平台才用 "platform:id" 形式避免撞号。
        .setMediaId(if (platform == com.rcmiku.ncmapi.platform.PlatformId.NETEASE) platformId else stableKey)
        .setMediaMetadata(
            MediaMetadata.Builder()
                .setTitle(name.ifBlank { "未知歌曲" })
                .setArtist(artists)
                .setAlbumTitle(album.ifBlank { null })
                // 封面地址可能为空或格式不合法，解析失败时不能让它拖垮整次播放。
                .setArtworkUri(
                    coverUrl.takeIf { it.isNotBlank() }
                        ?.let { runCatching { it.toUri() }.getOrNull() }
                )
                .setExtras(
                    Bundle().apply {
                        putString(EXTRA_PLATFORM_KEY, platform.key)
                        putString(EXTRA_PLATFORM_ID, platformId)
                        // 序列化失败时不该让播放整体失败，降级为不带曲目信息。
                        putString(
                            EXTRA_PLATFORM_TRACK,
                            runCatching { json.encodeToString(serializeTrack()) }.getOrNull(),
                        )
                        putLong(MediaSessionConstants.EXTRA_DURATION_MS, durationMs)
                    }
                )
                .build()
        )
    if (!uri.isNullOrBlank()) {
        runCatching {
            builder.setUri(uri)
            // B 站的 dash 音频地址没有扩展名提示，必须显式声明 MIME，
            // 否则播放器无法初始化解码器，会一直停在加载中。
            val declared = mimeType?.takeIf { it.isNotBlank() }
            if (declared != null) {
                builder.setMimeType(declared)
            }
        }
    }
    return builder.build()
}

/**
 * 可序列化的精简副本。
 *
 * 直接序列化 [PlatformTrack] 需要给它加 @Serializable，
 * 这里显式转换，避免把序列化注解扩散到公共模型。
 */
@kotlinx.serialization.Serializable
private data class SerializableTrack(
    val platform: String,
    val platformId: String,
    val name: String,
    val artists: String,
    val album: String,
    val albumId: String,
    val coverUrl: String,
    val durationMs: Long,
    val isVip: Boolean,
)

private fun PlatformTrack.serializeTrack() = SerializableTrack(
    platform = platform.key,
    platformId = platformId,
    name = name,
    artists = artists,
    album = album,
    albumId = albumId,
    coverUrl = coverUrl,
    durationMs = durationMs,
    isVip = isVip,
)

/** 从 MediaItem 还原平台信息；非平台歌曲返回 null。 */
fun MediaItem.platformTrack(): PlatformTrack? {
    val bundle = mediaMetadata.extras ?: return null
    val platformKey = bundle.getString(EXTRA_PLATFORM_KEY) ?: return null
    val encoded = bundle.getString(EXTRA_PLATFORM_TRACK) ?: return null
    val platform = com.rcmiku.ncmapi.platform.PlatformId.fromKey(platformKey) ?: return null
    val data = runCatching {
        json.decodeFromString<SerializableTrack>(encoded)
    }.getOrNull() ?: return null
    return PlatformTrack(
        platform = platform,
        platformId = data.platformId,
        name = data.name,
        artists = data.artists,
        album = data.album,
        albumId = data.albumId,
        coverUrl = data.coverUrl,
        durationMs = data.durationMs,
        isVip = data.isVip,
    )
}
