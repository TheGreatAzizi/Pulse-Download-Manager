package com.pulse.downloadmanager.engine

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.FileProvider
import com.pulse.downloadmanager.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext
import okhttp3.Request
import org.json.JSONObject
import java.io.File

data class UpdateInfo(
    val current: String,
    val latest: String,
    val hasUpdate: Boolean,
    val releaseName: String,
    val notes: String,
    val publishedAt: String,
    val releaseUrl: String,
    val assetName: String? = null,
    val assetUrl: String? = null,
    val assetSize: Long = 0L
)

data class UpdateState(
    val checking: Boolean = false,
    val downloading: Boolean = false,
    val progress: Float = 0f,
    val info: UpdateInfo? = null,
    val error: String? = null,
    val downloadedPath: String? = null
)

/** Mirrors the desktop updater (src/main/updater.ts), for the Android APK asset. */
object Updater {
    private const val REPO = "TheGreatAzizi/Pulse-Download-Manager"
    private const val LATEST_API = "https://api.github.com/repos/$REPO/releases/latest"
    private const val RELEASES_PAGE = "https://github.com/$REPO/releases"

    private val _state = MutableStateFlow(UpdateState())
    val state: StateFlow<UpdateState> = _state

    fun currentVersion(): String = BuildConfig.VERSION_NAME

    private fun normalize(version: String): List<Int> =
        version.removePrefix("v").removePrefix("V")
            .split(Regex("[.+-]"))
            .map { it.toIntOrNull() ?: 0 }

    fun compareVersions(a: String, b: String): Int {
        val left = normalize(a)
        val right = normalize(b)
        val length = maxOf(left.size, right.size)
        for (i in 0 until length) {
            val diff = (left.getOrElse(i) { 0 } - right.getOrElse(i) { 0 })
            if (diff != 0) return if (diff > 0) 1 else -1
        }
        return 0
    }

    suspend fun check(force: Boolean = false): UpdateInfo? = withContext(Dispatchers.IO) {
        if (_state.value.checking) return@withContext _state.value.info
        _state.value = _state.value.copy(checking = true, error = null)
        try {
            val request = Request.Builder()
                .url(LATEST_API)
                .header("Accept", "application/vnd.github+json")
                .header("User-Agent", "Pulse/${currentVersion()}")
                .build()
            val text = HttpUtil.client.newCall(request).execute().use { resp ->
                if (resp.code == 403 || resp.code == 429) throw IllegalStateException("GitHub rate limit reached. Please try again later.")
                if (resp.code == 404) throw IllegalStateException("No releases were found for this project.")
                if (!resp.isSuccessful) throw IllegalStateException("Update check failed (HTTP ${resp.code}).")
                resp.body?.string() ?: throw IllegalStateException("Empty response.")
            }
            val data = JSONObject(text)
            val latest = data.optString("tag_name").trim().removePrefix("v").removePrefix("V")
            val assets = data.optJSONArray("assets")
            var assetName: String? = null
            var assetUrl: String? = null
            var assetSize = 0L
            if (assets != null) {
                for (i in 0 until assets.length()) {
                    val a = assets.optJSONObject(i) ?: continue
                    val name = a.optString("name")
                    if (name.endsWith("-android.apk")) {
                        assetName = name
                        assetUrl = a.optString("browser_download_url")
                        assetSize = a.optLong("size", 0L)
                        break
                    }
                }
                if (assetName == null) {
                    for (i in 0 until assets.length()) {
                        val a = assets.optJSONObject(i) ?: continue
                        val name = a.optString("name")
                        if (name.endsWith(".apk")) {
                            assetName = name
                            assetUrl = a.optString("browser_download_url")
                            assetSize = a.optLong("size", 0L)
                            break
                        }
                    }
                }
            }
            val hasUpdate = latest.isNotBlank() && compareVersions(latest, currentVersion()) > 0
            val info = UpdateInfo(
                current = currentVersion(),
                latest = latest.ifBlank { currentVersion() },
                hasUpdate = hasUpdate,
                releaseName = data.optString("name").ifBlank { "Pulse $latest" },
                notes = data.optString("body").trim(),
                publishedAt = data.optString("published_at"),
                releaseUrl = data.optString("html_url").ifBlank { RELEASES_PAGE },
                assetName = if (hasUpdate) assetName else null,
                assetUrl = if (hasUpdate) assetUrl else null,
                assetSize = assetSize
            )
            _state.value = _state.value.copy(checking = false, info = info, error = null)
            info
        } catch (e: Exception) {
            _state.value = _state.value.copy(
                checking = false,
                error = (e.message ?: e.javaClass.simpleName).take(300)
            )
            if (force) _state.value.info else _state.value.info
        }
    }

    /** Downloads the APK asset into the cache folder; returns the file path. */
    suspend fun download(context: Context): String? = withContext(Dispatchers.IO) {
        val info = _state.value.info ?: check(force = true) ?: return@withContext null
        val url = info.assetUrl ?: return@withContext null
        val name = info.assetName ?: return@withContext null
        _state.value = _state.value.copy(downloading = true, progress = 0f, error = null)
        try {
            val dir = File(context.cacheDir, "updates").apply { mkdirs() }
            val target = File(dir, name)
            if (target.exists()) target.delete()
            val request = Request.Builder()
                .url(url)
                .header("User-Agent", "Pulse/${info.current}")
                .header("Accept", "application/octet-stream")
                .build()
            HttpUtil.client.newCall(request).execute().use { resp ->
                if (!resp.isSuccessful) throw IllegalStateException("Download failed (HTTP ${resp.code}).")
                val body = resp.body ?: throw IllegalStateException("Empty response.")
                val total = body.contentLength().takeIf { it > 0 } ?: info.assetSize.takeIf { it > 0 } ?: 1L
                body.byteStream().use { input ->
                    target.outputStream().use { out ->
                        val buf = ByteArray(128 * 1024)
                        var received = 0L
                        var lastEmit = 0L
                        while (true) {
                            val n = input.read(buf)
                            if (n == -1) break
                            out.write(buf, 0, n)
                            received += n
                            val now = System.currentTimeMillis()
                            if (now - lastEmit > 200) {
                                lastEmit = now
                                _state.value = _state.value.copy(
                                    downloading = true,
                                    progress = (received.toFloat() / total).coerceIn(0f, 1f)
                                )
                            }
                        }
                    }
                }
            }
            _state.value = _state.value.copy(downloading = false, progress = 1f, downloadedPath = target.absolutePath)
            target.absolutePath
        } catch (e: Exception) {
            _state.value = _state.value.copy(
                downloading = false,
                error = (e.message ?: e.javaClass.simpleName).take(300)
            )
            null
        }
    }

    /** Opens the system installer for a downloaded APK. Returns false when the install permission must be granted first. */
    fun install(context: Context): Boolean {
        val path = _state.value.downloadedPath ?: return false
        val file = File(path)
        if (!file.exists()) return false
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O &&
            !context.packageManager.canRequestPackageInstalls()
        ) {
            return false
        }
        val uri = FileProvider.getUriForFile(context, context.packageName + ".fileprovider", file)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
        return true
    }

    fun openInstallPermissionSettings(context: Context) {
        if (android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.O) return
        val intent = Intent(
            android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:" + context.packageName)
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            context.startActivity(intent)
        } catch (_: Exception) {
        }
    }
}
