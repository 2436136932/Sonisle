package com.rcmiku.music.update

import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.defaultRequest
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.statement.bodyAsText
import io.ktor.http.isSuccess
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** Reads public release metadata without using the music client's cookies or credentials. */
object UpdateApi {
    const val PROJECT_PAGE = "https://github.com/2436136932/Sonisle"
    private const val LATEST_RELEASE_URL = "https://api.github.com/repos/2436136932/Sonisle/releases/latest"

    private val json = Json { ignoreUnknownKeys = true }
    private val client by lazy {
        HttpClient(OkHttp) {
            followRedirects = false
            install(HttpTimeout) {
                requestTimeoutMillis = 12_000
                connectTimeoutMillis = 8_000
                socketTimeoutMillis = 12_000
            }
            defaultRequest {
                header("Accept", "application/vnd.github+json")
                header("X-GitHub-Api-Version", "2022-11-28")
                header("User-Agent", "Sonisle-Android")
            }
        }
    }

    @Serializable
    private data class ReleaseAsset(val name: String, val state: String)

    @Serializable
    private data class Release(
        @SerialName("tag_name") val tagName: String,
        val body: String? = null,
        val draft: Boolean,
        val prerelease: Boolean,
        val assets: List<ReleaseAsset>,
    )

    /** Returns null when already up to date; malformed or unavailable releases are failures. */
    suspend fun checkForUpdate(currentVersionName: String): Result<UpdateInfo?> = try {
        val response = client.get(LATEST_RELEASE_URL)
        check(response.status.isSuccess()) { "Release request failed: ${response.status.value}" }
        Result.success(parseAvailableUpdate(currentVersionName, response.bodyAsText()))
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Result.failure(e)
    }

    internal fun parseAvailableUpdate(currentVersionName: String, payload: String): UpdateInfo? {
        val release = json.decodeFromString<Release>(payload)
        check(!release.draft && !release.prerelease) { "Not a stable release" }
        val latest = requireNotNull(ReleaseVersion.parse(release.tagName))
        val current = requireNotNull(ReleaseVersion.parse(currentVersionName))
        if (latest <= current) return null

        check(release.assets.any { it.state == "uploaded" && it.name.endsWith(".apk", ignoreCase = true) }) {
            "Release has no published APK"
        }
        // Use a fixed origin and a validated tag, not a URL supplied by the response.
        return UpdateInfo(
            currentVersionName = currentVersionName,
            latestVersionName = latest.toString(),
            releaseNotes = release.body.orEmpty().trim().take(6_000),
            releasePageUrl = "$PROJECT_PAGE/releases/tag/${release.tagName}",
        )
    }
}

internal data class ReleaseVersion(val major: Int, val minor: Int, val patch: Int) : Comparable<ReleaseVersion> {
    override fun compareTo(other: ReleaseVersion): Int =
        compareValuesBy(this, other, ReleaseVersion::major, ReleaseVersion::minor, ReleaseVersion::patch)

    override fun toString(): String = "$major.$minor.$patch"

    companion object {
        private val pattern = Regex("""v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)""")

        fun parse(raw: String): ReleaseVersion? {
            val (major, minor, patch) = pattern.matchEntire(raw)?.destructured ?: return null
            return ReleaseVersion(
                major.toIntOrNull() ?: return null,
                minor.toIntOrNull() ?: return null,
                patch.toIntOrNull() ?: return null,
            )
        }
    }
}

data class UpdateInfo(
    val currentVersionName: String,
    val latestVersionName: String,
    val releaseNotes: String,
    val releasePageUrl: String,
)
