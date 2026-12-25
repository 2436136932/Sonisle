package com.rcmiku.music.extensions

import android.content.Context
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import com.rcmiku.music.constants.currentPlayMediaIdKey
import com.rcmiku.music.playback.QueueWindow
import com.rcmiku.music.playback.queueWindow
import com.rcmiku.music.utils.SongListUtil
import com.rcmiku.music.utils.dataStore
import com.rcmiku.music.utils.get
import com.rcmiku.ncmapi.model.CloudSong
import com.rcmiku.ncmapi.model.Radio
import com.rcmiku.ncmapi.model.Song
import kotlinx.coroutines.flow.MutableStateFlow

internal val Player.currentMediaItems: List<MediaItem>
    get() {
        return List(mediaItemCount, ::getMediaItemAt)
    }

internal val cacheSongs: MutableStateFlow<List<Song>?> = MutableStateFlow(null)
private var cacheSourceId: Long = 0L
private var cacheSourceName: String = "list"

fun Player.init(context: Context) {
    val currentPlayMediaId = context.dataStore[currentPlayMediaIdKey]
    SongListUtil.loadSongList()?.toMediaItemList()?.let { playlist ->
        if (currentMediaItems.isEmpty()) {
            setMediaItems(playlist)
            val index =
                currentMediaItems.indexOfFirst { it.mediaId == currentPlayMediaId.toString() }
            if (index != -1)
                seekToDefaultPosition(index)
            prepare()
        }
    }
}

/**
 * 把歌曲列表放进播放器队列。
 *
 * [anchorSongId] 是用户点击的那首：列表超过安全上限时围绕它截取一段，
 * 避免把整张千首歌单一次性塞进播放器导致主线程卡顿或闪退。
 */
fun Player.setPlaylist(
    songs: List<Song>,
    sourceId: Long = 0L,
    sourceName: String = "list",
    anchorSongId: Long? = null,
) {
    val anchorIndex = anchorSongId
        ?.let { id -> songs.indexOfFirst { it.id == id }.takeIf { it >= 0 } }
        ?: 0
    val window: QueueWindow = queueWindow(songs.size, anchorIndex)
    val queued = if (window.endExclusive - window.start == songs.size) {
        songs
    } else {
        songs.subList(window.start, window.endExclusive).toList()
    }
    if (cacheSongs.value != queued || cacheSourceId != sourceId || cacheSourceName != sourceName) {
        cacheSongs.value = queued
        cacheSourceId = sourceId
        cacheSourceName = sourceName
        setMediaItems(queued.toMediaItemList(sourceId = sourceId, sourceName = sourceName))
        SongListUtil.saveSongList(queued)
    }
}

fun Player.setCloudSongPlaylist(uid: Long, cloudSongs: List<CloudSong>) {
    cacheSongs.value = null
    cacheSourceId = 0L
    cacheSourceName = "cloud"
    setMediaItems(cloudSongs.toCloudSongMediaItemList(uid = uid))
}

fun Player.setRadioPlaylist(radio: List<Radio>) {
    cacheSongs.value = null
    cacheSourceId = 0L
    cacheSourceName = "radio"
    setMediaItems(radio.toRadioMediaItemList())
}

fun Player.addSong(song: Song) {
    if (nextMediaItemIndex != C.INDEX_UNSET) {
        val songIndex = currentMediaItems.indexOfFirst { it.mediaId == song.id.toString() }
        if (songIndex != -1) {
            playMediaAt(songIndex)
        } else {
            addMediaItem(nextMediaItemIndex, song.toMediaItem())
            playMediaAt(nextMediaItemIndex)
            SongListUtil.saveSong(song, nextMediaItemIndex)
        }
    } else {
        setMediaItem(song.toMediaItem())
        playMediaAt()
        SongListUtil.saveSong(song)
    }
}

fun Player.addToPlaylist(song: Song) {
    if (currentMediaItems.isNotEmpty()) {
        val songIndex = currentMediaItems.indexOfFirst { it.mediaId == song.id.toString() }
        if (songIndex == -1) {
            addMediaItem(song.toMediaItem())
            SongListUtil.saveSong(song)
        }
    } else {
        setMediaItem(song.toMediaItem())
        SongListUtil.saveSong(song)
    }
}

fun Player.insertToPlaylist(song: Song) {
    if (nextMediaItemIndex != C.INDEX_UNSET) {
        val songIndex = currentMediaItems.indexOfFirst { it.mediaId == song.id.toString() }
        if (songIndex != -1) {
            moveMediaItem(songIndex, nextMediaItemIndex)
        } else {
            addMediaItem(nextMediaItemIndex, song.toMediaItem())
            SongListUtil.saveSong(song, nextMediaItemIndex)
        }
    } else {
        setMediaItem(song.toMediaItem())
        SongListUtil.saveSong(song)
    }
}

fun Player.removeSong(mediaId: String) {
    if (currentMediaItems.isNotEmpty()) {
        val songIndex = currentMediaItems.indexOfFirst { it.mediaId == mediaId }
        if (songIndex != -1) {
            removeMediaItem(songIndex)
            // 平台曲目的 mediaId 带前缀（qq:xxx），toLong() 会抛异常。
            mediaId.toLongOrNull()?.let { SongListUtil.removeSong(it) }
        }
    }
}

fun Player.playMediaAt(index: Int? = null) {
    if (index != -1)
        index?.let { seekToDefaultPosition(it) }
    prepare()
    play()
}

fun Player.playMediaAtId(id: Long? = null) {
    val index = currentMediaItems.indexOfFirst { it.mediaId == id.toString() }
    if (index != -1)
        seekToDefaultPosition(index)
    prepare()
    play()
}
