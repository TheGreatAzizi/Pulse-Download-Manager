package com.pulse.downloadmanager.ui

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import coil.compose.AsyncImage
import com.pulse.downloadmanager.R
import com.pulse.downloadmanager.engine.TorrentEngine
import com.pulse.downloadmanager.engine.YoutubeCookies
import com.pulse.downloadmanager.engine.YoutubeEngine
import com.yausername.youtubedl_android.mapper.VideoInfo
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

private data class YtFormatOption(val label: String, val selector: String, val audioOnly: Boolean)

private fun ytSize(bytes: Long): String {
    if (bytes <= 0) return ""
    val units = arrayOf("B", "KB", "MB", "GB")
    var value = bytes.toDouble()
    var unit = 0
    while (value >= 1024.0 && unit < units.size - 1) {
        value /= 1024.0
        unit++
    }
    return " · %.1f %s".format(value, units[unit])
}

private fun ytFormatOptions(info: VideoInfo): List<YtFormatOption> {
    val formats = info.formats.orEmpty()
    fun hasVideo(f: com.yausername.youtubedl_android.mapper.VideoFormat): Boolean =
        !f.vcodec.isNullOrBlank() && f.vcodec != "none"
    fun hasAudio(f: com.yausername.youtubedl_android.mapper.VideoFormat): Boolean =
        !f.acodec.isNullOrBlank() && f.acodec != "none"
    val out = ArrayList<YtFormatOption>()
    // Video-only streams, best mp4 per height, merged with best audio at download time.
    formats.filter { hasVideo(it) && !hasAudio(it) }
        .sortedWith(
            compareByDescending<com.yausername.youtubedl_android.mapper.VideoFormat> { it.height }
                .thenBy { if (it.ext == "mp4") 0 else 1 }
                .thenByDescending { it.tbr }
        )
        .groupBy { it.height }
        .entries.sortedByDescending { it.key }
        .forEach { (height, group) ->
            if (height <= 0) return@forEach
            val f = group.first()
            val size = ytSize(if (f.fileSize > 0) f.fileSize else f.fileSizeApproximate)
            // Fallbacks stay at the selected height. A final /best used to
            // silently download a lower resolution when YouTube hid this one.
            val selector = "${f.formatId}+bestaudio[ext=m4a]/${f.formatId}+bestaudio/" +
                "bestvideo[height=$height]+bestaudio[ext=m4a]/" +
                "bestvideo[height=$height]+bestaudio/best[height=$height]"
            out.add(YtFormatOption("${height}p · ${f.ext}$size", selector, false))
        }
    // Combined video+audio formats (usually up to 720p).
    formats.filter { hasVideo(it) && hasAudio(it) }
        .sortedWith(
            compareByDescending<com.yausername.youtubedl_android.mapper.VideoFormat> { it.height }
                .thenBy { if (it.ext == "mp4") 0 else 1 }
                .thenByDescending { it.tbr }
        )
        .groupBy { it.height }
        .entries.sortedByDescending { it.key }
        .forEach { (height, group) ->
            if (height <= 0) return@forEach
            val f = group.first()
            if (out.any { it.label.startsWith("${height}p") }) return@forEach
            val size = ytSize(if (f.fileSize > 0) f.fileSize else f.fileSizeApproximate)
            out.add(YtFormatOption("${height}p · ${f.ext}$size", f.formatId ?: return@forEach, false))
        }
    // Audio-only streams, best quality per container.
    formats.filter { hasAudio(it) && !hasVideo(it) }
        .sortedByDescending { it.abr }
        .groupBy { it.ext }
        .values
        .forEach { group ->
            val f = group.first()
            val size = ytSize(if (f.fileSize > 0) f.fileSize else f.fileSizeApproximate)
            out.add(YtFormatOption("Audio · ${f.ext} · ${f.abr}kbps$size", f.formatId ?: return@forEach, true))
        }
    return out
}

@Composable
fun YoutubeScreen() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var url by remember { mutableStateOf("") }
    var info by remember { mutableStateOf<VideoInfo?>(null) }
    var infoLoading by remember { mutableStateOf(false) }
    var infoError by remember { mutableStateOf<String?>(null) }
    var entries by remember { mutableStateOf<List<com.pulse.downloadmanager.engine.PlaylistEntry>>(emptyList()) }
    var selectedIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var selectedSelector by remember { mutableStateOf<String?>(null) }
    var selectedAudioOnly by remember { mutableStateOf(false) }
    val ready by YoutubeEngine.ready.collectAsState()
    val initError by YoutubeEngine.initError.collectAsState()
    val yt by YoutubeEngine.state.collectAsState()
    val ytUpdate by YoutubeEngine.updateState.collectAsState()
    var cookiesTick by remember { mutableStateOf(0) }
    val hasCookies = remember(cookiesTick) { YoutubeCookies.hasCookies(context) }
    val unavailableHint = stringResource(R.string.youtube_unavailable_hint)
    val loginLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        cookiesTick++
    }
    val cookiesImportLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            scope.launch {
                try {
                    val count = withContext(Dispatchers.IO) {
                        context.contentResolver.openInputStream(uri)?.use { input ->
                            YoutubeCookies.importFrom(context, input)
                        } ?: 0
                    }
                    Toast.makeText(
                        context,
                        context.getString(R.string.cookies_saved_count, count),
                        Toast.LENGTH_LONG
                    ).show()
                    cookiesTick++
                } catch (e: Exception) {
                    Toast.makeText(context, e.message ?: "Import failed", Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        PulseScreenHeader(title = stringResource(R.string.nav_video))
        PulseGlassCard(
            modifier = Modifier.fillMaxWidth(),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(14.dp)
        ) {
            OutlinedTextField(
                value = url,
                onValueChange = { url = it },
                label = { Text(stringResource(R.string.url_label)) },
                placeholder = { Text(stringResource(R.string.url_hint)) },
                singleLine = true,
                shape = androidx.compose.foundation.shape.RoundedCornerShape(16.dp),
                modifier = Modifier.fillMaxWidth()
            )
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                TextButton(onClick = {
                    loginLauncher.launch(Intent(context, LoginActivity::class.java))
                }) { Text(stringResource(R.string.youtube_sign_in)) }
                TextButton(onClick = {
                    cookiesImportLauncher.launch(arrayOf("text/plain", "text/*", "*/*"))
                }) { Text(stringResource(R.string.youtube_import_cookies)) }
                if (hasCookies) {
                    TextButton(onClick = {
                        YoutubeCookies.clear(context)
                        cookiesTick++
                    }) { Text(stringResource(R.string.youtube_clear_cookies)) }
                }
            }
            if (hasCookies) {
                Text(stringResource(R.string.youtube_cookies_on), style = MaterialTheme.typography.bodySmall)
            }
        }
        if (!ready) {
            Text(stringResource(R.string.youtube_preparing), style = MaterialTheme.typography.bodyMedium)
            if (!initError.isNullOrBlank()) {
                Text(initError ?: "", color = MaterialTheme.colorScheme.error)
            }
        }
        if (ytUpdate.updateAvailable) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    stringResource(R.string.ytdlp_update_available, ytUpdate.latestVersion ?: ""),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.weight(1f)
                )
                TextButton(
                    enabled = !ytUpdate.updating,
                    onClick = { YoutubeEngine.updateYtDlp() }
                ) { Text(stringResource(R.string.ytdlp_update_now)) }
            }
        }
        if (ytUpdate.updating) {
            LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
            Text(stringResource(R.string.ytdlp_updating), style = MaterialTheme.typography.bodySmall)
        } else if (!ytUpdate.message.isNullOrBlank() && ready) {
            Text(
                ytUpdate.message ?: "",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(
                enabled = ready && !infoLoading && url.trim().isNotBlank(),
                onClick = {
                    infoLoading = true
                    infoError = null
                    info = null
                    entries = emptyList()
                    selectedIds = emptySet()
                    selectedSelector = null
                    val target = url.trim()
                    scope.launch {
                        try {
                            if (YoutubeEngine.isPlaylistUrl(target)) {
                                val list = withContext(Dispatchers.IO) { YoutubeEngine.playlist(target) }
                                if (list.size > 1) {
                                    entries = list
                                    selectedIds = list.map { it.id }.toSet()
                                    selectedSelector = "bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=720]+bestaudio/best[height<=720]"
                                    selectedAudioOnly = false
                                } else {
                                    val single = withContext(Dispatchers.IO) { YoutubeEngine.info(target) }
                                    info = single
                                    val options = ytFormatOptions(single)
                                    options.firstOrNull()?.let {
                                        selectedSelector = it.selector
                                        selectedAudioOnly = it.audioOnly
                                    }
                                }
                            } else {
                                val single = withContext(Dispatchers.IO) { YoutubeEngine.info(target) }
                                info = single
                                val options = ytFormatOptions(single)
                                options.firstOrNull()?.let {
                                    selectedSelector = it.selector
                                    selectedAudioOnly = it.audioOnly
                                }
                            }
                        } catch (e: Exception) {
                            infoError = (e.message ?: e.javaClass.simpleName).take(400)
                        } finally {
                            infoLoading = false
                        }
                    }
                }
            ) { Text(stringResource(R.string.youtube_get_info)) }
        }
        if (infoLoading) {
            Text(stringResource(R.string.loading))
        }
        if (!infoError.isNullOrBlank()) {
            Text(infoError ?: "", color = MaterialTheme.colorScheme.error)
            val msg = infoError ?: ""
            if (msg.contains("unavailable", ignoreCase = true) ||
                msg.contains("Sign in to confirm", ignoreCase = true)
            ) {
                Text(
                    unavailableHint,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
        val current = info
        if (current != null) {
            PulseGlassCard(
                modifier = Modifier.fillMaxWidth(),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp)
            ) {
                Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    val thumb = current.thumbnail
                    if (!thumb.isNullOrBlank()) {
                        AsyncImage(
                            model = thumb,
                            contentDescription = null,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxWidth().height(180.dp)
                        )
                    }
                    Text(current.title ?: "", style = MaterialTheme.typography.titleMedium)
                    Text(
                        listOfNotNull(
                            current.uploader,
                            if (current.duration > 0) "${current.duration}s" else null
                        ).joinToString(" · "),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
        }
        val currentInfo = info
        if (currentInfo != null) {
            val options = ytFormatOptions(currentInfo)
            if (options.isNotEmpty()) {
                Text(stringResource(R.string.youtube_quality), style = MaterialTheme.typography.titleSmall)
                Column(
                    modifier = Modifier.fillMaxWidth().heightIn(max = 300.dp).verticalScroll(rememberScrollState())
                ) {
                    options.forEach { option ->
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            RadioButton(
                                selected = selectedSelector == option.selector && selectedAudioOnly == option.audioOnly,
                                onClick = {
                                    selectedSelector = option.selector
                                    selectedAudioOnly = option.audioOnly
                                }
                            )
                            Text(option.label, style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                }
            }
        }
        if (entries.isNotEmpty()) {
            Text(
                stringResource(R.string.youtube_playlist_count, entries.size),
                style = MaterialTheme.typography.titleSmall
            )
            Column(
                modifier = Modifier.fillMaxWidth().heightIn(max = 320.dp).verticalScroll(rememberScrollState())
            ) {
                entries.forEach { entry ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(
                            checked = entry.id in selectedIds,
                            onCheckedChange = { checked ->
                                selectedIds = if (checked) selectedIds + entry.id else selectedIds - entry.id
                            }
                        )
                        Column(modifier = Modifier.weight(1f)) {
                            Text(entry.title, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            if (entry.durationSec > 0) {
                                Text(
                                    "${entry.durationSec}s",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        }
                    }
                }
            }
            // A playlist has no single format list; offer the same quality
            // choices through fixed selectors.
            Text(stringResource(R.string.youtube_quality), style = MaterialTheme.typography.titleSmall)
            fun fixedQuality(height: Int): String =
                "bestvideo[height<=$height][ext=mp4]+bestaudio[ext=m4a]/" +
                    "bestvideo[height<=$height]+bestaudio/best[height<=$height]"
            val playlistOptions = listOf(
                YtFormatOption("1080p mp4", fixedQuality(1080), false),
                YtFormatOption("720p mp4", fixedQuality(720), false),
                YtFormatOption("480p mp4", fixedQuality(480), false),
                YtFormatOption("360p mp4", fixedQuality(360), false),
                YtFormatOption(stringResource(R.string.youtube_download_audio), "bestaudio/best", true)
            )
            playlistOptions.forEach { option ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    RadioButton(
                        selected = selectedSelector == option.selector,
                        onClick = {
                            selectedSelector = option.selector
                            selectedAudioOnly = option.audioOnly
                        }
                    )
                    Text(option.label, style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
        if (ready) {
            if (entries.isNotEmpty()) {
                Button(
                    enabled = !yt.running && selectedIds.isNotEmpty() && selectedSelector != null,
                    onClick = {
                        val chosen = entries.filter { it.id in selectedIds }.map { it.url }
                        YoutubeEngine.downloadPlaylist(chosen, selectedSelector ?: "best", selectedAudioOnly)
                    },
                    modifier = Modifier.fillMaxWidth()
                ) { Text(stringResource(R.string.youtube_download_playlist, selectedIds.size)) }
            } else {
                Button(
                    enabled = !yt.running && url.trim().isNotBlank() && selectedSelector != null,
                    onClick = {
                        YoutubeEngine.download(url.trim(), selectedSelector ?: "best", selectedAudioOnly)
                    },
                    modifier = Modifier.fillMaxWidth()
                ) { Text(stringResource(R.string.youtube_download_selected)) }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    enabled = !yt.running && url.trim().isNotBlank(),
                    onClick = { YoutubeEngine.download(url.trim(), audioOnly = false) }
                ) { Text(stringResource(R.string.youtube_download_video)) }
                Button(
                    enabled = !yt.running && url.trim().isNotBlank(),
                    onClick = { YoutubeEngine.download(url.trim(), audioOnly = true) }
                ) { Text(stringResource(R.string.youtube_download_audio)) }
            }
        } else {
            Text(stringResource(R.string.youtube_not_ready))
        }
        if (yt.running) {
            LinearProgressIndicator(
                progress = { yt.progress.coerceIn(0f, 1f) },
                modifier = Modifier.fillMaxWidth()
            )
            Text("${(yt.progress * 100).toInt()}%")
            if (yt.itemTotal > 0) {
                Text("${yt.itemIndex}/${yt.itemTotal}", style = MaterialTheme.typography.bodySmall)
            }
            TextButton(onClick = { YoutubeEngine.cancel() }) {
                Text(stringResource(R.string.youtube_cancel))
            }
        }
        if (!yt.error.isNullOrBlank()) {
            Text(yt.error ?: "", color = MaterialTheme.colorScheme.error)
            val msg = yt.error ?: ""
            if (msg.contains("unavailable", ignoreCase = true) ||
                msg.contains("Sign in to confirm", ignoreCase = true)
            ) {
                Text(
                    unavailableHint,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
        if (!yt.filePath.isNullOrBlank()) {
            Text(yt.filePath ?: "", style = MaterialTheme.typography.bodySmall)
            TextButton(onClick = { openPath(context, yt.filePath ?: "") }) {
                Text(stringResource(R.string.open_action))
            }
        }
    }
}

@Composable
fun TorrentScreen() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) { TorrentEngine.ensureStarted() }
    var magnet by remember { mutableStateOf("") }
    val torrents by TorrentEngine.torrents.collectAsState()
    val busy by TorrentEngine.busy.collectAsState()
    val error by TorrentEngine.error.collectAsState()

    val fileLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            scope.launch {
                try {
                    val bytes = withContext(Dispatchers.IO) {
                        context.contentResolver.openInputStream(uri)?.readBytes()
                    }
                    if (bytes != null) TorrentEngine.prepareTorrentBytes(bytes)
                } catch (e: Exception) {
                    Toast.makeText(context, e.message ?: "Torrent read failed", Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    Column(
        modifier = Modifier.fillMaxSize().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        PulseScreenHeader(title = stringResource(R.string.torrent_title))
        PulseGlassCard(
            modifier = Modifier.fillMaxWidth(),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(14.dp)
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                OutlinedTextField(
                    value = magnet,
                    onValueChange = { magnet = it },
                    label = { Text(stringResource(R.string.torrent_magnet_hint)) },
                    singleLine = true,
                    shape = androidx.compose.foundation.shape.RoundedCornerShape(16.dp),
                    modifier = Modifier.weight(1f)
                )
                Button(
                    enabled = magnet.trim().startsWith("magnet:?"),
                    onClick = {
                        TorrentEngine.prepareMagnet(magnet.trim())
                        magnet = ""
                    }
                ) { Text(stringResource(R.string.torrent_add_magnet)) }
            }
            TextButton(onClick = { fileLauncher.launch(arrayOf("*/*")) }) {
                Text(stringResource(R.string.torrent_add_file))
            }
        }
        if (busy) {
            Text(stringResource(R.string.torrent_fetching))
        }
        if (!error.isNullOrBlank()) {
            Text(error ?: "", color = MaterialTheme.colorScheme.error)
        }
        if (torrents.isEmpty() && !busy) {
            Text(stringResource(R.string.nothing_found), style = MaterialTheme.typography.bodyMedium)
        }
        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(torrents, key = { it.hash }) { torrent ->
                PulseGlassCard(
                    modifier = Modifier.fillMaxWidth(),
                    contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp)
                ) {
                    Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            torrent.name,
                            style = MaterialTheme.typography.titleSmall,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis
                        )
                        if (torrent.stateName == "fetching") {
                            Text(stringResource(R.string.torrent_fetching), style = MaterialTheme.typography.bodySmall)
                            LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                        } else {
                            Text(
                                "${fmtBytes(torrent.totalDone)} / ${fmtBytes(torrent.totalWanted)} · " +
                                    "${fmtBytes(torrent.downloadRate.toLong())}/s · " +
                                    stringResource(
                                        R.string.torrent_seeds_peers,
                                        torrent.seeds,
                                        torrent.peers
                                    ),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                            LinearProgressIndicator(
                                progress = { torrent.progress.coerceIn(0f, 1f) },
                                modifier = Modifier.fillMaxWidth()
                            )
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.End,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            if (!torrent.finished && torrent.stateName != "fetching") {
                                if (torrent.paused) {
                                    TextButton(onClick = { TorrentEngine.resume(torrent.hash) }) {
                                        Icon(Icons.Filled.PlayArrow, contentDescription = null)
                                        Text(stringResource(R.string.resume))
                                    }
                                } else {
                                    TextButton(onClick = { TorrentEngine.pause(torrent.hash) }) {
                                        Text(stringResource(R.string.pause))
                                    }
                                }
                            }
                            IconButton(onClick = { TorrentEngine.remove(torrent.hash) }) {
                                Icon(Icons.Filled.Delete, contentDescription = stringResource(R.string.delete))
                            }
                        }
                    }
                }
            }
        }
    }

    val pending by TorrentEngine.pending.collectAsState()
    val current = pending
    if (current != null) {
        var selected by remember(current.hash) { mutableStateOf(current.files.indices.toSet()) }
        AlertDialog(
            onDismissRequest = { TorrentEngine.cancelPending() },
            title = { Text(stringResource(R.string.torrent_select_files)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(current.name, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    LazyColumn(modifier = Modifier.heightIn(max = 320.dp)) {
                        itemsIndexed(current.files, key = { index, _ -> "$index" }) { index, file ->
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Checkbox(
                                    checked = index in selected,
                                    onCheckedChange = { checked ->
                                        selected = if (checked) selected + index else selected - index
                                    }
                                )
                                Column {
                                    Text(file.path, style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                    Text(
                                        fmtBytes(file.size.coerceAtLeast(0L)),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { TorrentEngine.confirmPending(selected) }) {
                    Text(stringResource(R.string.add_action))
                }
            },
            dismissButton = {
                TextButton(onClick = { TorrentEngine.cancelPending() }) {
                    Text(stringResource(R.string.cancel))
                }
            }
        )
    }
}

internal fun openPath(context: Context, path: String) {
    if (path.startsWith("content://")) {
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(Uri.parse(path), "*/*")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        try {
            context.startActivity(intent)
        } catch (_: Exception) {
        }
        return
    }
    val file = File(path)
    if (!file.exists()) return
    val uri = FileProvider.getUriForFile(context, context.packageName + ".fileprovider", file)
    val mime = android.webkit.MimeTypeMap.getSingleton()
        .getMimeTypeFromExtension(file.extension.lowercase()) ?: "*/*"
    val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, mime)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    try {
        context.startActivity(intent)
    } catch (_: Exception) {
        try {
            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(path)))
        } catch (_: Exception) {
        }
    }
}

internal fun fmtBytes(value: Long): String {
    var size = value.toDouble()
    val units = arrayOf("B", "KB", "MB", "GB", "TB")
    var unit = 0
    while (size >= 1024.0 && unit < units.size - 1) {
        size /= 1024.0
        unit++
    }
    val text = if (size >= 100 || unit == 0) size.toInt().toString()
    else if (size >= 10) String.format("%.1f", size)
    else String.format("%.2f", size)
    return "$text ${units[unit]}"
}
