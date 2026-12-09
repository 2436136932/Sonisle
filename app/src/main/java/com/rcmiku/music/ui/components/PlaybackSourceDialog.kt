package com.rcmiku.music.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.rcmiku.music.R
import com.rcmiku.ncmapi.platform.PlaybackSource
import com.rcmiku.ncmapi.platform.UnavailableReason

/**
 * 播放前把"这首歌到底怎么播"讲清楚。
 *
 * 只显示实际拿到的结果：完整音频显示真实来源与音质；
 * 试听显示时长；不可用显示具体原因。不把用户选的档位当作实际音质。
 */
@Composable
fun PlaybackSourceDialog(
    trackName: String,
    source: PlaybackSource,
    onDismiss: () -> Unit,
    onRetry: (() -> Unit)? = null,
) {
    val (title, body, detail) = when (source) {
        is PlaybackSource.Full -> Triple(
            stringResource(R.string.play),
            trackName,
            buildString {
                append(stringResource(R.string.source_platform))
                append("：")
                append(source.servedBy.displayName)
                append("\n")
                append(stringResource(R.string.quality_actual))
                append("：")
                append(source.qualityLabel)
                if (source.bitrateKbps > 0) {
                    append("（")
                    append(source.bitrateKbps)
                    append(" kbps）")
                }
            },
        )

        is PlaybackSource.Trial -> Triple(
            stringResource(R.string.trial_only),
            trackName,
            buildString {
                append("该歌曲只能试听")
                if (source.trialSeconds > 0) {
                    append(" ${source.trialSeconds} 秒")
                }
                append("，来自 ")
                append(source.servedBy.displayName)
                append("。\n")
                append("如需完整播放，请到对应平台开通会员或查看版权。")
            },
        )

        is PlaybackSource.Unavailable -> Triple(
            when (source.reason) {
                UnavailableReason.VIP_REQUIRED -> stringResource(R.string.unavailable_vip)
                UnavailableReason.LOGIN_REQUIRED -> stringResource(R.string.unavailable_login)
                UnavailableReason.COPYRIGHT -> stringResource(R.string.unavailable_copyright)
                UnavailableReason.NOT_FOUND -> "未找到歌曲"
                UnavailableReason.UNSUPPORTED -> "该平台不支持播放"
            },
            trackName,
            source.message,
        )

        is PlaybackSource.Failed -> Triple(
            "播放失败",
            trackName,
            source.message,
        )
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            Column(
                modifier = Modifier.heightIn(max = 320.dp).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = body,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = detail,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        confirmButton = {
            Row {
                if (onRetry != null) {
                    TextButton(onClick = onRetry) { Text("重试") }
                    Spacer(Modifier.width(4.dp))
                }
                TextButton(onClick = onDismiss) {
                    Text(stringResource(R.string.confirm))
                }
            }
        },
    )
}

/** 列表里用的小徽标，标出这条结果来自哪个平台。 */
@Composable
fun SourceBadge(label: String, modifier: Modifier = Modifier) {
    Row(
        modifier = modifier.padding(vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.primary,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}
