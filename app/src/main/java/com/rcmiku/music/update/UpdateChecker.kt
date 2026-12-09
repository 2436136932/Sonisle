package com.rcmiku.music.update

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.datastore.preferences.core.edit
import com.rcmiku.music.R
import com.rcmiku.music.constants.autoCheckUpdateKey
import com.rcmiku.music.constants.lastNotifiedVersionKey
import com.rcmiku.music.utils.dataStore
import kotlinx.coroutines.flow.first
import java.io.IOException

internal suspend fun Context.shouldCheckForUpdate(): Boolean = try {
    dataStore.data.first()[autoCheckUpdateKey] ?: true
} catch (_: IOException) {
    false
}

internal suspend fun Context.hasSeenUpdate(version: String): Boolean = try {
    dataStore.data.first()[lastNotifiedVersionKey] == version
} catch (_: IOException) {
    false
}

internal suspend fun Context.markUpdateSeen(version: String) {
    try {
        dataStore.edit { it[lastNotifiedVersionKey] = version }
    } catch (_: IOException) {
        // A failed preference write should not block reading the release page.
    }
}

internal fun Context.openUpdatePage(info: UpdateInfo) {
    try {
        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(info.releasePageUrl)))
    } catch (_: ActivityNotFoundException) {
        Toast.makeText(this, R.string.update_no_browser, Toast.LENGTH_SHORT).show()
    }
}
