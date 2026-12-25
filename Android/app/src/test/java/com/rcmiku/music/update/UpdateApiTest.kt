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

    @Test
    fun buildsInAppDownloadUrlFromTagAndAssetName() {
        // 应用内直接下载：地址必须由固定项目路径 + 标签 + 资产名拼出，
        // 不能采用响应里给的任意 URL。
        val info = UpdateApi.parseAvailableUpdate("3.0.1", release("v3.1.0"))!!
        assertEquals(
            "https://github.com/2436136932/Sonisle/releases/download/v3.1.0/Sonisle.apk",
            info.apkUrl,
        )
        assertEquals(
            "https://github.com/2436136932/Sonisle/releases/download/v3.1.0/Sonisle.apk.sha256",
            info.apkSha256Url,
        )
        assertEquals(5_000_000L, info.apkSizeBytes)
        assertEquals("4.8 MB", info.formattedSize)
    }

    @Test
    fun ignoresNonApkAssetWhenPickingDownload() {
        val payload = """
            {
                "tag_name": "v3.1.0",
                "body": "",
                "draft": false,
                "prerelease": false,
                "assets": [
                    { "name": "notes.txt", "state": "uploaded", "size": 10 },
                    { "name": "Sonisle-3.1.0.apk", "state": "uploaded", "size": 3458038 },
                    { "name": "Sonisle-3.1.0.apk.sha256", "state": "uploaded", "size": 84 }
                ]
            }
        """.trimIndent()
        val info = UpdateApi.parseAvailableUpdate("3.0.1", payload)!!
        assertTrue(info.apkUrl.endsWith("Sonisle-3.1.0.apk"))
    }

    @Test
    fun parsesChecksumFileAndRejectsMalformedValues() {
        val hash = "0123456789abcdef".repeat(4)
        assertEquals(hash, UpdateInstaller.parseSha256("$hash  Sonisle-3.1.0.apk\n"))
        assertEquals(hash, UpdateInstaller.parseSha256(hash.uppercase()))
        assertNull(UpdateInstaller.parseSha256("not-a-sha"))
        assertNull(UpdateInstaller.parseSha256(""))
    }

    @Test(expected = IllegalStateException::class)
    fun rejectsReleaseWithoutChecksumAsset() {
        val payload = """
            {
                "tag_name": "v3.1.0",
                "body": "",
                "draft": false,
                "prerelease": false,
                "assets": [
                    { "name": "Sonisle-3.1.0.apk", "state": "uploaded", "size": 3458038 }
                ]
            }
        """.trimIndent()
        UpdateApi.parseAvailableUpdate("3.0.1", payload)
    }

    private fun release(tag: String, state: String = "uploaded", prerelease: Boolean = false) = """
        {
            "tag_name": "$tag",
            "body": "更新说明",
            "html_url": "https://example.invalid/elsewhere",
            "draft": false,
            "prerelease": $prerelease,
            "assets": [
                { "name": "Sonisle.apk", "state": "$state", "size": 5000000 },
                { "name": "Sonisle.apk.sha256", "state": "uploaded", "size": 84 }
            ]
        }
    """.trimIndent()
}
