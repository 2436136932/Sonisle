package com.rcmiku.music.data

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import com.rcmiku.music.utils.dataStore
import com.rcmiku.ncmapi.platform.PlatformId
import com.rcmiku.ncmapi.platform.PlatformSessionStore
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import com.rcmiku.ncmapi.utils.json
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

    private fun key(platform: PlatformId) = stringPreferencesKey("platform_session_${platform.key}")

    private val mapSerializer = MapSerializer(String.serializer(), String.serializer())

    override fun get(platform: PlatformId): Map<String, String> = runBlocking {
        val prefs = context.dataStore.data.first()
        prefs[key(platform)]?.let { encoded ->
            runCatching { json.decodeFromString(mapSerializer, encoded) }.getOrNull()
        }.orEmpty()
    }

    override fun put(platform: PlatformId, values: Map<String, String>) {
        runBlocking {
            context.dataStore.edit { prefs ->
                prefs[key(platform)] = json.encodeToString(mapSerializer, values)
            }
        }
    }

    override fun clear(platform: PlatformId) {
        runBlocking {
            context.dataStore.edit { prefs ->
                prefs.remove(key(platform))
            }
        }
    }
}
