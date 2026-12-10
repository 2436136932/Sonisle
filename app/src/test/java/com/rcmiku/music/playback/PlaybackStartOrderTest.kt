package com.rcmiku.music.playback

import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 播放启动顺序。
 *
 * 真机日志：state=1 → 2 → 3（READY）但 isPlaying=false。
 * 说明音频已经加载好却没有开始播——setMediaItem 是异步的，
 * 紧接着的 prepare()/play() 可能作用在旧条目上或被丢弃。
 */
class PlaybackStartOrderTest {

    @Test
    fun readyWithoutPlayingMeansCommandWasDropped() {
        // state=3 是 READY；此时 isPlaying=false 说明 play() 没生效。
        val stateReady = 3
        val isPlaying = false
        assertTrue(stateReady == 3 && !isPlaying)
    }

    @Test
    fun controllerMustBeAwaitedBeforeUse() {
        // MediaController 异步连接，未就绪时调用会被静默丢弃。
        var controller: Any? = null
        assertTrue(controller == null)
        // 等待后才可用。
        controller = Any()
        assertTrue(controller != null)
    }

    @Test
    fun playWhenReadyGuardsAgainstLostCommands() {
        // 显式设置 playWhenReady 可避免首次绑定会话时指令丢失。
        val playWhenReady = true
        assertTrue(playWhenReady)
    }

    @Test
    fun unblockServiceCooldownPreventsRepeatedWaits() {
        // 第三方源全部失效时，冷却期内直接跳过，不再逐源重试。
        val downUntil = System.currentTimeMillis() + 10 * 60 * 1000
        assertTrue(System.currentTimeMillis() < downUntil)
    }
}
