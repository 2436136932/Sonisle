package com.rcmiku.music.playback

/**
 * 播放器队列上限。
 *
 * MediaController / MediaSession 同步队列和保存播放现场时，会逐首打包
 * MediaItem（每条还带着完整歌曲 JSON）并重建整条时间线。红心歌单动辄
 * 上千首，一次把整张歌单塞进播放器会长时间占用主线程（旧版 Media3 或
 * 部分 ROM 还会碰到 Binder 体积限制），表现为卡死、ANR 后退出或闪退。
 *
 * 「我喜欢的音乐」这类歌单动辄几百上千首，必须只把包含当前点击曲目的一小段
 * 放进播放器队列，超出部分由用户再点歌时重新围绕点击位置取窗口。
 */
const val SAFE_PLAYER_QUEUE_SIZE = 100

data class QueueWindow(
    val start: Int,
    val endExclusive: Int,
    /** 目标曲目在窗口内的下标。 */
    val anchorOffset: Int,
)

fun queueWindow(
    total: Int,
    anchorIndex: Int,
    maxSize: Int = SAFE_PLAYER_QUEUE_SIZE,
): QueueWindow {
    if (total <= 0) return QueueWindow(0, 0, 0)
    val safeMax = maxSize.coerceAtLeast(1)
    val anchor = anchorIndex.coerceIn(0, total - 1)
    if (total <= safeMax) return QueueWindow(0, total, anchor)
    // 让点击的曲目尽量居中，但窗口不能越界。
    val start = (anchor - safeMax / 2).coerceIn(0, total - safeMax)
    val end = start + safeMax
    return QueueWindow(start, end, anchor - start)
}
