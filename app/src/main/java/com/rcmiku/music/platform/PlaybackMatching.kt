package com.rcmiku.music.platform

import com.rcmiku.ncmapi.platform.PlatformTrack

/**
 * 判断候选是否与目标歌曲是同一个版本，返回分数（-1 表示不匹配）。
 *
 * 与 desktop/web/lib/match.js 保持同一规则，并由 shared/match-vectors.json
 * 的双端测试共同锁定，避免两边长时间迭代后悄悄漂移。
 */
internal fun matchScore(target: PlatformTrack, candidate: PlatformTrack): Int {
    val targetName = normalizeForMatch(target.name)
    val candName = normalizeForMatch(candidate.name)
    if (targetName.isBlank() || candName.isBlank()) return -1

    val exact = candName == targetName
    if (!exact && !candName.contains(targetName)) return -1

    val durationOk = target.durationMs == 0L ||
        candidate.durationMs == 0L ||
        kotlin.math.abs(candidate.durationMs - target.durationMs) < 5_000
    if (!durationOk) return -1

    var score = if (exact) 100 else 50
    val artist = normalizeForMatch(target.artists)
    if (artist.isNotBlank() && candName.contains(artist)) score += 30
    // 合集/教程类标题通常很长，压低其优先级。
    score -= (candName.length / 20).coerceAtMost(15)
    return score
}

/** 去掉标点、括号内容与空白，只保留文字和数字，便于跨平台比较。 */
internal fun normalizeForMatch(raw: String): String = raw
    .replace(Regex("[《》【】\\[\\]（）()「」『』<>\"'—\\-|｜·,，.。!！?？:：;；/\\\\]"), "")
    .replace(Regex("\\s+"), "")
    .lowercase()
