package com.rcmiku.music.platform

import com.rcmiku.ncmapi.platform.PlatformId
import com.rcmiku.ncmapi.platform.PlatformTrack
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

/**
 * 与桌面端共用的换源打分向量。
 * 同一份 shared/match-vectors.json 也由 desktop/web/test/match-vectors.test.mjs 读取。
 */
class MatchVectorsTest {

    private fun findFixture(): File {
        val candidates = listOf(
            File("../shared/match-vectors.json"),
            File("shared/match-vectors.json"),
            File("../../shared/match-vectors.json"),
        )
        return candidates.firstOrNull { it.exists() }
            ?: error("找不到 shared/match-vectors.json")
    }

    @Test
    fun sharedStrictVectors() {
        val vectors = Json.parseToJsonElement(findFixture().readText()).jsonArray
        vectors.forEachIndexed { index, element ->
            val obj = element.jsonObject
            val name = obj["name"]!!.jsonPrimitive.content
            val target = PlatformTrack(
                platform = PlatformId.NETEASE,
                platformId = "target-$index",
                name = obj["targetName"]!!.jsonPrimitive.content,
                artists = obj["targetArtist"]!!.jsonPrimitive.content,
                durationMs = obj["targetDuration"]!!.jsonPrimitive.long,
            )
            val candidate = PlatformTrack(
                platform = PlatformId.BILIBILI,
                platformId = "candidate-$index",
                name = obj["candName"]!!.jsonPrimitive.content,
                artists = "",
                durationMs = obj["candDuration"]!!.jsonPrimitive.long,
            )
            assertEquals(
                "shared vector $name",
                obj["strict"]!!.jsonPrimitive.int,
                matchScore(target, candidate),
            )
        }
    }
}
