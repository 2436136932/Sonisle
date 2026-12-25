package com.rcmiku.music.viewModel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.rcmiku.music.platform.PlatformManager
import com.rcmiku.ncmapi.api.player.PlayerApi
import com.rcmiku.ncmapi.model.LyricContent
import com.rcmiku.ncmapi.model.LyricResponse
import com.rcmiku.ncmapi.platform.PlatformId
import com.rcmiku.ncmapi.platform.PlatformTrack
import com.rcmiku.ncmapi.utils.DebugLog
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

@HiltViewModel
class LyricViewModel @Inject constructor() : ViewModel() {

    private val _lyric = MutableStateFlow<LyricResponse?>(null)
    val lyric: StateFlow<LyricResponse?> = _lyric.asStateFlow()

    /** 取不到歌词时给用户看的原因。 */
    private val _message = MutableStateFlow<String?>(null)
    val message: StateFlow<String?> = _message.asStateFlow()

    fun fetchLyric(musicId: Long) {
        viewModelScope.launch {
            _message.value = null
            _lyric.value = PlayerApi.songLyric(musicId).getOrNull()
        }
    }

    /**
     * 按曲目取歌词。
     *
     * 换源之后 mediaId 可能属于别的平台，不能再只按数字 ID 查网易云。
     * 各平台各走各的接口：网易云走自己的歌词接口，B 站走视频字幕。
     */
    fun fetchLyricForTrack(track: PlatformTrack) {
        viewModelScope.launch {
            _message.value = null
            if (track.platform == PlatformId.NETEASE) {
                val id = track.platformId.toLongOrNull()
                if (id != null) {
                    _lyric.value = PlayerApi.songLyric(id).getOrNull()
                    return@launch
                }
            }
            val result = PlatformManager.lyrics(track)
            val raw = result.getOrNull()?.raw
            if (!raw.isNullOrBlank()) {
                _lyric.value = LyricResponse(lrc = LyricContent(lyric = raw))
                return@launch
            }
            val reason = result.exceptionOrNull()?.message
            DebugLog.append(
                "lyric miss platform=${track.platform.key} id=${track.platformId} reason=$reason"
            )

            // B 站视频大多没有字幕，用原曲名去网易云借一份歌词。
            // 换源时把原曲名写进了 extra，这里取出来用。
            val originalName = track.extra["originalName"].orEmpty()
            if (originalName.isNotBlank()) {
                val borrowed = PlatformManager.borrowLyricFromNetease(
                    name = originalName,
                    artists = track.extra["originalArtists"].orEmpty(),
                )
                if (!borrowed.isNullOrBlank()) {
                    _lyric.value = LyricResponse(lrc = LyricContent(lyric = borrowed))
                    _message.value = null
                    return@launch
                }
            }

            _lyric.value = null
            _message.value = reason ?: "该曲目没有歌词"
        }
    }
}
