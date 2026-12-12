package com.pulse.downloadmanager.engine

import android.content.Context
import com.yausername.ffmpeg.FFmpeg
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLException
import com.yausername.youtubedl_android.YoutubeDLRequest
import com.yausername.youtubedl_android.mapper.VideoInfo
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.UUID

data class YtState(
    val running: Boolean = false,
    val progress: Float = 0f,
    val etaSeconds: Long = 0L,
    val error: String? = null,
    val filePath: String? = null,
    val title: String? = null
)

object YoutubeEngine {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val _ready = MutableStateFlow(false)
    val ready: StateFlow<Boolean> = _ready
    private val _initError = MutableStateFlow<String?>(null)
    val initError: StateFlow<String?> = _initError

    private val _state = MutableStateFlow(YtState())
    val state: StateFlow<YtState> = _state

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
            } catch (e: Exception) {
                _initError.value = e.message ?: e.javaClass.simpleName
            }
        }
    }

    suspend fun info(url: String): VideoInfo = withContext(Dispatchers.IO) {
        YoutubeDL.getInstance().getInfo(url)
    }

    fun download(url: String, audioOnly: Boolean) {
        if (_state.value.running) return
        val ctx = appContext ?: return
        val pid = UUID.randomUUID().toString()
        processId = pid
        _state.value = YtState(running = true)
        scope.launch {
            try {
                val dir = DownloadEngine.downloadDir(ctx)
                val before = dir.listFiles()?.map { it.absolutePath }?.toSet() ?: emptySet()
                val startedAt = System.currentTimeMillis()
                val request = YoutubeDLRequest(url)
                request.addOption("--no-mtime")
                request.addOption("-o", File(dir, "%(title).120B [%(id)s].%(ext)s").absolutePath)
                if (audioOnly) {
                    request.addOption("-x")
                    request.addOption("--audio-format", "mp3")
                    request.addOption("--audio-quality", "0")
                } else {
                    request.addOption("-f", "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best")
                }
                YoutubeDL.getInstance().execute(request, pid) { progress, eta, _line ->
                    _state.value = _state.value.copy(
                        running = true,
                        progress = progress,
                        etaSeconds = eta,
                        error = null
                    )
                }
                val produced = dir.listFiles()
                    ?.filter {
                        it.isFile &&
                            it.absolutePath !in before &&
                            it.lastModified() >= startedAt - 2000 &&
                            !Regex(".*\\.(part|tmp|ytdl|temp\\.mp4)$").containsMatchIn(it.name)
                    }
                    ?.maxByOrNull { it.lastModified() }
                _state.value = YtState(
                    running = false,
                    progress = 1f,
                    filePath = produced?.absolutePath,
                    title = produced?.name
                )
            } catch (e: YoutubeDLException) {
                _state.value = YtState(running = false, error = shortError(e))
            } catch (e: Exception) {
                _state.value = YtState(running = false, error = shortError(e))
            } finally {
                processId = null
            }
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
