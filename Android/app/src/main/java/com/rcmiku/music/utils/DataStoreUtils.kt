package com.rcmiku.music.utils

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.platform.LocalContext
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.preferencesDataStore
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.launchIn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlin.properties.ReadOnlyProperty
import java.util.concurrent.atomic.AtomicBoolean

val Context.dataStore: DataStore<Preferences> by preferencesDataStore(name = "settings")

/**
 * 设置的内存快照。
 *
 * 播放服务、缓存等非 Compose 代码需要通过同步的 [get] 读设置；如果每次都
 * runBlocking(DataStore)，播放链路和主线程都会被磁盘 IO 卡住。应用启动后由
 * [warmUpPreferences] 在 IO 线程持续维护快照，之后读取都是内存操作。
 * Compose 页面走 [rememberPreference] 的 Flow，不在组合期间读磁盘。
 */
@Volatile
private var cachedPreferences: Preferences? = null
private val preferenceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
private val warmUpStarted = AtomicBoolean(false)

fun warmUpPreferences(context: Context) {
    if (!warmUpStarted.compareAndSet(false, true)) return
    context.dataStore.data
        .onEach { cachedPreferences = it }
        .catch { /* 读失败时保留上一次快照 */ }
        .launchIn(preferenceScope)
}

/** 只读内存里的最新快照，不触发磁盘读取；快照未就绪时返回默认值。 */
fun <T> cachedPreference(key: Preferences.Key<T>, defaultValue: T): T =
    cachedPreferences?.let { it[key] } ?: defaultValue

operator fun <T> DataStore<Preferences>.get(key: Preferences.Key<T>): T? {
    val cached = cachedPreferences
    if (cached != null) return cached[key]
    return runBlocking(Dispatchers.IO) { data.first()[key] }
}

fun <T> DataStore<Preferences>.get(key: Preferences.Key<T>, defaultValue: T): T =
    get(key) ?: defaultValue

fun <T> preference(
    context: Context,
    key: Preferences.Key<T>,
    defaultValue: T,
) = ReadOnlyProperty<Any?, T> { _, _ -> context.dataStore[key] ?: defaultValue }

inline fun <reified T : Enum<T>> enumPreference(
    context: Context,
    key: Preferences.Key<String>,
    defaultValue: T,
) = ReadOnlyProperty<Any?, T> { _, _ -> context.dataStore[key].toEnum(defaultValue) }

@Composable
fun <T> rememberPreference(
    key: Preferences.Key<T>,
    defaultValue: T,
): MutableState<T> {
    val context = LocalContext.current
    val coroutineScope = rememberCoroutineScope()

    val state = remember {
        context.dataStore.data
            .map { it[key] ?: defaultValue }
            .distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = cachedPreference(key, defaultValue))

    return remember {
        object : MutableState<T> {
            override var value: T
                get() = state.value
                set(value) {
                    coroutineScope.launch {
                        context.dataStore.edit {
                            it[key] = value
                        }
                    }
                }

            override fun component1() = value
            override fun component2(): (T) -> Unit = { value = it }
        }
    }
}

@Composable
inline fun <reified T : Enum<T>> rememberEnumPreference(
    key: Preferences.Key<String>,
    defaultValue: T,
): MutableState<T> {
    val context = LocalContext.current
    val coroutineScope = rememberCoroutineScope()

    val state = remember {
        context.dataStore.data
            .map { it[key].toEnum(defaultValue = defaultValue) }
            .distinctUntilChanged()
    }.collectAsStateWithLifecycle(
        initialValue = cachedPreference(key, defaultValue.name).toEnum(defaultValue = defaultValue),
    )

    return remember {
        object : MutableState<T> {
            override var value: T
                get() = state.value
                set(value) {
                    coroutineScope.launch {
                        context.dataStore.edit {
                            it[key] = value.name
                        }
                    }
                }

            override fun component1() = value
            override fun component2(): (T) -> Unit = { value = it }
        }
    }
}


inline fun <reified T : Enum<T>> String?.toEnum(defaultValue: T): T =
    if (this == null) defaultValue
    else try {
        enumValueOf(this)
    } catch (e: IllegalArgumentException) {
        defaultValue
    }
