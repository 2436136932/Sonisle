package com.rcmiku.music.playback

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** 启动恢复队列后，给界面展示的“继续上次播放”提示。 */
data class RestorePrompt(
    val index: Int,
    val positionMs: Long,
    val stale: Boolean,
    val title: String,
)

object PlaybackRestore {
    private val _prompt = MutableStateFlow<RestorePrompt?>(null)
    val prompt: StateFlow<RestorePrompt?> = _prompt.asStateFlow()

    fun publish(prompt: RestorePrompt) {
        _prompt.value = prompt
    }

    fun clear() {
        _prompt.value = null
    }
}
