package com.rcmiku.music.constants

import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey

val ncmCookieKey = stringPreferencesKey("ncmCookie")
val use40DpIconKey = booleanPreferencesKey("use40DpIcon")
val currentPlayMediaIdKey = longPreferencesKey("currentPlayMediaId")
val autoSkipNextOnErrorKey = booleanPreferencesKey("autoSkipNextOnError")
val audioQualityKey = stringPreferencesKey("audioQuality")
val dynamicThemeColorKey = booleanPreferencesKey("dynamicThemeColor")
val themeSeedColorKey = stringPreferencesKey("themeSeedColor")
val userIdKye = longPreferencesKey("userId")
val unblockBaseUrlKey = stringPreferencesKey("unblockBaseUrl")
val audioCacheMaxSizeKey = longPreferencesKey("audioCacheMaxSize")

/** Whether the app checks GitHub Releases for a newer build when it starts. */
val autoCheckUpdateKey = booleanPreferencesKey("autoCheckUpdate")

/** The newest release tag the user has already been told about, so it is not shown twice. */
val lastNotifiedVersionKey = stringPreferencesKey("lastNotifiedVersion")

/** 网易云「我的」页缓存；退出登录时必须清掉，避免下一个账号看到旧账号数据。 */
val cachedUserInfoKey = stringPreferencesKey("cachedUserInfo")
val cachedFavoriteSongKey = stringPreferencesKey("cachedFavoriteSong")
val cachedUserPlaylistsKey = stringPreferencesKey("cachedUserPlaylists")
