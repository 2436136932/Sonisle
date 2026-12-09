package com.rcmiku.ncmapi.platform

/**
 * 各平台的会话存储抽象。
 *
 * Android 端用 SharedPreferences / DataStore 实现，测试里可以换成内存实现。
 * 每个平台的 Cookie / token 分开存，退出一个平台不影响其他平台。
 */
interface PlatformSessionStore {
    fun get(platform: PlatformId): Map<String, String>
    fun put(platform: PlatformId, values: Map<String, String>)
    fun clear(platform: PlatformId)
}

/** 内存实现，供测试与预览使用。 */
class InMemoryPlatformSessionStore : PlatformSessionStore {
    private val sessions = mutableMapOf<PlatformId, Map<String, String>>()

    override fun get(platform: PlatformId): Map<String, String> = sessions[platform].orEmpty()

    override fun put(platform: PlatformId, values: Map<String, String>) {
        sessions[platform] = values
    }

    override fun clear(platform: PlatformId) {
        sessions.remove(platform)
    }
}

/**
 * 多平台注册表。界面只从这里按 [PlatformId] 取实现，
 * 新增平台不需要改调用方。
 */
class PlatformRegistry(
    private val platforms: Map<PlatformId, MusicPlatform>,
) {
    fun platform(id: PlatformId): MusicPlatform? = platforms[id]

    fun all(): List<MusicPlatform> = PlatformId.entries.mapNotNull { platforms[it] }

    /** 已登录的平台，用于"我喜欢的音乐"聚合。 */
    fun loggedIn(): List<MusicPlatform> = all().filter { it.isLoggedIn() }
}
