package com.rcmiku.music.utils

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.longPreferencesKey
import kotlinx.coroutines.flow.first

/**
 * 歌词时间轴偏移，按曲目单独保存。
 *
 * 为什么按曲目而不是全局：偏移产生的原因是**这首歌的音频和歌词不同源**
 * （例如 B 站视频有前奏、或借来的网易云歌词对不上视频剪辑），
 * 每首歌需要的补偿量都不一样，全局设置没有意义。
 */
object LyricOffsetStore {

    /** 单次微调步长。 */
    const val STEP_MS = 250L

    /** 允许的调整范围，防止误操作调到离谱的值。 */
    const val LIMIT_MS = 10_000L

    private fun key(mediaId: String) = longPreferencesKey("lyric_offset_$mediaId")

    suspend fun read(context: Context, mediaId: String): Long {
        if (mediaId.isBlank()) return 0L
        return runCatching {
            context.dataStore.data.first()[key(mediaId)] ?: 0L
        }.getOrDefault(0L)
    }

    suspend fun write(context: Context, mediaId: String, value: Long) {
        if (mediaId.isBlank()) return
        val clamped = value.coerceIn(-LIMIT_MS, LIMIT_MS)
        runCatching {
            context.dataStore.edit { it[key(mediaId)] = clamped }
        }
    }

    /** 把毫秒格式化成便于阅读的秒数，例如 +0.5s / -1.2s。 */
    fun format(offsetMs: Long): String {
        if (offsetMs == 0L) return "0.0s"
        val sign = if (offsetMs > 0) "+" else "-"
        val abs = kotlin.math.abs(offsetMs)
        return "%s%.1fs".format(sign, abs / 1000.0)
    }
}
