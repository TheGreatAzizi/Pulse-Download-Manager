package com.pulse.downloadmanager.ui

import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowBack
import androidx.compose.material.icons.filled.ArrowForward
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.pulse.downloadmanager.R
import com.pulse.downloadmanager.engine.DownloadEngine
import com.pulse.downloadmanager.engine.MangaDetails
import com.pulse.downloadmanager.engine.ManhwaEngine
import com.pulse.downloadmanager.engine.MangaItem
import com.pulse.downloadmanager.engine.NyaaEngine
import com.pulse.downloadmanager.engine.NyaaItem
import com.pulse.downloadmanager.engine.PodcastEngine
import com.pulse.downloadmanager.engine.PodcastChapter
import com.pulse.downloadmanager.engine.PodcastEpisode
import com.pulse.downloadmanager.engine.PodcastPlayer
import com.pulse.downloadmanager.engine.TranscriptCue
import com.pulse.downloadmanager.engine.PodcastShow
import com.pulse.downloadmanager.engine.TorrentEngine
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
fun BrowseScreen() {
    var pane by remember { mutableStateOf("hub") }
    when (pane) {
        "podcast" -> PodcastScreen(onBack = { pane = "hub" })
        "manhwa" -> ManhwaScreen(onBack = { pane = "hub" })
        "nyaa" -> NyaaScreen(onBack = { pane = "hub" })
        else -> {
            Column(
                modifier = Modifier.fillMaxSize().padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Text(stringResource(R.string.nav_browse), style = MaterialTheme.typography.headlineSmall)
                BrowseCard(stringResource(R.string.manhwa_title)) { pane = "manhwa" }
                BrowseCard(stringResource(R.string.podcasts_title)) { pane = "podcast" }
                BrowseCard(stringResource(R.string.nyaa_title)) { pane = "nyaa" }
            }
        }
    }
}

@Composable
private fun BrowseCard(title: String, onClick: () -> Unit) {
    Card(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth()
    ) {
        Row(
            modifier = Modifier.padding(20.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(title, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
            Icon(Icons.Filled.ArrowForward, contentDescription = null)
        }
    }
}

@Composable
private fun PaneHeader(title: String, onBack: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = onBack) {
            Icon(Icons.Filled.ArrowBack, contentDescription = stringResource(R.string.cancel))
        }
        Text(title, style = MaterialTheme.typography.titleLarge)
    }
}

@Composable
private fun SearchRow(
    value: String,
    onValueChange: (String) -> Unit,
    hint: String,
    onSearch: () -> Unit
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        OutlinedTextField(
            value = value,
            onValueChange = onValueChange,
            label = { Text(hint) },
            singleLine = true,
            modifier = Modifier.weight(1f)
        )
        IconButton(onClick = onSearch) {
            Icon(Icons.Filled.Search, contentDescription = stringResource(R.string.search_hint))
        }
    }
}

// ---------------- Podcasts ----------------

@Composable
private fun PodcastScreen(onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    var query by remember { mutableStateOf("") }
    var shows by remember { mutableStateOf<List<PodcastShow>>(emptyList()) }
    var loading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var selected by remember { mutableStateOf<PodcastShow?>(null) }

    val show = selected
    if (show != null) {
        PodcastEpisodesScreen(show = show, onBack = { selected = null })
        return
    }

    Column(
        modifier = Modifier.fillMaxSize().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        PaneHeader(stringResource(R.string.podcasts_title), onBack)
        SearchRow(query, { query = it }, stringResource(R.string.podcast_search_hint)) {
            loading = true
            error = null
            scope.launch {
                try {
                    shows = withContext(Dispatchers.IO) { PodcastEngine.search(query) }
                } catch (e: Exception) {
                    error = (e.message ?: e.javaClass.simpleName).take(300)
                } finally {
                    loading = false
                }
            }
        }
        if (loading) Text(stringResource(R.string.loading))
        if (!error.isNullOrBlank()) Text(error ?: "", color = MaterialTheme.colorScheme.error)
        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(shows, key = { it.feedUrl }) { item ->
                Card(
                    onClick = { selected = item },
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(modifier = Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (!item.artworkUrl.isNullOrBlank()) {
                            AsyncImage(
                                model = item.artworkUrl,
                                contentDescription = null,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier.size(56.dp)
                            )
                            Spacer(Modifier.width(12.dp))
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(item.title, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            if (item.author.isNotBlank()) {
                                Text(
                                    item.author,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PodcastEpisodesScreen(show: PodcastShow, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    var chaptersEpisode by remember { mutableStateOf<PodcastEpisode?>(null) }
    var chaptersData by remember { mutableStateOf<List<PodcastChapter>>(emptyList()) }
    var transcriptEpisode by remember { mutableStateOf<PodcastEpisode?>(null) }
    var transcriptData by remember { mutableStateOf<List<TranscriptCue>>(emptyList()) }
    var episodes by remember(show.feedUrl) { mutableStateOf<List<PodcastEpisode>>(emptyList()) }
    var loading by remember(show.feedUrl) { mutableStateOf(true) }
    var error by remember(show.feedUrl) { mutableStateOf<String?>(null) }
    val playing by PodcastPlayer.state.collectAsState()

    LaunchedEffect(show.feedUrl) {
        try {
            episodes = withContext(Dispatchers.IO) { PodcastEngine.episodes(show.feedUrl) }
        } catch (e: Exception) {
            error = (e.message ?: e.javaClass.simpleName).take(300)
        } finally {
            loading = false
        }
    }

    Column(
        modifier = Modifier.fillMaxSize().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        PaneHeader(stringResource(R.string.episodes), onBack)
        Text(show.title, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (loading) Text(stringResource(R.string.loading))
        if (!error.isNullOrBlank()) Text(error ?: "", color = MaterialTheme.colorScheme.error)
        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(episodes, key = { it.audioUrl }) { episode ->
                val isCurrent = playing.url == episode.audioUrl
                Card(modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(episode.title, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        val meta = listOfNotNull(
                            episode.publishedAt.takeIf { it.isNotBlank() },
                            episode.durationSec?.let { formatDuration(it) }
                        ).joinToString(" Ã‚Â· ")
                        if (meta.isNotBlank()) {
                            Text(meta, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        if (isCurrent && playing.buffering) {
                            Text(stringResource(R.string.loading), style = MaterialTheme.typography.bodySmall)
                        }
                        Row(horizontalArrangement = Arrangement.End, modifier = Modifier.fillMaxWidth()) {
                            TextButton(onClick = { PodcastPlayer.toggle(episode.audioUrl) }) {
                                Icon(Icons.Filled.PlayArrow, contentDescription = null)
                                Text(stringResource(if (isCurrent && playing.playing) R.string.pause else R.string.play))
                            }
                            TextButton(onClick = {
                                DownloadEngine.add(episode.audioUrl, episodeFileName(episode), 4)
                            }) { Text(stringResource(R.string.download_chapter)) }
                            if (episode.chaptersUrl != null) {
                                TextButton(onClick = {
                                    chaptersEpisode = episode
                                    chaptersData = emptyList()
                                    scope.launch {
                                        try {
                                            chaptersData = PodcastEngine.chapters(episode)
                                        } catch (_: Exception) {
                                        }
                                    }
                                }) { Text(stringResource(R.string.podcast_chapters)) }
                            }
                            if (episode.transcriptUrl != null) {
                                TextButton(onClick = {
                                    transcriptEpisode = episode
                                    transcriptData = emptyList()
                                    scope.launch {
                                        try {
                                            transcriptData = PodcastEngine.transcript(episode)
                                        } catch (_: Exception) {
                                        }
                                    }
                                }) { Text(stringResource(R.string.podcast_transcript)) }
                            }
                        }
                    }
                }
            }
        }
    }

    val chapterEpisode = chaptersEpisode
    if (chapterEpisode != null) {
        AlertDialog(
            onDismissRequest = { chaptersEpisode = null },
            title = { Text(stringResource(R.string.podcast_chapters)) },
            text = {
                if (chaptersData.isEmpty()) {
                    Text(stringResource(R.string.loading))
                } else {
                    LazyColumn(modifier = Modifier.heightIn(max = 360.dp)) {
                        items(chaptersData, key = { it.startSec }) { chapter ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        if (playing.url != chapterEpisode.audioUrl) {
                                            PodcastPlayer.toggle(chapterEpisode.audioUrl)
                                        }
                                        PodcastPlayer.seekTo((chapter.startSec * 1000).toLong())
                                        chaptersEpisode = null
                                    }
                                    .padding(vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(formatDuration(chapter.startSec.toLong()), style = MaterialTheme.typography.bodySmall)
                                Spacer(Modifier.width(12.dp))
                                Text(chapter.title, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { chaptersEpisode = null }) { Text(stringResource(R.string.done)) }
            }
        )
    }

    if (transcriptEpisode != null) {
        AlertDialog(
            onDismissRequest = { transcriptEpisode = null },
            title = { Text(stringResource(R.string.podcast_transcript)) },
            text = {
                if (transcriptData.isEmpty()) {
                    Text(stringResource(R.string.loading))
                } else {
                    LazyColumn(modifier = Modifier.heightIn(max = 360.dp)) {
                        items(transcriptData, key = { it.startSec }) { cue ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        val ep = transcriptEpisode
                                        if (ep != null) {
                                            if (playing.url != ep.audioUrl) {
                                                PodcastPlayer.toggle(ep.audioUrl)
                                            }
                                            PodcastPlayer.seekTo((cue.startSec * 1000).toLong())
                                        }
                                    }
                                    .padding(vertical = 4.dp),
                                verticalAlignment = Alignment.Top
                            ) {
                                Text(
                                    formatDuration(cue.startSec.toLong()),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.primary
                                )
                                Spacer(Modifier.width(10.dp))
                                Text(cue.text, style = MaterialTheme.typography.bodySmall)
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { transcriptEpisode = null }) { Text(stringResource(R.string.done)) }
            }
        )
    }
}

private fun episodeFileName(episode: PodcastEpisode): String {
    val ext = episode.audioUrl.substringBefore('?').substringAfterLast(".", "mp3")
        .takeIf { it.length in 2..5 } ?: "mp3"
    val base = episode.title.replace(Regex("[/\\\\:*?\"<>|]"), "_").trim().take(80).ifBlank { "episode" }
    return "$base.$ext"
}

private fun formatDuration(totalSeconds: Long): String {
    val minutes = totalSeconds / 60
    val seconds = totalSeconds % 60
    return if (minutes >= 60) {
        "%d:%02d:%02d".format(minutes / 60, minutes % 60, seconds)
    } else {
        "%d:%02d".format(minutes, seconds)
    }
}

// ---------------- Manhwa ----------------

@Composable
private fun ManhwaScreen(onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    var query by remember { mutableStateOf("") }
    var items by remember { mutableStateOf<List<MangaItem>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var selected by remember { mutableStateOf<MangaItem?>(null) }

    fun runSearch(term: String) {
        loading = true
        error = null
        scope.launch {
            try {
                items = withContext(Dispatchers.IO) { ManhwaEngine.search(term) }
            } catch (e: Exception) {
                error = (e.message ?: e.javaClass.simpleName).take(300)
            } finally {
                loading = false
            }
        }
    }

    LaunchedEffect(Unit) { runSearch("") }

    val current = selected
    if (current != null) {
        MangaDetailsScreen(item = current, onBack = { selected = null })
        return
    }

    Column(
        modifier = Modifier.fillMaxSize().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        PaneHeader(stringResource(R.string.manhwa_title), onBack)
        SearchRow(query, { query = it }, stringResource(R.string.manga_search_hint)) { runSearch(query) }
        if (loading) Text(stringResource(R.string.loading))
        if (!error.isNullOrBlank()) Text(error ?: "", color = MaterialTheme.colorScheme.error)
        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(items, key = { it.slug }) { item ->
                Card(
                    onClick = { selected = item },
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(modifier = Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (!item.coverUrl.isNullOrBlank()) {
                            AsyncImage(
                                model = item.coverUrl,
                                contentDescription = null,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier.size(56.dp)
                            )
                            Spacer(Modifier.width(12.dp))
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(item.title, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            val meta = listOfNotNull(
                                item.year?.toString(),
                                item.status,
                                item.tags.firstOrNull()
                            ).joinToString(" Ã‚Â· ")
                            if (meta.isNotBlank()) {
                                Text(
                                    meta,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun MangaDetailsScreen(item: MangaItem, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    var details by remember(item.slug) { mutableStateOf<MangaDetails?>(null) }
    var loading by remember(item.slug) { mutableStateOf(true) }
    var error by remember(item.slug) { mutableStateOf<String?>(null) }
    var busyChapter by remember { mutableStateOf<String?>(null) }
    var progressText by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(item.slug) {
        try {
            details = withContext(Dispatchers.IO) { ManhwaEngine.details(item.slug, item.sourceId) }
        } catch (e: Exception) {
            error = (e.message ?: e.javaClass.simpleName).take(300)
        } finally {
            loading = false
        }
    }

    Column(
        modifier = Modifier.fillMaxSize().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        PaneHeader(item.title, onBack)
        if (loading) {
            CircularProgressIndicator()
        }
        if (!error.isNullOrBlank()) {
            Text(error ?: "", color = MaterialTheme.colorScheme.error)
        }
        val current = details
        if (current != null) {
            if (current.item.description.isNotBlank()) {
                Text(
                    current.item.description,
                    style = MaterialTheme.typography.bodySmall,
                    maxLines = 4,
                    overflow = TextOverflow.Ellipsis
                )
            }
            Text(stringResource(R.string.chapters), style = MaterialTheme.typography.titleSmall)
            LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                items(current.chapters, key = { it.key + it.name }) { chapter ->
                    Card(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(chapter.name, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                if (busyChapter == chapter.key && progressText != null) {
                                    Text(progressText ?: "", style = MaterialTheme.typography.bodySmall)
                                }
                            }
                            TextButton(
                                enabled = busyChapter == null,
                                onClick = {
                                    busyChapter = chapter.key
                                    progressText = null
                                    error = null
                                    scope.launch {
                                        try {
                                            withContext(Dispatchers.IO) {
                                                ManhwaEngine.downloadChapter(current, chapter) { done, total ->
                                                    progressText = "$done/$total"
                                                }
                                            }
                                        } catch (e: Exception) {
                                            error = (e.message ?: e.javaClass.simpleName).take(300)
                                        } finally {
                                            busyChapter = null
                                            progressText = null
                                        }
                                    }
                                }
                            ) { Text(stringResource(R.string.download_chapter)) }
                        }
                    }
                }
            }
        }
    }
}

// ---------------- Nyaa ----------------

@Composable
private fun NyaaScreen(onBack: () -> Unit) {
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val scope = rememberCoroutineScope()
    var query by remember { mutableStateOf("") }
    var items by remember { mutableStateOf<List<NyaaItem>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var selected by remember { mutableStateOf<NyaaItem?>(null) }

    fun runFeed(term: String) {
        loading = true
        error = null
        scope.launch {
            try {
                items = withContext(Dispatchers.IO) { NyaaEngine.feed(term) }
            } catch (e: Exception) {
                error = (e.message ?: e.javaClass.simpleName).take(300)
            } finally {
                loading = false
            }
        }
    }

    LaunchedEffect(Unit) { runFeed("") }

    Column(
        modifier = Modifier.fillMaxSize().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        PaneHeader(stringResource(R.string.nyaa_title), onBack)
        SearchRow(query, { query = it }, stringResource(R.string.nyaa_search_hint)) { runFeed(query) }
        if (loading) Text(stringResource(R.string.loading))
        if (!error.isNullOrBlank()) Text(error ?: "", color = MaterialTheme.colorScheme.error)
        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(items, key = { it.id + it.title }) { item ->
                Card(
                    onClick = { selected = item },
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        Text(item.title, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Text(
                            listOfNotNull(
                                item.category.takeIf { it.isNotBlank() },
                                item.size.takeIf { it.isNotBlank() },
                                "S ${item.seeders} Ã‚Â· P ${item.leechers}"
                            ).joinToString(" Ã‚Â· "),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
            }
        }
    }

    val current = selected
    if (current != null) {
        AlertDialog(
            onDismissRequest = { selected = null },
            title = { Text(current.title, maxLines = 3, overflow = TextOverflow.Ellipsis) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(
                        listOfNotNull(
                            current.category.takeIf { it.isNotBlank() },
                            current.size.takeIf { it.isNotBlank() },
                            "S ${current.seeders} Ã‚Â· P ${current.leechers} Ã‚Â· D ${current.downloads}"
                        ).joinToString("\n"),
                        style = MaterialTheme.typography.bodySmall
                    )
                    if (current.publishedAt.isNotBlank()) {
                        Text(current.publishedAt, style = MaterialTheme.typography.bodySmall)
                    }
                }
            },
            confirmButton = {
                Row {
                    TextButton(onClick = {
                        scope.launch {
                            try {
                                if (current.torrentUrl.startsWith("magnet:")) {
                                    TorrentEngine.addMagnet(current.torrentUrl)
                                } else {
                                    val bytes = withContext(Dispatchers.IO) {
                                        HttpUtilBytes(current.torrentUrl)
                                    }
                                    TorrentEngine.addTorrentBytes(bytes)
                                }
                                Toast.makeText(context, context.getString(R.string.add_to_torrents), Toast.LENGTH_SHORT).show()
                            } catch (e: Exception) {
                                Toast.makeText(context, e.message ?: "Failed", Toast.LENGTH_LONG).show()
                            }
                        }
                        selected = null
                    }) { Text(stringResource(R.string.add_to_torrents)) }
                    TextButton(onClick = {
                        clipboard.setText(AnnotatedString(current.torrentUrl))
                        Toast.makeText(context, context.getString(R.string.magnet_copied), Toast.LENGTH_SHORT).show()
                        selected = null
                    }) { Text(stringResource(R.string.copy_magnet)) }
                }
            },
            dismissButton = {
                Row {
                    if (current.viewUrl.isNotBlank()) {
                        TextButton(onClick = {
                            try {
                                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(current.viewUrl)))
                            } catch (_: Exception) {
                            }
                            selected = null
                        }) { Text(stringResource(R.string.open_link)) }
                    }
                    TextButton(onClick = { selected = null }) { Text(stringResource(R.string.cancel)) }
                }
            }
        )
    }
}

private fun HttpUtilBytes(url: String): ByteArray {
    val request = okhttp3.Request.Builder().url(url).build()
    HttpUtilClient.newCall(request).execute().use { resp ->
        if (!resp.isSuccessful) throw IllegalStateException("HTTP ${resp.code}")
        return resp.body?.bytes() ?: throw IllegalStateException("Empty torrent file")
    }
}

private val HttpUtilClient: okhttp3.OkHttpClient =
    okhttp3.OkHttpClient.Builder()
        .connectTimeout(20, java.util.concurrent.TimeUnit.SECONDS)
        .readTimeout(60, java.util.concurrent.TimeUnit.SECONDS)
        .followRedirects(true)
        .build()
