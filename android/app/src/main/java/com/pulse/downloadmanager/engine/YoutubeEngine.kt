package com.pulse.downloadmanager.engine

import android.content.Context
import com.yausername.ffmpeg.FFmpeg
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLException
import com.yausername.youtubedl_android.YoutubeDLRequest
import com.yausername.youtubedl_android.mapper.VideoInfo
import com.pulse.downloadmanager.ui.Prefs
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.util.UUID

data class YtState(
    val running: Boolean = false,
    val progress: Float = 0f,
    val etaSeconds: Long = 0L,
    val error: String? = null,
    val filePath: String? = null,
    val title: String? = null,
    val itemIndex: Int = 0,
    val itemTotal: Int = 0
)

data class PlaylistEntry(
    val id: String,
    val title: String,
    val url: String,
    val durationSec: Long = 0L
)

data class YtDlpUpdateState(
    val checking: Boolean = false,
    val updating: Boolean = false,
    val currentVersion: String? = null,
    val latestVersion: String? = null,
    val message: String? = null,
    val error: String? = null
) {
    val updateAvailable: Boolean
        get() = latestVersion != null && currentVersion != null &&
            Updater.compareVersions(latestVersion, currentVersion) > 0
}

object YoutubeEngine {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val _ready = MutableStateFlow(false)
    val ready: StateFlow<Boolean> = _ready
    private val _initError = MutableStateFlow<String?>(null)
    val initError: StateFlow<String?> = _initError

    private val _state = MutableStateFlow(YtState())
    val state: StateFlow<YtState> = _state

    private val _updateState = MutableStateFlow(YtDlpUpdateState())
    val updateState: StateFlow<YtDlpUpdateState> = _updateState

    @Volatile private var processId: String? = null
    @Volatile private var appContext: Context? = null

    fun init(context: Context) {
        appContext = context.applicationContext
        if (_ready.value) return
        scope.launch {
            try {
                YoutubeDL.getInstance().init(context.applicationContext)
                try {
                    FFmpeg.getInstance().init(context.applicationContext)
                } catch (_: Exception) {
                }
                _ready.value = true
                _initError.value = null
                try {
                    _updateState.value = _updateState.value.copy(currentVersion = currentYtDlpVersion())
                } catch (_: Exception) {
                }
                if (Prefs.ytDlpAutoCheck(context.applicationContext)) {
                    scope.launch { checkYtDlpUpdate() }
                }
            } catch (e: Exception) {
                _initError.value = e.message ?: e.javaClass.simpleName
            }
        }
    }

    fun currentYtDlpVersion(): String? {
        val ctx = appContext ?: return null
        return try {
            YoutubeDL.getInstance().version(ctx)
        } catch (_: Exception) {
            null
        }
    }

    suspend fun checkYtDlpUpdate() = withContext(Dispatchers.IO) {
        if (_updateState.value.checking || _updateState.value.updating) return@withContext
        _updateState.value = _updateState.value.copy(
            checking = true,
            error = null,
            currentVersion = _updateState.value.currentVersion ?: currentYtDlpVersion()
        )
        try {
            val request = okhttp3.Request.Builder()
                .url("https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest")
                .header("Accept", "application/vnd.github+json")
                .header("User-Agent", "Pulse-Android")
                .build()
            val text = HttpUtil.client.newCall(request).execute().use { resp ->
                if (!resp.isSuccessful) throw IllegalStateException("HTTP ${resp.code}")
                resp.body?.string() ?: throw IllegalStateException("Empty response")
            }
            val latest = JSONObject(text).optString("tag_name").trim().removePrefix("v")
            _updateState.value = _updateState.value.copy(
                checking = false,
                latestVersion = latest.ifBlank { null },
                currentVersion = currentYtDlpVersion(),
                message = null
            )
            // A bundled yt-dlp goes stale quickly and old builds lose formats
            // (YouTube SABR/client changes), so when the automatic check is
            // on, apply the update in the background instead of only
            // nagging. The manual Update buttons remain available.
            val ctx = appContext
            val currentNow = _updateState.value.currentVersion
            if (ctx != null && latest.isNotBlank() && currentNow != null &&
                Updater.compareVersions(latest, currentNow) > 0 &&
                Prefs.ytDlpAutoCheck(ctx)
            ) {
                updateYtDlp()
            }
        } catch (e: Exception) {
            _updateState.value = _updateState.value.copy(
                checking = false,
                error = (e.message ?: e.javaClass.simpleName).take(300)
            )
        }
    }

    fun updateYtDlp() {
        val ctx = appContext ?: return
        if (_updateState.value.updating) return
        _updateState.value = _updateState.value.copy(updating = true, checking = false, error = null, message = null)
        scope.launch {
            try {
                val status = withContext(Dispatchers.IO) {
                    YoutubeDL.getInstance().updateYoutubeDL(ctx, YoutubeDL.UpdateChannel._STABLE)
                }
                val version = currentYtDlpVersion()
                _updateState.value = _updateState.value.copy(
                    updating = false,
                    currentVersion = version ?: _updateState.value.currentVersion,
                    message = (when (status) {
                        YoutubeDL.UpdateStatus.DONE -> "yt-dlp updated to ${version ?: "latest"}"
                        YoutubeDL.UpdateStatus.ALREADY_UP_TO_DATE -> "yt-dlp is already up to date"
                        else -> "yt-dlp update finished"
                    })
                )
            } catch (e: Exception) {
                _updateState.value = _updateState.value.copy(
                    updating = false,
                    error = (e.message ?: e.javaClass.simpleName).take(300)
                )
            }
        }
    }

    suspend fun info(url: String): VideoInfo = withContext(Dispatchers.IO) {
        val request = YoutubeDLRequest(url)
        applyCookies(request)
        // A watch URL that also carries a playlist id must describe the single
        // video (with its formats), not the whole playlist.
        request.addOption("--no-playlist")
        YoutubeDL.getInstance().getInfo(request)
    }

    suspend fun playlist(url: String): List<PlaylistEntry> = withContext(Dispatchers.IO) {
        val request = YoutubeDLRequest(url)
        applyCookies(request)
        request.addOption("--dump-single-json")
        request.addOption("--no-download")
        request.addOption("--flat-playlist")
        val response = YoutubeDL.getInstance().execute(request)
        val json = JSONObject(response.out)
        val entries = json.optJSONArray("entries") ?: return@withContext emptyList()
        val out = ArrayList<PlaylistEntry>()
        for (i in 0 until entries.length()) {
            val e = entries.optJSONObject(i) ?: continue
            val id = e.optString("id")
            val rawUrl = e.optString("url")
            val webpage = e.optString("webpage_url")
            val videoUrl = when {
                webpage.isNotBlank() && webpage.startsWith("http") -> webpage
                rawUrl.startsWith("http") -> rawUrl
                id.isNotBlank() -> "https://www.youtube.com/watch?v=$id"
                else -> continue
            }
            out.add(
                PlaylistEntry(
                    id = id.ifBlank { videoUrl },
                    title = e.optString("title").ifBlank { id },
                    url = videoUrl,
                    durationSec = e.optLong("duration", 0L)
                )
            )
        }
        out
    }

    fun isPlaylistUrl(url: String): Boolean {
        val u = url.trim()
        return (u.contains("youtube.com/playlist") || u.contains("list=")) && u.contains("http")
    }

    private fun applyCookies(request: YoutubeDLRequest) {
        val ctx = appContext ?: return
        if (YoutubeCookies.hasCookies(ctx)) {
            request.addOption("--cookies", YoutubeCookies.file(ctx).absolutePath)
        }
    }

    fun download(url: String, audioOnly: Boolean) {
        download(url, if (audioOnly) "bestaudio/best" else "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best", audioOnly)
    }

    fun download(url: String, selector: String, audioOnly: Boolean) {
        if (_state.value.running) return
        val ctx = appContext ?: return
        _state.value = YtState(running = true)
        scope.launch {
            try {
                val published = runOne(ctx, url, selector, audioOnly) { progress, eta ->
                    _state.value = _state.value.copy(running = true, progress = progress, etaSeconds = eta, error = null)
                }
                _state.value = YtState(
                    running = false,
                    progress = 1f,
                    filePath = published,
                    title = published?.substringAfterLast('/')
                )
            } catch (e: CancellationException) {
                _state.value = YtState(running = false, error = null)
            } catch (e: YoutubeDLException) {
                _state.value = YtState(running = false, error = shortError(e))
            } catch (e: Exception) {
                _state.value = YtState(running = false, error = shortError(e))
            } finally {
                processId = null
            }
        }
    }

    fun downloadPlaylist(urls: List<String>, selector: String, audioOnly: Boolean) {
        if (_state.value.running || urls.isEmpty()) return
        val ctx = appContext ?: return
        _state.value = YtState(running = true, itemTotal = urls.size, itemIndex = 0)
        scope.launch {
            var lastPath: String? = null
            var failures = 0
            try {
                urls.forEachIndexed { index, url ->
                    _state.value = _state.value.copy(
                        running = true,
                        itemIndex = index + 1,
                        itemTotal = urls.size,
                        progress = index.toFloat() / urls.size.toFloat()
                    )
                    try {
                        val published = runOne(ctx, url, selector, audioOnly) { progress, eta ->
                            val overall = (index + progress) / urls.size.toFloat()
                            _state.value = _state.value.copy(
                                running = true,
                                progress = overall.coerceIn(0f, 1f),
                                etaSeconds = eta,
                                itemIndex = index + 1,
                                itemTotal = urls.size,
                                error = null
                            )
                        }
                        if (published != null) lastPath = published
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        failures++
                    }
                }
                _state.value = YtState(
                    running = false,
                    progress = 1f,
                    filePath = lastPath,
                    title = lastPath?.substringAfterLast('/'),
                    error = if (failures > 0 && lastPath == null) {
                        "All ${urls.size} downloads failed. Check the link and sign-in cookies."
                    } else if (failures > 0) {
                        "$failures of ${urls.size} failed."
                    } else null,
                    itemIndex = urls.size,
                    itemTotal = urls.size
                )
            } catch (e: CancellationException) {
                _state.value = YtState(running = false)
            } catch (e: Exception) {
                _state.value = YtState(running = false, error = shortError(e))
            } finally {
                processId = null
            }
        }
    }

    private suspend fun runOne(
        ctx: Context,
        url: String,
        selector: String,
        audioOnly: Boolean,
        onProgress: (Float, Long) -> Unit
    ): String? = withContext(Dispatchers.IO) {
        val dir = DownloadEngine.downloadDir(ctx)
        val before = dir.listFiles()?.map { it.absolutePath }?.toSet() ?: emptySet()
        val startedAt = System.currentTimeMillis()
        val pid = UUID.randomUUID().toString()
        processId = pid
        val request = YoutubeDLRequest(url)
        applyCookies(request)
        request.addOption("--no-mtime")
        request.addOption("--no-playlist")
        request.addOption("-o", File(dir, "%(title).120B [%(id)s].%(ext)s").absolutePath)
        request.addOption("-f", selector)
        if (audioOnly) {
            request.addOption("-x")
            request.addOption("--audio-format", "mp3")
            request.addOption("--audio-quality", "0")
        } else {
            request.addOption("--merge-output-format", "mp4")
        }
        YoutubeDL.getInstance().execute(request, pid) { progress, eta, _line ->
            // yt-dlp reports 0..100 (and -1 before the first update); the UI
            // and notifier expect a 0..1 fraction.
            val fraction = if (progress <= 0f) 0f else (progress / 100f).coerceIn(0f, 1f)
            onProgress(fraction, eta)
        }
        val produced = dir.listFiles()
            ?.filter {
                it.isFile &&
                    it.absolutePath !in before &&
                    it.lastModified() >= startedAt - 2000 &&
                    !Regex(".*\\.(part|tmp|ytdl|temp\\.mp4)$").containsMatchIn(it.name)
            }
            ?.maxByOrNull { it.lastModified() }
        if (produced != null) {
            val target = try {
                Storage.publishFile(ctx, produced, produced.name, if (audioOnly) "Audio" else "Video")
            } catch (_: Exception) {
                produced.absolutePath
            }
            if (target != produced.absolutePath) produced.delete()
            target
        } else {
            null
        }
    }

    fun cancel() {
        val pid = processId ?: return
        try {
            YoutubeDL.getInstance().destroyProcessById(pid)
        } catch (_: Exception) {
        }
        _state.value = YtState()
        processId = null
    }

    private fun shortError(e: Exception): String =
        (e.message ?: e.javaClass.simpleName).replace(Regex("\\s+"), " ").trim().take(400)
}
