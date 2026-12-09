package com.rcmiku.music.update

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdateApiTest {
    @Test
    fun comparesEachVersionComponentNumerically() {
        assertTrue(ReleaseVersion.parse("v3.0.10")!! > ReleaseVersion.parse("3.0.9")!!)
        assertTrue(ReleaseVersion.parse("3.10.0")!! > ReleaseVersion.parse("3.9.99")!!)
        assertEquals(ReleaseVersion.parse("3.0.1"), ReleaseVersion.parse("v3.0.1"))
    }

    @Test
    fun rejectsInvalidTags() {
        listOf("release-3.0.1", "v3.0.1-beta", "v3.0.01", "v2147483648.0.0", "v3.0.1/other")
            .forEach { assertNull(it, ReleaseVersion.parse(it)) }
    }

    @Test
    fun detectsPublishedUpdateAndUsesProjectReleasePage() {
        val info = UpdateApi.parseAvailableUpdate("3.0.1", release("v3.0.10"))!!
        assertEquals("3.0.10", info.latestVersionName)
        assertEquals("更新说明", info.releaseNotes)
        assertEquals("https://github.com/2436136932/Sonisle/releases/tag/v3.0.10", info.releasePageUrl)
    }

    @Test
    fun ignoresSameOrOlderVersion() {
        assertNull(UpdateApi.parseAvailableUpdate("3.0.1", release("v3.0.1")))
        assertNull(UpdateApi.parseAvailableUpdate("3.0.1", release("v3.0.0")))
    }

    @Test(expected = IllegalStateException::class)
    fun rejectsNewReleaseWithoutAnUploadedApk() {
        UpdateApi.parseAvailableUpdate("3.0.1", release("v3.1.0", state = "new"))
    }

    @Test(expected = IllegalStateException::class)
    fun rejectsPrereleases() {
        UpdateApi.parseAvailableUpdate("3.0.1", release("v3.1.0", prerelease = true))
    }

    private fun release(tag: String, state: String = "uploaded", prerelease: Boolean = false) = """
        {
            "tag_name": "$tag",
            "body": "更新说明",
            "html_url": "https://example.invalid/elsewhere",
            "draft": false,
            "prerelease": $prerelease,
            "assets": [{ "name": "Sonisle.apk", "state": "$state" }]
        }
    """.trimIndent()
}
