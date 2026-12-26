package com.pulse.downloadmanager.ui

import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.ArrowBack
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import coil.compose.SubcomposeAsyncImage
import coil.request.CachePolicy
import coil.request.ImageRequest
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
    var playerOpen by remember { mutableStateOf(false) }
    BackHandler(enabled = playerOpen) { playerOpen = false }
    BackHandler(enabled = !playerOpen && pane != "hub") { pane = "hub" }
    Column(modifier = Modifier.fillMaxSize()) {
        Box(modifier = Modifier.weight(1f).fillMaxSize()) {
            if (playerOpen) {
                PodcastPlayerScreen(onBack = { playerOpen = false })
            } else when (pane) {
                "podcast" -> PodcastScreen(onBack = { pane = "hub" })
                "manhwa" -> ManhwaScreen(onBack = { pane = "hub" })
                "nyaa" -> NyaaScreen(onBack = { pane = "hub" })
                else -> {
                    Column(
                        modifier = Modifier.fillMaxSize().padding(horizontal = 16.dp, vertical = 10.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        PulseScreenHeader(
                            title = stringResource(R.string.nav_browse),
                            subtitle = stringResource(R.string.browse_subtitle)
                        )
                        Spacer(Modifier.height(2.dp))
                        BrowseCard(
                            title = stringResource(R.string.manhwa_title),
                            icon = Icons.AutoMirrored.Filled.List,
                            accent = MaterialTheme.colorScheme.primary
                        ) { pane = "manhwa" }
                        BrowseCard(
                            title = stringResource(R.string.podcasts_title),
                            icon = Icons.Filled.PlayArrow,
                            accent = MaterialTheme.colorScheme.secondary
                        ) { pane = "podcast" }
                        BrowseCard(
                            title = stringResource(R.string.nyaa_title),
                            icon = Icons.Filled.Search,
                            accent = MaterialTheme.colorScheme.tertiary
                        ) { pane = "nyaa" }
                    }
                }
            }
        }
        if (!playerOpen) {
            PodcastMiniBar(onOpen = { playerOpen = true })
        }
    }
}

@Composable
private fun PodcastMiniBar(onOpen: () -> Unit) {
    val playing by PodcastPlayer.state.collectAsState()
    val url = playing.url ?: return
    PulseGlassCard(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp),
        shape = RoundedCornerShape(22.dp),
        contentPadding = PaddingValues(0.dp)
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier.clickable { onOpen() }
            ) {
                if (!playing.artworkUrl.isNullOrBlank()) {
                    AsyncImage(
                        model = ImageRequest.Builder(LocalContext.current)
                            .data(playing.artworkUrl)
                            .addHeader("User-Agent", "Mozilla/5.0 (Android) Pulse Download Manager")
                            .crossfade(true)
                            .build(),
                        contentDescription = null,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.size(52.dp).clip(RoundedCornerShape(12.dp))
                    )
                }
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        stringResource(R.string.now_playing),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.primary
                    )
                    Text(
                        playing.title ?: stringResource(R.string.episodes),
                        style = MaterialTheme.typography.titleSmall,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        "${formatDuration(playing.positionMs / 1000)} / ${formatDuration(playing.durationMs / 1000)}" +
                            if (playing.speed != 1f) " · ${playing.speed}×" else "",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
                PlayerPlayButton(playing = playing.playing, size = 48.dp) {
                    PodcastPlayer.toggle(url, playing.title, playing.artworkUrl)
                }
                TextButton(onClick = { PodcastPlayer.stop() }) { Text(stringResource(R.string.stop)) }
            }
            if (!playing.error.isNullOrBlank()) {
                Text(
                    playing.error ?: "",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
            }
            Slider(
                value = playing.positionMs.toFloat(),
                onValueChange = { PodcastPlayer.seekTo(it.toLong()) },
                valueRange = 0f..playing.durationMs.coerceAtLeast(1L).toFloat(),
                modifier = Modifier.fillMaxWidth()
            )
            Row(horizontalArrangement = Arrangement.SpaceEvenly, modifier = Modifier.fillMaxWidth()) {
                TextButton(onClick = { PodcastPlayer.seekTo(playing.positionMs - 30_000L) }) { Text("−30s") }
                TextButton(onClick = { PodcastPlayer.seekTo(playing.positionMs + 30_000L) }) { Text("+30s") }
            }
        }
    }
}

@Composable
private fun PlayerPlayButton(playing: Boolean, size: androidx.compose.ui.unit.Dp, onClick: () -> Unit) {
    Box(
        modifier = Modifier.size(size).clip(CircleShape)
            .background(MaterialTheme.colorScheme.primary)
            .clickable { onClick() },
        contentAlignment = Alignment.Center
    ) {
        if (playing) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(5.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(modifier = Modifier.width(5.dp).height(18.dp).background(MaterialTheme.colorScheme.onPrimary))
                Box(modifier = Modifier.width(5.dp).height(18.dp).background(MaterialTheme.colorScheme.onPrimary))
            }
        } else {
            Icon(
                Icons.Filled.PlayArrow,
                contentDescription = stringResource(R.string.play),
                tint = MaterialTheme.colorScheme.onPrimary,
                modifier = Modifier.size(size * 0.55f)
            )
        }
    }
}

@Composable
private fun PodcastPlayerScreen(onBack: () -> Unit) {
    BackHandler { onBack() }
    val playing by PodcastPlayer.state.collectAsState()
    val url = playing.url
    Column(
        modifier = Modifier.fillMaxSize().padding(horizontal = 20.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        PaneHeader(stringResource(R.string.now_playing), onBack)
        if (url == null) {
            Text(stringResource(R.string.nothing_found), color = MaterialTheme.colorScheme.onSurfaceVariant)
            return@Column
        }
        Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
            if (!playing.artworkUrl.isNullOrBlank()) {
                AsyncImage(
                    model = ImageRequest.Builder(LocalContext.current)
                        .data(playing.artworkUrl)
                        .addHeader("User-Agent", "Mozilla/5.0 (Android) Pulse Download Manager")
                        .crossfade(true)
                        .build(),
                    contentDescription = playing.title,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.size(248.dp).clip(RoundedCornerShape(28.dp))
                        .border(1.dp, pulseGlassBorderColor(), RoundedCornerShape(28.dp))
                )
            } else {
                Box(
                    modifier = Modifier.size(248.dp).clip(RoundedCornerShape(28.dp))
                        .background(MaterialTheme.colorScheme.surfaceContainerHigh),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        Icons.Filled.PlayArrow,
                        contentDescription = null,
                        modifier = Modifier.size(72.dp),
                        tint = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
        }
        Column(
            modifier = Modifier.fillMaxWidth(),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(2.dp)
        ) {
            Text(
                playing.title ?: stringResource(R.string.episodes),
                style = MaterialTheme.typography.titleLarge,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
            Text(
                "${formatDuration(playing.positionMs / 1000)} / ${formatDuration(playing.durationMs / 1000)}",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        if (!playing.error.isNullOrBlank()) {
            Text(
                playing.error ?: "",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis
            )
        }
        Slider(
            value = playing.positionMs.toFloat(),
            onValueChange = { PodcastPlayer.seekTo(it.toLong()) },
            valueRange = 0f..playing.durationMs.coerceAtLeast(1L).toFloat(),
            modifier = Modifier.fillMaxWidth()
        )
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceEvenly,
            verticalAlignment = Alignment.CenterVertically
        ) {
            OutlinedButton(onClick = { PodcastPlayer.seekTo(playing.positionMs - 30_000L) }) { Text("−30s") }
            PlayerPlayButton(playing = playing.playing, size = 76.dp) {
                PodcastPlayer.toggle(url, playing.title, playing.artworkUrl)
            }
            OutlinedButton(onClick = { PodcastPlayer.seekTo(playing.positionMs + 30_000L) }) { Text("+30s") }
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.Center
        ) {
            val rates = listOf(0.75f, 1f, 1.25f, 1.5f, 2f)
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                rates.forEach { rate ->
                    FilterChip(
                        selected = playing.speed == rate,
                        onClick = { PodcastPlayer.setSpeed(rate) },
                        label = { Text(if (rate == 1f) "1×" else rate.toString() + "×") }
                    )
                }
            }
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Button(
                modifier = Modifier.weight(1f),
                onClick = {
                    val ext = url.substringBefore('?').substringAfterLast(".", "mp3")
                        .takeIf { it.length in 2..5 } ?: "mp3"
                    val base = (playing.title ?: "episode").replace(Regex("[/\\\\:*?\"<>|]"), "_").trim().take(80)
                        .ifBlank { "episode" }
                    DownloadEngine.add(url, "$base.$ext", 4, "Podcasts/" + base)
                }
            ) { Text(stringResource(R.string.download_chapter)) }
            OutlinedButton(onClick = {
                PodcastPlayer.stop()
                onBack()
            }) { Text(stringResource(R.string.stop)) }
        }
    }
}

@Composable
private fun BrowseCard(
    title: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    accent: androidx.compose.ui.graphics.Color,
    onClick: () -> Unit
) {
    val palette = rememberPulseGlassPalette()
    val badgeShape = RoundedCornerShape(16.dp)
    PulseGlassCard(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth(),
        contentPadding = PaddingValues(18.dp)
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            Box(
                modifier = Modifier
                    .size(50.dp)
                    .clip(badgeShape)
                    .background(
                        Brush.linearGradient(
                            listOf(accent.copy(alpha = 0.24f), accent.copy(alpha = 0.08f))
                        )
                    )
                    .border(1.dp, palette.borderTop, badgeShape),
                contentAlignment = Alignment.Center
            ) {
                Icon(icon, contentDescription = null, tint = accent, modifier = Modifier.size(24.dp))
            }
            Text(
                title,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.weight(1f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .clip(CircleShape)
                    .background(accent.copy(alpha = 0.12f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    Icons.AutoMirrored.Filled.ArrowForward,
                    contentDescription = null,
                    tint = accent,
                    modifier = Modifier.size(18.dp)
                )
            }
        }
    }
}

@Composable
private fun PaneHeader(title: String, onBack: () -> Unit) {
    PulseScreenHeader(title = title, onBack = onBack)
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
    BackHandler(enabled = selected != null) { selected = null }

    LaunchedEffect(Unit) {
        loading = true
        error = null
        try {
            shows = withContext(Dispatchers.IO) { PodcastEngine.suggestions() }
        } catch (e: Exception) {
            error = (e.message ?: e.javaClass.simpleName).take(300)
        } finally {
            loading = false
        }
    }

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
                PulseGlassCard(
                    onClick = { selected = item },
                    modifier = Modifier.fillMaxWidth(),
                    contentPadding = PaddingValues(0.dp)
                ) {
                    Row(modifier = Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (!item.artworkUrl.isNullOrBlank()) {
                            AsyncImage(
                                model = ImageRequest.Builder(LocalContext.current)
                                    .data(item.artworkUrl)
                                    .addHeader("User-Agent", "Mozilla/5.0 (Android) Pulse Download Manager")
                                    .crossfade(true)
                                    .build(),
                                contentDescription = null,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier.size(56.dp).clip(RoundedCornerShape(8.dp))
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
    BackHandler { onBack() }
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
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (!show.artworkUrl.isNullOrBlank()) {
                AsyncImage(
                    model = ImageRequest.Builder(LocalContext.current)
                        .data(show.artworkUrl)
                        .addHeader("User-Agent", "Mozilla/5.0 (Android) Pulse Download Manager")
                        .crossfade(true)
                        .build(),
                    contentDescription = show.title,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.size(64.dp).clip(RoundedCornerShape(10.dp))
                )
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(show.title, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (show.author.isNotBlank()) {
                    Text(
                        show.author,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }
        if (loading) Text(stringResource(R.string.loading))
        if (!error.isNullOrBlank()) Text(error ?: "", color = MaterialTheme.colorScheme.error)
        LazyColumn(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            itemsIndexed(episodes, key = { index, episode -> "${episode.audioUrl}#$index" }) { _, episode ->
                val isCurrent = playing.url == episode.audioUrl
                PulseGlassCard(
                    modifier = Modifier.fillMaxWidth(),
                    contentPadding = PaddingValues(0.dp)
                ) {
                    Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(episode.title, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        val meta = listOfNotNull(
                            episode.publishedAt.takeIf { it.isNotBlank() },
                            episode.durationSec?.let { formatDuration(it) }
                        ).joinToString(" · ")
                        if (meta.isNotBlank()) {
                            Text(meta, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        if (isCurrent && playing.buffering) {
                            Text(stringResource(R.string.loading), style = MaterialTheme.typography.bodySmall)
                        }
                        Row(horizontalArrangement = Arrangement.End, modifier = Modifier.fillMaxWidth()) {
                            TextButton(onClick = { PodcastPlayer.toggle(episode.audioUrl, episode.title, show.artworkUrl) }) {
                                Icon(Icons.Filled.PlayArrow, contentDescription = null)
                                Text(stringResource(if (isCurrent && playing.playing) R.string.pause else R.string.play))
                            }
                            TextButton(onClick = {
                                DownloadEngine.add(episode.audioUrl, episodeFileName(episode), 4, "Podcasts/" + show.title)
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
                        itemsIndexed(chaptersData, key = { index, chapter -> "${chapter.startSec}#$index" }) { _, chapter ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        if (playing.url != chapterEpisode.audioUrl) {
                                            PodcastPlayer.toggle(chapterEpisode.audioUrl, chapterEpisode.title, show.artworkUrl)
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
                        itemsIndexed(transcriptData, key = { index, cue -> "${cue.startSec}#$index" }) { _, cue ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        val ep = transcriptEpisode
                                        if (ep != null) {
                                            if (playing.url != ep.audioUrl) {
                                                PodcastPlayer.toggle(ep.audioUrl, ep.title, show.artworkUrl)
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
    BackHandler(enabled = selected != null) { selected = null }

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
                PulseGlassCard(
                    onClick = { selected = item },
                    modifier = Modifier.fillMaxWidth(),
                    contentPadding = PaddingValues(0.dp)
                ) {
                    Row(modifier = Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (!item.coverUrl.isNullOrBlank()) {
                            AsyncImage(
                                model = ImageRequest.Builder(LocalContext.current)
                                    .data(item.coverUrl)
                                    .addHeader("Referer", "https://asurascans.com/")
                                    .addHeader("User-Agent", "Mozilla/5.0 (Android) Pulse Download Manager")
                                    .crossfade(true)
                                    .build(),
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
                            ).joinToString(" · ")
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
    BackHandler { onBack() }
    var details by remember(item.slug) { mutableStateOf<MangaDetails?>(null) }
    var loading by remember(item.slug) { mutableStateOf(true) }
    var error by remember(item.slug) { mutableStateOf<String?>(null) }
    var readingIndex by remember(item.slug) { mutableStateOf(-1) }
    val loadedDetails = details
    if (readingIndex >= 0 && loadedDetails != null) {
        MangaReaderScreen(
            slug = item.slug,
            chapters = loadedDetails.chapters,
            initialIndex = readingIndex,
            onBack = { readingIndex = -1 }
        )
        return
    }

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
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.Top
            ) {
                val cover = current.item.coverUrl ?: item.coverUrl
                if (!cover.isNullOrBlank()) {
                    AsyncImage(
                        model = ImageRequest.Builder(LocalContext.current)
                            .data(cover)
                            .addHeader("Referer", "https://asurascans.com/")
                            .addHeader("User-Agent", "Pulse-Download-Manager/1.0")
                            .crossfade(true)
                            .build(),
                        contentDescription = current.item.title,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.size(width = 92.dp, height = 124.dp)
                    )
                }
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    if (current.authors.isNotEmpty()) {
                        Text(
                            current.authors.joinToString(" · "),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    val meta = listOfNotNull(
                        current.item.year?.toString(),
                        current.item.status,
                        current.item.tags.firstOrNull()
                    ).joinToString(" · ")
                    if (meta.isNotBlank()) {
                        Text(meta, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    if (current.item.description.isNotBlank()) {
                        Text(
                            current.item.description,
                            style = MaterialTheme.typography.bodySmall,
                            maxLines = 6,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }
            Text(stringResource(R.string.chapters), style = MaterialTheme.typography.titleSmall)
            LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                items(current.chapters, key = { it.key + it.name }) { chapter ->
                    PulseGlassCard(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(18.dp),
                        contentPadding = PaddingValues(0.dp)
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(chapter.name, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            TextButton(onClick = { readingIndex = current.chapters.indexOf(chapter) }) { Text(stringResource(R.string.read_chapter)) }
                            TextButton(
                                onClick = { ManhwaEngine.enqueueChapter(current, chapter) }
                            ) { Text(stringResource(R.string.download_chapter)) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun MangaReaderScreen(
    slug: String,
    chapters: List<com.pulse.downloadmanager.engine.MangaChapter>,
    initialIndex: Int,
    onBack: () -> Unit
) {
    BackHandler { onBack() }
    val context = LocalContext.current
    var chapterIndex by remember(initialIndex) { mutableStateOf(initialIndex.coerceIn(0, (chapters.size - 1).coerceAtLeast(0))) }
    val chapter = chapters.getOrNull(chapterIndex)
    var pages by remember(slug, chapter?.key) { mutableStateOf<List<String>>(emptyList()) }
    var loading by remember(slug, chapter?.key) { mutableStateOf(true) }
    var error by remember(slug, chapter?.key) { mutableStateOf<String?>(null) }
    var barsVisible by remember { mutableStateOf(true) }
    val scrollState = rememberScrollState()

    DisposableEffect(Unit) {
        val activity = context as? android.app.Activity
        activity?.window?.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        onDispose {
            activity?.window?.clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    LaunchedEffect(slug, chapter?.key) {
        scrollState.scrollTo(0)
        val current = chapter ?: return@LaunchedEffect
        loading = true
        error = null
        try {
            pages = withContext(Dispatchers.IO) { ManhwaEngine.readChapter(slug, current.key) }
        } catch (e: Exception) {
            error = (e.message ?: e.javaClass.simpleName).take(300)
            pages = emptyList()
        } finally {
            loading = false
        }
    }

    val approxPage = remember(scrollState.value, pages.size) {
        if (pages.isEmpty() || scrollState.maxValue <= 0) 1
        else ((scrollState.value.toFloat() / scrollState.maxValue.toFloat()) * (pages.size - 1)).toInt() + 1
    }

    Column(modifier = Modifier.fillMaxSize()) {
        if (barsVisible) {
            Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
                PaneHeader(chapter?.name ?: "", onBack)
                if (pages.isNotEmpty()) {
                    Text(
                        "$approxPage / ${pages.size}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
        }
        if (loading) {
            Box(modifier = Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
        }
        if (!error.isNullOrBlank()) {
            Text(
                error ?: "",
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp)
            )
        }
        // Tap toggles the bars; a vertically scrolling column lets Coil
        // images take their real height once loaded (LazyColumn collapsed
        // pages measured before load and showed only the first one).
        Column(
            modifier = Modifier.fillMaxSize().weight(1f).clickable { barsVisible = !barsVisible }
                .verticalScroll(scrollState),
            verticalArrangement = Arrangement.spacedBy(0.dp)
        ) {
            pages.forEachIndexed { index, url ->
                SubcomposeAsyncImage(
                    model = ImageRequest.Builder(context)
                        .data(url)
                        .addHeader("Referer", "https://asurascans.com/")
                        .addHeader("User-Agent", "Pulse-Download-Manager/1.0")
                        .memoryCachePolicy(CachePolicy.DISABLED)
                        .size(1080, 2400)
                        .crossfade(true)
                        .build(),
                    contentDescription = "${index + 1}/${pages.size}",
                    contentScale = ContentScale.FillWidth,
                    modifier = Modifier.fillMaxWidth(),
                    loading = {
                        Box(modifier = Modifier.fillMaxWidth().height(220.dp), contentAlignment = Alignment.Center) {
                            CircularProgressIndicator()
                        }
                    },
                    error = {
                        Box(
                            modifier = Modifier.fillMaxWidth().height(180.dp).padding(16.dp),
                            contentAlignment = Alignment.Center
                        ) {
                            Text(
                                stringResource(R.string.nothing_found),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                )
            }
            if (pages.isNotEmpty() && chapterIndex < chapters.lastIndex) {
                Box(modifier = Modifier.fillMaxWidth().padding(20.dp), contentAlignment = Alignment.Center) {
                    Button(onClick = { chapterIndex += 1 }) {
                        Text(stringResource(R.string.reader_next))
                    }
                }
            }
        }
        if (barsVisible && chapters.size > 1) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                TextButton(
                    enabled = chapterIndex > 0,
                    onClick = { chapterIndex -= 1 }
                ) { Text(stringResource(R.string.reader_prev)) }
                Text(
                    "${chapterIndex + 1} / ${chapters.size}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                TextButton(
                    enabled = chapterIndex < chapters.lastIndex,
                    onClick = { chapterIndex += 1 }
                ) { Text(stringResource(R.string.reader_next)) }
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
                PulseGlassCard(
                    onClick = { selected = item },
                    modifier = Modifier.fillMaxWidth(),
                    contentPadding = PaddingValues(0.dp)
                ) {
                    Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        Text(item.title, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Text(
                            listOfNotNull(
                                item.category.takeIf { it.isNotBlank() },
                                item.size.takeIf { it.isNotBlank() },
                                "S ${item.seeders} · P ${item.leechers}"
                            ).joinToString(" · "),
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
                            "S ${current.seeders} · P ${current.leechers} · D ${current.downloads}"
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
