package com.rcmiku.music.extensions

import android.net.Uri
import android.os.Bundle
import androidx.core.net.toUri
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import com.rcmiku.music.constants.MediaSessionConstants
import com.rcmiku.ncmapi.api.player.PlayerApi
import com.rcmiku.ncmapi.api.player.SongLevel
import com.rcmiku.music.utils.CoverImageSize
import com.rcmiku.music.utils.toCoverImageUrl
import com.rcmiku.ncmapi.model.CloudSong
import com.rcmiku.ncmapi.model.Radio
import com.rcmiku.ncmapi.model.Song
import com.rcmiku.ncmapi.platform.PlatformId
import com.rcmiku.ncmapi.utils.json

private fun Song.encodeUri(): String {
    return buildString {
        append(id)
        append("?fee=")
        append(fee)
        privilege?.let {
            append("&pl=")
            append(it.pl)
            append("&dl=")
            append(it.dl)
            append("&fl=")
            append(it.fl)
            append("&st=")
            append(it.st)
        }
    }
}

fun Song.toMediaItem(sourceId: Long = 0L, sourceName: String = "list") =
    MediaItem.Builder()
        .setUri(this.encodeUri())
        .setMediaId(this.id.toString())
        .setMediaMetadata(
            MediaMetadata.Builder()
                .setArtist(this.ar.joinToString("/") { it.name })
                .setTitle(this.name)
                .setArtworkUri(this.al.picUrl.toCoverImageUrl(CoverImageSize.DETAIL)?.toUri())
                .setExtras(Bundle().apply {
                    putString(
                        "song",
                        json.encodeToString(this@toMediaItem)
                    )
                    putLong(MediaSessionConstants.EXTRA_SOURCE_ID, sourceId)
                    putString(MediaSessionConstants.EXTRA_SOURCE_NAME, sourceName)
                    putLong(MediaSessionConstants.EXTRA_DURATION_MS, dt)
                    putString("platformKey", PlatformId.NETEASE.key)
                })
                .build()
        )
        .build()


fun List<Song>.toMediaItemList(sourceId: Long = 0L, sourceName: String = "list") =
    this.map { song ->
        val extras = Bundle().apply {
            putString("song", json.encodeToString(song))
            putLong(MediaSessionConstants.EXTRA_SOURCE_ID, sourceId)
            putString(MediaSessionConstants.EXTRA_SOURCE_NAME, sourceName)
            putLong(MediaSessionConstants.EXTRA_DURATION_MS, song.dt)
            putString("platformKey", PlatformId.NETEASE.key)
        }
        MediaItem.Builder()
            .setUri(song.encodeUri())
            .setMediaId(song.id.toString())
            .setMediaMetadata(
                MediaMetadata.Builder()
                    .setArtist(song.ar.joinToString("/") { artist -> artist.name })
                    .setTitle(song.name)
                    .setArtworkUri(song.al.picUrl.toCoverImageUrl(CoverImageSize.DETAIL)?.toUri())
                    .setExtras(extras)
                    .build()
            )
            .build()
    }


fun List<CloudSong>.toCloudSongMediaItemList(uid: Long) =
    this.map { cloudSong ->
        MediaItem.Builder()
            .setUri("${cloudSong.simpleSong.id}_$uid")
            .setMediaId(cloudSong.simpleSong.id.toString())
            .setMediaMetadata(
                MediaMetadata.Builder()
                    .setArtist(cloudSong.artist)
                    .setTitle(cloudSong.simpleSong.name)
                    .setArtworkUri(
                        cloudSong.simpleSong.al?.picUrl.toCoverImageUrl(CoverImageSize.DETAIL)?.toUri()
                    )
                    .setExtras(Bundle().apply {
                        putString(MediaSessionConstants.EXTRA_SOURCE_NAME, "cloud")
                        putLong(MediaSessionConstants.EXTRA_DURATION_MS, cloudSong.simpleSong.dt)
                        putString("platformKey", PlatformId.NETEASE.key)
                    })
                    .build()
            )
            .build()
    }

fun List<Radio>.toRadioMediaItemList() =
    this.map { radio ->
        MediaItem.Builder()
            .setUri(radio.mainSong.id.toString())
            .setMediaId(radio.mainSong.id.toString())
            .setMediaMetadata(
                MediaMetadata.Builder()
                    .setArtist(radio.mainSong.artists.joinToString { it.name })
                    .setTitle(radio.mainSong.name)
                    .setArtworkUri(radio.coverUrl.toCoverImageUrl(CoverImageSize.DETAIL)?.toUri())
                    .setExtras(Bundle().apply {
                        putLong(MediaSessionConstants.EXTRA_SOURCE_ID, radio.id)
                        putString(MediaSessionConstants.EXTRA_SOURCE_NAME, "radio")
                        putLong(MediaSessionConstants.EXTRA_DURATION_MS, radio.mainSong.duration)
                        putString("platformKey", PlatformId.NETEASE.key)
                    })
                    .build()
            )
            .build()
    }

suspend fun updateMediaItemUri(path: String, query: String?, songLevel: SongLevel): Uri? {
    val songId = if (query != null) "$path?$query" else path
    return PlayerApi.songPlayUrlV1(songId, songLevel = songLevel)
        .getOrNull()?.data?.firstOrNull()?.url?.toUri()
}
