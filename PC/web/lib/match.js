'use strict';
/**
 * 换源匹配打分，规则与 Android 的 PlaybackMatching.kt 一致。
 * shared/match-vectors.json 是两端的共同测试语料。
 */

function normalizeForMatch(raw) {
  return String(raw || '')
    .replace(/[《》【】\[\]（）()「」『』<>"'—\-|｜·,，.。!！?？:：;；\/\\]/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

/** 严格匹配：标题包含歌名，时长差 <5 秒。 */
function strictScore(target, candidate) {
  const targetName = normalizeForMatch(target && target.name);
  const candName = normalizeForMatch(candidate && candidate.name);
  if (!targetName || !candName) return -1;
  const exact = candName === targetName;
  if (!exact && !candName.includes(targetName)) return -1;
  const targetDuration = Number(target.duration) || 0;
  const candDuration = Number(candidate.duration) || 0;
  const durationOk =
    !targetDuration ||
    !candDuration ||
    Math.abs(candDuration - targetDuration) < 5000;
  if (!durationOk) return -1;
  let score = exact ? 100 : 50;
  const targetArtist = normalizeForMatch(target.artists);
  if (targetArtist && candName.includes(targetArtist)) score += 30;
  score -= Math.min(Math.floor(candName.length / 20), 15);
  return score;
}

/** 宽松兜底：包含关系双向、歌手命中也可匹配、时长允许 90 秒误差。 */
function looseScore(target, candidate) {
  const targetName = normalizeForMatch(target && target.name);
  const candName = normalizeForMatch(candidate && candidate.name);
  if (!targetName || !candName) return -1;
  const targetArtist = normalizeForMatch(target.artists);
  const exact = candName === targetName;
  const contains = candName.includes(targetName) || targetName.includes(candName);
  const artistHit = Boolean(targetArtist) && candName.includes(targetArtist);
  if (!exact && !contains && !artistHit) return -1;
  const targetDuration = Number(target.duration) || 0;
  const candDuration = Number(candidate.duration) || 0;
  const durationOk =
    !targetDuration ||
    !candDuration ||
    Math.abs(candDuration - targetDuration) < 90000;
  if (!durationOk) return -1;
  let score = exact ? 100 : contains ? 50 : 20;
  if (artistHit) score += 30;
  score -= Math.min(Math.floor(candName.length / 20), 15);
  return score;
}

module.exports = { normalizeForMatch, strictScore, looseScore };
