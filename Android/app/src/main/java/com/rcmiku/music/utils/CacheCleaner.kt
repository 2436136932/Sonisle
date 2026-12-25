package com.rcmiku.music.utils

import android.content.Context
import coil3.SingletonImageLoader
import com.rcmiku.music.playback.AudioCache
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 缓存统计与清理。
 *
 * 应用有两处会持续增长的数据：
 * 1. 音频缓存（播放时边下边存，上限可调）
 * 2. 图片缓存（封面、头像，内存 + 磁盘）
 *
 * 两者都只是缓存，清掉不会影响已下载的歌曲和任何设置。
 */
object CacheCleaner {

    /** 图片磁盘缓存占用。内存缓存不计入——它随进程结束自动释放。 */
    suspend fun imageCacheSize(context: Context): Long = withContext(Dispatchers.IO) {
        runCatching {
            SingletonImageLoader.get(context).diskCache?.size ?: 0L
        }.getOrDefault(0L)
    }

    suspend fun audioCacheSize(context: Context): Long = withContext(Dispatchers.IO) {
        runCatching { AudioCache.cacheSpace(context) }.getOrDefault(0L)
    }

    /** 音频 + 图片合计，用于在设置里显示一行摘要。 */
    suspend fun totalSize(context: Context): Long =
        audioCacheSize(context) + imageCacheSize(context)

    suspend fun clearImageCache(context: Context) = withContext(Dispatchers.IO) {
        runCatching {
            val loader = SingletonImageLoader.get(context)
            // 内存缓存先清，否则已解码的图仍会占着内存。
            loader.memoryCache?.clear()
            loader.diskCache?.clear()
        }
        Unit
    }

    suspend fun clearAudioCache(context: Context) = withContext(Dispatchers.IO) {
        runCatching {
            val cache = AudioCache.get(context)
            // 逐条删除并各自容错：正在播放的片段会被锁定，
            // removeResource 遇到锁定的段会抛异常，
            // 一次性 forEach 会因此中断，剩下的条目清不掉。
            cache.keys.toList().forEach { key ->
                runCatching { cache.removeResource(key) }
            }
        }
        Unit
    }

    /** 清理全部缓存。已下载的歌曲存在独立目录，不受影响。 */
    suspend fun clearAll(context: Context) {
        clearAudioCache(context)
        clearImageCache(context)
    }
}
