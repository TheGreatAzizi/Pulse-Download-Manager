package com.pulse.downloadmanager.engine

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.ContextCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import org.xmlpull.v1.XmlPullParser
import org.xmlpull.v1.XmlPullParserFactory
import java.net.URLDecoder
import java.net.URLEncoder

data class PodcastShow(
    val title: String,
    val author: String,
    val feedUrl: String,
    val artworkUrl: String?
)

data class PodcastEpisode(
    val title: String,
    val description: String,
    val publishedAt: String,
    val durationSec: Long?,
    val audioUrl: String,
    val chaptersUrl: String? = null,
    val transcriptUrl: String? = null
)

data class PodcastChapter(val startSec: Double, val title: String)

data class TranscriptCue(val startSec: Double, val text: String)

object PodcastEngine {
    private const val ITUNES = "https://itunes.apple.com/search"
    private const val CASTBOX = "https://castbox.fm/search"
    private const val BROWSER_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    private val castboxState = Regex("""window\.__INITIAL_STATE__\s*=\s*"([^"]+)"""")

    suspend fun search(query: String): List<PodcastShow> = withContext(Dispatchers.IO) {
        val term = query.trim()
        if (term.isBlank()) return@withContext emptyList()
        try {
            val castbox = searchCastbox(term)
            if (castbox.isNotEmpty()) return@withContext castbox
        } catch (_: Exception) {
            // Apple is the quiet fallback, like on desktop.
        }
        return@withContext searchApple(term)
    }

    private fun searchCastbox(term: String): List<PodcastShow> {
        val url = "$CASTBOX?q=${URLEncoder.encode(term, "UTF-8")}"
        val html = HttpUtil.getString(url, mapOf("User-Agent" to BROWSER_UA, "Accept-Language" to "en-US,en;q=0.9"))
        val match = castboxState.find(html) ?: throw IllegalStateException("Castbox returned an unexpected page.")
        val decoded = URLDecoder.decode(match.groupValues[1], "UTF-8")
        val state = JSONObject(decoded)
        val list = state.optJSONObject("castbox")?.optJSONObject("search")?.optJSONArray("list")
            ?: throw IllegalStateException("Castbox returned no results.")
        val out = ArrayList<PodcastShow>()
        val seen = HashSet<String>()
        for (i in 0 until list.length()) {
            val o = list.optJSONObject(i) ?: continue
            val title = o.optString("title").trim()
            if (title.isBlank()) continue
            val feed = o.optString("rss_url").trim()
            val id = o.optString("cid").ifBlank { o.optString("provider_id") }.ifBlank { feed.ifBlank { title } }
            if (!seen.add(id)) continue
            val artwork = listOf(o.optString("big_cover_url"), o.optString("https_cover_url"), o.optString("small_cover_url"))
                .firstOrNull { it.startsWith("http") }
            out.add(
                PodcastShow(
                    title = title,
                    author = o.optString("author"),
                    feedUrl = feed,
                    artworkUrl = artwork
                )
            )
        }
        return out
    }

    private fun searchApple(query: String): List<PodcastShow> {
        val term = URLEncoder.encode(query.trim(), "UTF-8")
        val url = "$ITUNES?term=$term&media=podcast&entity=podcast&limit=24&country=US"
        val text = HttpUtil.getString(url, mapOf("User-Agent" to BROWSER_UA))
        val root = JSONObject(text)
        val arr = root.optJSONArray("results") ?: return emptyList()
        val out = ArrayList<PodcastShow>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val feed = o.optString("feedUrl")
            if (feed.isBlank()) continue
            val artwork = o.optString("artworkUrl600").ifBlank { o.optString("artworkUrl100") }
            out.add(
                PodcastShow(
                    title = o.optString("collectionName"),
                    author = o.optString("artistName"),
                    feedUrl = feed,
                    artworkUrl = artwork.ifBlank { null }
                )
            )
        }
        return out
    }

    suspend fun suggestions(): List<PodcastShow> {
        val terms = listOf("true crime", "science", "comedy", "history")
        val seen = HashSet<String>()
        val out = ArrayList<PodcastShow>()
        for (term in terms) {
            for (show in search(term)) {
                if (seen.add(show.feedUrl)) out.add(show)
            }
        }
        if (out.isEmpty()) throw IllegalStateException("Podcast search is unavailable. Check your connection and try again.")
        return out
    }

    suspend fun episodes(feedUrl: String): List<PodcastEpisode> {
        val xml = HttpUtil.getString(feedUrl, mapOf("User-Agent" to "Pulse Android"))
        return parseEpisodes(xml)
    }

    private fun parseEpisodes(xml: String): List<PodcastEpisode> {
        val factory = XmlPullParserFactory.newInstance()
        factory.isNamespaceAware = false
        val parser = factory.newPullParser()
        parser.setInput(xml.reader())
        val out = ArrayList<PodcastEpisode>()
        var inItem = false
        var title = ""
        var description = ""
        var pubDate = ""
        var durationRaw = ""
        var audioUrl = ""
        var chaptersUrl: String? = null
        var transcriptUrl: String? = null
        var event = parser.eventType
        while (event != XmlPullParser.END_DOCUMENT) {
            when (event) {
                XmlPullParser.START_TAG -> {
                    val name = parser.name ?: ""
                    when {
                        name.equals("item", true) -> {
                            inItem = true
                            title = ""
                            description = ""
                            pubDate = ""
                            durationRaw = ""
                            audioUrl = ""
                            chaptersUrl = null
                            transcriptUrl = null
                        }
                        inItem && name.equals("enclosure", true) -> {
                            audioUrl = parser.getAttributeValue(null, "url") ?: audioUrl
                        }
                        inItem && name == "podcast:chapters" -> {
                            chaptersUrl = parser.getAttributeValue(null, "url")?.takeIf { it.isNotBlank() }
                        }
                        inItem && name == "podcast:transcript" && transcriptUrl == null -> {
                            transcriptUrl = parser.getAttributeValue(null, "url")?.takeIf { it.isNotBlank() }
                        }
                        inItem && (name == "itunes:duration" || name == "duration") -> {
                            durationRaw = parser.nextText().trim()
                        }
                        inItem && name.equals("title", true) -> title = parser.nextText().trim()
                        inItem && name.equals("description", true) -> description = parser.nextText()
                        inItem && name.equals("pubDate", true) -> pubDate = parser.nextText().trim()
                    }
                }
                XmlPullParser.END_TAG -> {
                    val name = parser.name ?: ""
                    if (inItem && name.equals("item", true)) {
                        if (audioUrl.isNotBlank()) {
                            out.add(
                                PodcastEpisode(
                                    title = title.ifBlank { audioUrl.substringAfterLast("/") },
                                    description = stripHtml(description).take(600),
                                    publishedAt = pubDate,
                                    durationSec = parseDuration(durationRaw),
                                    audioUrl = audioUrl,
                                    chaptersUrl = chaptersUrl,
                                    transcriptUrl = transcriptUrl
                                )
                            )
                        }
                        inItem = false
                    }
                }
            }
            event = parser.next()
        }
        return out
    }

    suspend fun chapters(episode: PodcastEpisode): List<PodcastChapter> {
        val url = episode.chaptersUrl ?: return emptyList()
        val text = HttpUtil.getString(url, mapOf("User-Agent" to "Pulse Android"))
        val root = JSONObject(text)
        val arr = root.optJSONArray("chapters") ?: return emptyList()
        val out = ArrayList<PodcastChapter>()
        for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            val start = item.optDouble("startTime", Double.NaN)
            if (start.isNaN()) continue
            out.add(PodcastChapter(startSec = start, title = item.optString("title").ifBlank { formatTime(start) }))
        }
        return out
    }

    suspend fun transcript(episode: PodcastEpisode): List<TranscriptCue> {
        val url = episode.transcriptUrl ?: return emptyList()
        val text = HttpUtil.getString(url, mapOf("User-Agent" to "Pulse Android"))
        return parseTranscript(text, url)
    }

    private fun parseTranscript(text: String, url: String): List<TranscriptCue> {
        val trimmed = text.trim()
        if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
            return parseJsonTranscript(trimmed)
        }
        // VTT and SRT share the same cue structure for our purposes.
        val out = ArrayList<TranscriptCue>()
        val lines = text.lineSequence().toList()
        var index = 0
        while (index < lines.size) {
            val line = lines[index]
            val arrow = line.indexOf("-->")
            if (arrow > 0) {
                val start = parseTimestamp(line.substring(0, arrow).trim())
                val cueText = StringBuilder()
                index++
                while (index < lines.size && lines[index].isNotBlank()) {
                    if (cueText.isNotEmpty()) cueText.append(' ')
                    cueText.append(lines[index].trim())
                    index++
                }
                val clean = stripHtml(cueText.toString())
                if (start != null && clean.isNotBlank()) {
                    out.add(TranscriptCue(startSec = start, text = clean))
                }
                continue
            }
            index++
        }
        return out.take(600)
    }

    private fun parseJsonTranscript(text: String): List<TranscriptCue> {
        val out = ArrayList<TranscriptCue>()
        try {
            val segments: org.json.JSONArray? = when {
                text.startsWith("{") -> {
                    val root = JSONObject(text)
                    root.optJSONArray("segments")
                        ?: root.optJSONArray("cues")
                        ?: root.optJSONArray("transcripts")
                }
                else -> {
                    val root = org.json.JSONArray(text)
                    root.optJSONObject(0)?.optJSONArray("segments") ?: root
                }
            }
            if (segments != null) {
                for (i in 0 until segments.length()) {
                    val item = segments.optJSONObject(i) ?: continue
                    val start = item.optDouble("start", Double.NaN)
                    val cueText = item.optString("text").ifBlank { item.optString("caption") }
                    if (!start.isNaN() && cueText.isNotBlank()) {
                        out.add(TranscriptCue(startSec = start, text = cueText.trim()))
                    }
                }
            }
        } catch (_: Exception) {
        }
        return out.take(600)
    }

    private fun parseTimestamp(raw: String): Double? {
        val parts = raw.split(":").map { it.trim().replace(',', '.') }
        if (parts.isEmpty() || parts.size > 3) return null
        var total = 0.0
        for (part in parts) {
            val value = part.toDoubleOrNull() ?: return null
            total = total * 60 + value
        }
        return total
    }

    private fun formatTime(seconds: Double): String {
        val total = seconds.toLong()
        val minutes = total / 60
        val secs = total % 60
        return if (minutes >= 60) "%d:%02d:%02d".format(minutes / 60, minutes % 60, secs)
        else "%d:%02d".format(minutes, secs)
    }

    private fun stripHtml(value: String): String =
        value.replace(Regex("<[^>]*>"), " ").replace(Regex("\\s+"), " ").trim()

    private fun parseDuration(raw: String): Long? {
        val text = raw.trim()
        if (text.isBlank()) return null
        text.toLongOrNull()?.let { return it }
        val parts = text.split(":").mapNotNull { it.trim().toLongOrNull() }
        if (parts.isEmpty() || parts.size > 3) return null
        var total = 0L
        for (part in parts) total = total * 60 + part
        return total
    }
}

data class PlayingState(
    val url: String? = null,
    val title: String? = null,
    val artworkUrl: String? = null,
    val playing: Boolean = false,
    val buffering: Boolean = false,
    val positionMs: Long = 0L,
    val durationMs: Long = 0L,
    val speed: Float = 1f,
    val error: String? = null
)

object PodcastPlayer {
    private var appContext: Context? = null
    private var player: ExoPlayer? = null
    private var tickerStarted = false
    private var currentTitle: String? = null
    private var currentArtwork: String? = null
    @Volatile private var playbackError: String? = null
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val _state = MutableStateFlow(PlayingState())
    val state: StateFlow<PlayingState> = _state

    fun init(context: Context) {
        appContext = context.applicationContext
    }

    /** Must be called on the main thread. Used by the media session service too. */
    @Synchronized
    fun ensurePlayer(): ExoPlayer? {
        val ctx = appContext ?: return null
        val existing = player
        if (existing != null) return existing
        val created = ExoPlayer.Builder(ctx).build()
        created.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(playbackState: Int) {
                publish()
            }

            override fun onIsPlayingChanged(isPlayingBefore: Boolean) {
                publish()
            }

            override fun onMediaMetadataChanged(mediaMetadata: MediaMetadata) {
                publish()
            }

            override fun onPlayerError(error: androidx.media3.common.PlaybackException) {
                playbackError = error.message
                publish()
            }

            override fun onPlaybackParametersChanged(playbackParameters: androidx.media3.common.PlaybackParameters) {
                publish()
            }
        })
        player = created
        if (!tickerStarted) {
            tickerStarted = true
            startTicker()
        }
        return created
    }

    @Synchronized
    fun toggle(url: String, title: String? = null, artworkUrl: String? = null) {
        val ctx = appContext ?: return
        val p = ensurePlayer() ?: return
        if (p.currentMediaItem?.localConfiguration?.uri == Uri.parse(url)) {
            if (p.isPlaying) p.pause() else p.play()
        } else {
            currentTitle = title
            currentArtwork = artworkUrl
            playbackError = null
            val metadata = MediaMetadata.Builder().setTitle(title)
            if (!artworkUrl.isNullOrBlank()) {
                metadata.setArtworkUri(Uri.parse(artworkUrl))
            }
            val item = MediaItem.Builder()
                .setUri(url)
                .setMediaMetadata(metadata.build())
                .build()
            p.setMediaItem(item)
            p.prepare()
            p.play()
        }
        startMediaService(ctx)
        publish()
    }

    private fun startMediaService(ctx: Context) {
        try {
            ContextCompat.startForegroundService(ctx, podcastServiceIntent(ctx))
        } catch (_: Exception) {
        }
    }

    private fun podcastServiceIntent(ctx: Context): Intent = Intent(ctx, PodcastService::class.java)

    @Synchronized
    fun pause() {
        player?.pause()
        publish()
    }

    @Synchronized
    fun seekTo(positionMs: Long) {
        player?.seekTo(positionMs.coerceAtLeast(0L))
        publish()
    }

    @Synchronized
    fun setSpeed(rate: Float) {
        player?.setPlaybackSpeed(rate.coerceIn(0.25f, 4f))
        publish()
    }

    @Synchronized
    fun stop() {
        player?.stop()
        player?.clearMediaItems()
        currentTitle = null
        currentArtwork = null
        playbackError = null
        _state.value = PlayingState()
        val ctx = appContext
        if (ctx != null) {
            try {
                ctx.stopService(Intent(ctx, PodcastService::class.java))
            } catch (_: Exception) {
            }
        }
    }

    private fun startTicker() {
        scope.launch {
            while (true) {
                delay(500)
                if (!isActive) break
                publish()
            }
        }
    }

    @Synchronized
    private fun publish() {
        val p = player ?: return
        val uri = p.currentMediaItem?.localConfiguration?.uri?.toString()
        _state.value = PlayingState(
            url = uri,
            title = p.currentMediaItem?.mediaMetadata?.title?.toString() ?: currentTitle,
            artworkUrl = p.currentMediaItem?.mediaMetadata?.artworkUri?.toString() ?: currentArtwork,
            playing = p.isPlaying,
            buffering = p.playbackState == Player.STATE_BUFFERING,
            positionMs = p.currentPosition.coerceAtLeast(0L),
            durationMs = if (p.duration > 0) p.duration else 0L,
            speed = p.playbackParameters.speed,
            error = playbackError
        )
    }
}
