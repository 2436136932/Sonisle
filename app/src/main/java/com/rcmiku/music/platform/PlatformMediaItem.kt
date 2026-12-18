package com.rcmiku.music.platform

import android.os.Bundle
import androidx.core.net.toUri
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import com.rcmiku.music.constants.MediaSessionConstants
import com.rcmiku.ncmapi.platform.PlatformId
import com.rcmiku.ncmapi.platform.PlatformTrack
import com.rcmiku.ncmapi.platform.PlaybackSource
import com.rcmiku.ncmapi.utils.json

/** 播放时把平台信息塞进 MediaItem，播放服务据此决定用哪个平台取流。 */
const val EXTRA_PLATFORM_KEY = "platformKey"
const val EXTRA_PLATFORM_ID = "platformId"
const val EXTRA_PLATFORM_TRACK = "platformTrack"

/**
 * 换源后“用户原本点的那首歌”的身份。
 *
 * 实际播放的 MediaItem 元数据必须属于提供音源的平台（歌词、收藏、播放上报都靠它），
 * 但界面列表高亮应该回到用户点击的原曲目，所以在 extras 里额外保留原曲目身份。
 */
const val EXTRA_ORIGIN_PLATFORM_KEY = "originPlatformKey"
const val EXTRA_ORIGIN_PLATFORM_ID = "originPlatformId"
const val EXTRA_ORIGIN_TRACK_NAME = "originTrackName"

/** 一首曲目在播放列表里的身份。 */
data class PlaybackIdentity(
    val platform: PlatformId,
    val platformId: String,
)

fun PlatformTrack.playbackIdentity() = PlaybackIdentity(platform, platformId)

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
 * 播放解析结果对应的 MediaItem。
 *
 * [source] 里实际提供音源的曲目与 [origin] 可能不同：自动换源时 origin 是用户点击的原曲目，
 * 用户手动选择其他版本时 origin 是换源前的基准曲目。把 origin 写入 extras，
 * 列表、队列和正在播放页就能把高亮打回用户熟悉的原曲目。
 */
fun PlatformTrack.toMediaItem(
    source: PlaybackSource.Full,
    origin: PlatformTrack = this,
): MediaItem {
    val servedTrack = source.substitutedTrack ?: this
    val base = servedTrack.toMediaItem(source.url, source.mimeType)
    val extras = Bundle(base.mediaMetadata.extras ?: Bundle()).apply {
        putString(EXTRA_ORIGIN_PLATFORM_KEY, origin.platform.key)
        putString(EXTRA_ORIGIN_PLATFORM_ID, origin.platformId)
        putString(EXTRA_ORIGIN_TRACK_NAME, origin.name)
    }
    return base.buildUpon()
        .setMediaMetadata(base.mediaMetadata.buildUpon().setExtras(extras).build())
        .build()
}

/**
 * 取用于列表高亮的身份：换源时返回原曲目身份，否则返回当前曲目身份。
 */
fun MediaItem.playbackIdentity(): PlaybackIdentity? {
    val extras = mediaMetadata.extras ?: Bundle()
    val originPlatform = extras.getString(EXTRA_ORIGIN_PLATFORM_KEY)
        ?.let { PlatformId.fromKey(it) }
    val originId = extras.getString(EXTRA_ORIGIN_PLATFORM_ID)
    if (originPlatform != null && !originId.isNullOrBlank()) {
        return PlaybackIdentity(originPlatform, originId)
    }

    val platform = extras.getString(EXTRA_PLATFORM_KEY)?.let { PlatformId.fromKey(it) }
        ?: if (mediaId.contains(':')) {
            PlatformId.fromKey(mediaId.substringBefore(':')) ?: PlatformId.NETEASE
        } else {
            PlatformId.NETEASE
        }
    val platformId = extras.getString(EXTRA_PLATFORM_ID)
        ?: if (platform != PlatformId.NETEASE && mediaId.contains(':')) {
            mediaId.substringAfter(':')
        } else {
            mediaId
        }
    if (platformId.isBlank()) return null
    return PlaybackIdentity(platform, platformId)
}

/** 网易云列表只要拿到原曲目的网易云 ID 就能继续用原来的数字 ID 高亮逻辑。 */
fun MediaItem.originNetEaseId(): Long? =
    playbackIdentity()?.takeIf { it.platform == PlatformId.NETEASE }?.platformId?.toLongOrNull()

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
    // 原曲名等额外信息必须一起保留：换源后歌词取不到时，要靠 originalName/originalArtists 去借歌词。
    val extra: Map<String, String> = emptyMap(),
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
    extra = extra,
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
        extra = data.extra,
    )
}
