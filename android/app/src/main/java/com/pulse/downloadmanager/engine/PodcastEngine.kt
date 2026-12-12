package com.pulse.downloadmanager.engine

import android.content.Context
import android.net.Uri
import androidx.media3.common.MediaItem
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
import org.json.JSONObject
import org.xmlpull.v1.XmlPullParser
import org.xmlpull.v1.XmlPullParserFactory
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
    val audioUrl: String
)

object PodcastEngine {
    private const val ITUNES = "https://itunes.apple.com/search"

    suspend fun search(query: String): List<PodcastShow> {
        val term = URLEncoder.encode(query.trim(), "UTF-8")
        val url = "$ITUNES?term=$term&media=podcast&limit=30&country=US"
        val text = HttpUtil.getString(url)
        val root = JSONObject(text)
        val arr = root.optJSONArray("results") ?: return emptyList()
        val out = ArrayList<PodcastShow>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val feed = o.optString("feedUrl")
            if (feed.isBlank()) continue
            out.add(
                PodcastShow(
                    title = o.optString("collectionName"),
                    author = o.optString("artistName"),
                    feedUrl = feed,
                    artworkUrl = o.optString("artworkUrl100").ifBlank { null }
                )
            )
        }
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
                        }
                        inItem && name.equals("enclosure", true) -> {
                            audioUrl = parser.getAttributeValue(null, "url") ?: audioUrl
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
                                    audioUrl = audioUrl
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
    val playing: Boolean = false,
    val buffering: Boolean = false,
    val positionMs: Long = 0L,
    val durationMs: Long = 0L
)

object PodcastPlayer {
    private var appContext: Context? = null
    private var player: ExoPlayer? = null
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val _state = MutableStateFlow(PlayingState())
    val state: StateFlow<PlayingState> = _state

    fun init(context: Context) {
        appContext = context.applicationContext
    }

    @Synchronized
    fun toggle(url: String) {
        val ctx = appContext ?: return
        val p = player ?: ExoPlayer.Builder(ctx).build().also { created ->
            created.addListener(object : Player.Listener {
                override fun onPlaybackStateChanged(playbackState: Int) {
                    publish()
                }

                override fun onIsPlayingChanged(isPlayingBefore: Boolean) {
                    publish()
                }
            })
            player = created
            startTicker()
        }
        if (p.currentMediaItem?.localConfiguration?.uri == Uri.parse(url)) {
            if (p.isPlaying) p.pause() else p.play()
        } else {
            p.setMediaItem(MediaItem.fromUri(url))
            p.prepare()
            p.play()
        }
        publish()
    }

    @Synchronized
    fun pause() {
        player?.pause()
        publish()
    }

    @Synchronized
    fun stop() {
        player?.stop()
        player?.clearMediaItems()
        _state.value = PlayingState()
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
            playing = p.isPlaying,
            buffering = p.playbackState == Player.STATE_BUFFERING,
            positionMs = p.currentPosition.coerceAtLeast(0L),
            durationMs = if (p.duration > 0) p.duration else 0L
        )
    }
}
