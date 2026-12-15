package com.rcmiku.music.data

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import com.rcmiku.music.utils.dataStore
import com.rcmiku.ncmapi.platform.PlatformId
import com.rcmiku.ncmapi.platform.PlatformSessionStore
import com.rcmiku.ncmapi.utils.json
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.concurrent.ConcurrentHashMap
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer

/**
 * 把各平台的会话保存到 DataStore。
 *
 * 每个平台单独一个 key，退出某个平台只清它自己的会话，
 * 不影响其他平台的登录状态。
 */
class DataStorePlatformSessionStore(
    private val context: Context,
) : PlatformSessionStore {

    // 每次请求都 runBlocking 读 DataStore 会卡住调用方；这里只首次读一次，
    // 之后同步读取内存快照，写操作在单线程队列里按顺序落盘。
    private val cache = ConcurrentHashMap<PlatformId, Map<String, String>>()
    @Volatile
    private var loaded = false
    private val loadLock = Any()
    private val persistScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val writeLock = Mutex()

    private fun key(platform: PlatformId) = stringPreferencesKey("platform_session_${platform.key}")

    private val mapSerializer = MapSerializer(String.serializer(), String.serializer())

    private fun decode(encoded: String?): Map<String, String> =
        encoded?.let { runCatching { json.decodeFromString(mapSerializer, it) }.getOrNull() }.orEmpty()

    private fun ensureLoaded() {
        if (loaded) return
        synchronized(loadLock) {
            if (loaded) return
            val prefs = runBlocking(Dispatchers.IO) { context.dataStore.data.first() }
            PlatformId.entries.forEach { platform ->
                cache[platform] = decode(prefs[key(platform)])
            }
            loaded = true
        }
    }

    override fun get(platform: PlatformId): Map<String, String> {
        ensureLoaded()
        return cache[platform].orEmpty()
    }

    override fun put(platform: PlatformId, values: Map<String, String>) {
        ensureLoaded()
        cache[platform] = values
        persistScope.launch {
            writeLock.withLock {
            context.dataStore.edit { prefs ->
                prefs[key(platform)] = json.encodeToString(mapSerializer, values)
            }
            }
        }
    }

    override fun clear(platform: PlatformId) {
        ensureLoaded()
        cache.remove(platform)
        persistScope.launch {
            writeLock.withLock {
            context.dataStore.edit { prefs ->
                prefs.remove(key(platform))
            }
            }
        }
    }
}
