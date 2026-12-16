package com.rcmiku.music.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.rcmiku.music.R
import com.rcmiku.music.update.ApkDownloadState
import com.rcmiku.music.update.UpdateInfo

/** Shown when the update check finds a newer release than the one installed. */
@Composable
fun UpdateAvailableDialog(
    info: UpdateInfo,
    onDismiss: () -> Unit,
    onDownload: () -> Unit,
    /** 应用内下载状态；Idle 表示还没开始下载。 */
    downloadState: ApkDownloadState = ApkDownloadState.Idle,
    onInstall: (() -> Unit)? = null,
) {
    val downloading = downloadState is ApkDownloadState.Downloading
    AlertDialog(
        onDismissRequest = { if (!downloading) onDismiss() },
        title = { Text(stringResource(R.string.update_available)) },
        text = {
            Column(
                modifier = Modifier
                    .heightIn(max = 380.dp)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = stringResource(R.string.update_new_version_found, info.latestVersionName),
                    style = MaterialTheme.typography.titleSmall,
                )
                Row {
                    Text(
                        text = stringResource(R.string.update_current_version) + ": " +
                            info.currentVersionName,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Spacer(Modifier.width(16.dp))
                    Text(
                        text = stringResource(R.string.update_latest_version) + ": " +
                            info.latestVersionName,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }

                // 应用内下载进度：有百分比就显示确定进度，没有就显示不确定进度。
                when (downloadState) {
                    is ApkDownloadState.Downloading -> {
                        val percent = downloadState.percent
                        if (percent != null) {
                            LinearProgressIndicator(
                                progress = { percent / 100f },
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Text(
                                text = stringResource(R.string.update_downloading, percent),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.primary,
                            )
                        } else {
                            LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                            Text(
                                text = stringResource(R.string.update_downloading_unknown),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.primary,
                            )
                        }
                    }

                    is ApkDownloadState.Ready -> Text(
                        text = stringResource(R.string.update_download_ready),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.primary,
                    )

                    ApkDownloadState.Verifying -> {
                        LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                        Text(
                            text = stringResource(R.string.update_verifying),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.primary,
                        )
                    }

                    is ApkDownloadState.Failed -> Text(
                        text = downloadState.message,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                    )

                    ApkDownloadState.Idle -> Unit
                }

                if (info.releaseNotes.isNotBlank()) {
                    Text(
                        text = stringResource(R.string.update_release_notes),
                        style = MaterialTheme.typography.labelLarge,
                    )
                    Text(
                        text = info.releaseNotes,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
            }
        },
        confirmButton = {
            when {
                downloadState is ApkDownloadState.Ready && onInstall != null -> {
                    TextButton(onClick = onInstall) {
                        Text(stringResource(R.string.update_install))
                    }
                }

                downloading || downloadState is ApkDownloadState.Verifying -> TextButton(onClick = {}, enabled = false) {
                    Text(stringResource(R.string.update_downloading_short))
                }

                else -> TextButton(onClick = onDownload) {
                    Text(stringResource(R.string.update_download))
                }
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, enabled = !downloading) {
                Text(stringResource(R.string.update_later))
            }
        },
    )
}

/** Shown when a check started from Settings finds nothing newer, or fails. */
@Composable
fun UpdateResultDialog(
    title: String,
    message: String,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title, maxLines = 2, overflow = TextOverflow.Ellipsis) },
        text = { Text(message) },
        confirmButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.confirm))
            }
        },
    )
}
