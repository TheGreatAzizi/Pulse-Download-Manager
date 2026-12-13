package com.pulse.downloadmanager.ui

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.webkit.MimeTypeMap
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowBack
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.List
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Send
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import com.pulse.downloadmanager.R
import com.pulse.downloadmanager.engine.DownloadEngine
import com.pulse.downloadmanager.engine.Storage
import com.pulse.downloadmanager.engine.Updater
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.pulse.downloadmanager.model.TaskItem
import com.pulse.downloadmanager.model.TaskStatus
import java.io.File

private val PulseBlue = androidx.compose.ui.graphics.Color(0xFF2F5FD0)

/** Translucent surface used for the liquid-glass look on cards and bars. */
@Composable
fun pulseGlassColor(): Color {
    val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    return if (dark) Color.White.copy(alpha = 0.07f) else Color.White.copy(alpha = 0.72f)
}

@Composable
fun pulseGlassBorderColor(): Color {
    val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    return if (dark) Color.White.copy(alpha = 0.14f)
    else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.10f)
}

fun Modifier.pulseGlass(shape: Shape, container: Color, border: Color): Modifier =
    this.background(container, shape).border(1.dp, border, shape)


@Composable
fun PulseTheme(dark: Boolean, content: @Composable () -> Unit) {
    val scheme = if (dark) {
        darkColorScheme(
            primary = PulseBlue,
            onPrimary = androidx.compose.ui.graphics.Color(0xFFFFFFFF),
            primaryContainer = androidx.compose.ui.graphics.Color(0xFF1D3266),
            onPrimaryContainer = androidx.compose.ui.graphics.Color(0xFFDCE6FF),
            secondaryContainer = androidx.compose.ui.graphics.Color(0xFF232B3D),
            onSecondaryContainer = androidx.compose.ui.graphics.Color(0xFFC6D2EA),
            background = androidx.compose.ui.graphics.Color(0xFF0E1118),
            onBackground = androidx.compose.ui.graphics.Color(0xFFE6EAF2),
            surface = androidx.compose.ui.graphics.Color(0xFF151923),
            onSurface = androidx.compose.ui.graphics.Color(0xFFE6EAF2),
            surfaceVariant = androidx.compose.ui.graphics.Color(0xFF1B2130),
            onSurfaceVariant = androidx.compose.ui.graphics.Color(0xFFA7B0C2),
            surfaceContainer = androidx.compose.ui.graphics.Color(0xFF1B2130),
            surfaceContainerHigh = androidx.compose.ui.graphics.Color(0xFF252C3D),
            surfaceContainerLow = androidx.compose.ui.graphics.Color(0xFF12161F),
            outline = androidx.compose.ui.graphics.Color(0xFF39415A),
            outlineVariant = androidx.compose.ui.graphics.Color(0xFF2B3247)
        )
    } else {
        lightColorScheme(
            primary = PulseBlue,
            onPrimary = androidx.compose.ui.graphics.Color(0xFFFFFFFF),
            primaryContainer = androidx.compose.ui.graphics.Color(0xFFDCE6FF),
            onPrimaryContainer = androidx.compose.ui.graphics.Color(0xFF0B2A6B),
            secondaryContainer = androidx.compose.ui.graphics.Color(0xFFE3E8F5),
            onSecondaryContainer = androidx.compose.ui.graphics.Color(0xFF2C3A5E),
            background = androidx.compose.ui.graphics.Color(0xFFF6F7FB),
            onBackground = androidx.compose.ui.graphics.Color(0xFF141826),
            surface = androidx.compose.ui.graphics.Color(0xFFFFFFFF),
            onSurface = androidx.compose.ui.graphics.Color(0xFF141826),
            surfaceVariant = androidx.compose.ui.graphics.Color(0xFFEDEFF6),
            onSurfaceVariant = androidx.compose.ui.graphics.Color(0xFF5A6172),
            surfaceContainer = androidx.compose.ui.graphics.Color(0xFFEDEFF6),
            surfaceContainerHigh = androidx.compose.ui.graphics.Color(0xFFE2E6F0),
            surfaceContainerLow = androidx.compose.ui.graphics.Color(0xFFF0F1F7),
            outline = androidx.compose.ui.graphics.Color(0xFFC0C7D8),
            outlineVariant = androidx.compose.ui.graphics.Color(0xFFD6DAE6)
        )
    }
    MaterialTheme(colorScheme = scheme) {
        Surface(color = MaterialTheme.colorScheme.background, contentColor = MaterialTheme.colorScheme.onBackground) {
            Box(modifier = Modifier.fillMaxSize()) {
                // Quiet ambient glow behind everything; the glass surfaces
                // pick it up, content stays solid and readable.
                val dark = scheme.background.luminance() < 0.5f
                Box(
                    modifier = Modifier.fillMaxSize().background(
                        Brush.radialGradient(
                            colors = listOf(
                                MaterialTheme.colorScheme.primary.copy(alpha = if (dark) 0.20f else 0.13f),
                                Color.Transparent
                            ),
                            center = Offset(0f, 0f),
                            radius = 1100f
                        )
                    )
                )
                Box(
                    modifier = Modifier.fillMaxSize().background(
                        Brush.radialGradient(
                            colors = listOf(
                                MaterialTheme.colorScheme.secondaryContainer.copy(alpha = if (dark) 0.55f else 0.8f),
                                Color.Transparent
                            ),
                            center = Offset(Float.POSITIVE_INFINITY, Float.POSITIVE_INFINITY),
                            radius = 1000f
                        )
                    )
                )
                content()
            }
        }
    }
}

private enum class TaskFilter { ALL, ACTIVE, COMPLETED, FAILED }

@Composable
fun PulseRoot(sharedUrl: String?) {
    val context = LocalContext.current
    var themePref by remember { mutableStateOf(Prefs.theme(context)) }
    val dark = when (themePref) {
        "dark" -> true
        "light" -> false
        else -> isSystemInDarkTheme()
    }
    PulseTheme(dark = dark) {
        val tasks by DownloadEngine.tasks.collectAsState()
        var section by remember { mutableStateOf("downloads") }
        var settingsOpen by remember { mutableStateOf(false) }
        var showAdd by remember { mutableStateOf(sharedUrl != null) }
        var initialUrl by remember { mutableStateOf(sharedUrl ?: "") }
        var selectedId by remember { mutableStateOf<String?>(null) }
        var deleteId by remember { mutableStateOf<String?>(null) }

        // Re-open the add dialog when a new share intent arrives.
        LaunchedEffect(sharedUrl) {
            if (sharedUrl != null) {
                initialUrl = sharedUrl
                showAdd = true
            }
        }

        // Automatic update check from GitHub (once a day), like desktop.
        val updateState by Updater.state.collectAsState()
        var updateDismissed by remember { mutableStateOf(false) }
        val rootScope = rememberCoroutineScope()
        LaunchedEffect(Unit) {
            if (Prefs.autoCheckUpdates(context)) {
                val last = Prefs.lastUpdateCheck(context)
                if (System.currentTimeMillis() - last > 24L * 60L * 60L * 1000L) {
                    Prefs.setLastUpdateCheck(context, System.currentTimeMillis())
                    Updater.check()
                }
            }
        }
        val updateInfo = updateState.info
        if (updateInfo != null && updateInfo.hasUpdate && !updateDismissed && updateInfo.assetUrl != null) {
            AlertDialog(
                onDismissRequest = { updateDismissed = true },
                title = { Text(stringResource(R.string.update_available)) },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("${updateInfo.releaseName} (${updateInfo.latest})")
                        if (updateInfo.notes.isNotBlank()) {
                            Text(
                                updateInfo.notes.take(500),
                                style = MaterialTheme.typography.bodySmall,
                                maxLines = 8,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                        if (updateState.downloading) {
                            LinearProgressIndicator(progress = { updateState.progress }, modifier = Modifier.fillMaxWidth())
                            Text(stringResource(R.string.update_downloading), style = MaterialTheme.typography.bodySmall)
                        }
                    }
                },
                confirmButton = {
                    if (updateState.downloadedPath != null) {
                        TextButton(onClick = {
                            if (!Updater.install(context)) Updater.openInstallPermissionSettings(context)
                            updateDismissed = true
                        }) { Text(stringResource(R.string.install_update)) }
                    } else {
                        TextButton(
                            enabled = !updateState.downloading,
                            onClick = { rootScope.launch { Updater.download(context) } }
                        ) { Text(stringResource(R.string.download_update)) }
                    }
                },
                dismissButton = {
                    TextButton(onClick = { updateDismissed = true }) { Text(stringResource(R.string.cancel)) }
                }
            )
        }

        // Clipboard watch (Settings → General), like desktop. Only while
        // the app is in the foreground: Android denies background reads and
        // polling there just spams the system log.
        val clipboard = LocalClipboardManager.current
        var lastClip by remember { mutableStateOf("") }
        var resumed by remember { mutableStateOf(true) }
        val lifecycleOwner = LocalLifecycleOwner.current
        DisposableEffect(lifecycleOwner) {
            val observer = LifecycleEventObserver { _, event ->
                resumed = event == Lifecycle.Event.ON_RESUME || event == Lifecycle.Event.ON_START
                if (event == Lifecycle.Event.ON_PAUSE || event == Lifecycle.Event.ON_STOP) resumed = false
            }
            lifecycleOwner.lifecycle.addObserver(observer)
            onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
        }
        LaunchedEffect(Unit) {
            while (true) {
                delay(3000)
                if (resumed && Prefs.clipboardWatch(context) && !showAdd && !settingsOpen) {
                    val txt = clipboard.getText()?.text?.trim().orEmpty()
                    val url = txt.substringBefore(' ').trim()
                    if ((url.startsWith("http://") || url.startsWith("https://")) && url != lastClip) {
                        lastClip = url
                        initialUrl = url
                        showAdd = true
                    }
                }
            }
        }

        if (settingsOpen) {
            SettingsScreen(
                themePref = themePref,
                onTheme = { value ->
                    Prefs.setTheme(context, value)
                    themePref = value
                },
                onLanguage = { code ->
                    Prefs.setLanguage(context, code)
                    (context as? Activity)?.recreate()
                },
                onBack = { settingsOpen = false }
            )
        } else {
            Column(modifier = Modifier.fillMaxSize()) {
                Box(modifier = Modifier.weight(1f).fillMaxSize().statusBarsPadding().background(MaterialTheme.colorScheme.background)) {
                    when (section) {
                        "video" -> YoutubeScreen()
                        "torrents" -> TorrentScreen()
                        "ftp" -> FtpScreen()
                        "browse" -> BrowseScreen()
                        else -> LibraryScreen(
                            tasks = tasks,
                            onAdd = {
                                showAdd = true
                                initialUrl = ""
                            },
                            onSettings = { settingsOpen = true },
                            onPause = { DownloadEngine.pause(it) },
                            onResume = { DownloadEngine.resume(it) },
                            onDelete = { deleteId = it },
                            onDetails = { selectedId = it },
                            onOpen = { task -> openFile(context, task) }
                        )
                    }
                }
                NavigationBar(containerColor = pulseGlassColor()) {
                    NavigationBarItem(
                        selected = section == "downloads",
                        onClick = { section = "downloads" },
                        icon = { Icon(Icons.Filled.List, contentDescription = null) },
                        label = { Text(stringResource(R.string.nav_downloads)) }
                    )
                    NavigationBarItem(
                        selected = section == "video",
                        onClick = { section = "video" },
                        icon = { Icon(Icons.Filled.PlayArrow, contentDescription = null) },
                        label = { Text(stringResource(R.string.nav_video)) }
                    )
                    NavigationBarItem(
                        selected = section == "torrents",
                        onClick = { section = "torrents" },
                        icon = { Icon(Icons.Filled.Share, contentDescription = null) },
                        label = { Text(stringResource(R.string.nav_torrents)) }
                    )
                    NavigationBarItem(
                        selected = section == "ftp",
                        onClick = { section = "ftp" },
                        icon = { Icon(Icons.Filled.Send, contentDescription = null) },
                        label = { Text(stringResource(R.string.nav_ftp)) }
                    )
                    NavigationBarItem(
                        selected = section == "browse",
                        onClick = { section = "browse" },
                        icon = { Icon(Icons.Filled.Search, contentDescription = null) },
                        label = { Text(stringResource(R.string.nav_browse)) }
                    )
                }
            }
        }

        if (showAdd) {
            AddDialog(
                initialUrl = initialUrl,
                defaultConnections = Prefs.connections(context),
                onDismiss = {
                    showAdd = false
                    initialUrl = ""
                },
                onAdd = { url, name, connections ->
                    DownloadEngine.add(url, name.ifBlank { null }, connections)
                    showAdd = false
                    initialUrl = ""
                }
            )
        }

        val selected = tasks.firstOrNull { it.id == selectedId }
        if (selected != null) {
            DetailsDialog(
                task = selected,
                onDismiss = { selectedId = null },
                onPause = { DownloadEngine.pause(selected.id) },
                onResume = { DownloadEngine.resume(selected.id) },
                onOpen = { openFile(context, selected) },
                onDelete = {
                    deleteId = selected.id
                    selectedId = null
                }
            )
        }

        val deleting = tasks.firstOrNull { it.id == deleteId }
        if (deleting != null) {
            AlertDialog(
                onDismissRequest = { deleteId = null },
                title = { Text(stringResource(R.string.delete_confirm_title)) },
                text = { Text(stringResource(R.string.delete_confirm_message)) },
                confirmButton = {
                    TextButton(onClick = {
                        DownloadEngine.remove(deleting.id)
                        deleteId = null
                    }) { Text(stringResource(R.string.delete)) }
                },
                dismissButton = {
                    TextButton(onClick = { deleteId = null }) { Text(stringResource(R.string.cancel)) }
                }
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun LibraryScreen(
    tasks: List<TaskItem>,
    onAdd: () -> Unit,
    onSettings: () -> Unit,
    onPause: (String) -> Unit,
    onResume: (String) -> Unit,
    onDelete: (String) -> Unit,
    onDetails: (String) -> Unit,
    onOpen: (TaskItem) -> Unit
) {
    var filter by remember { mutableStateOf(TaskFilter.ALL) }
    val sorted = tasks.sortedByDescending { it.createdAt }
    val filtered = sorted.filter { task ->
        when (filter) {
            TaskFilter.ALL -> true
            TaskFilter.ACTIVE -> task.isActive
            TaskFilter.COMPLETED -> task.status == TaskStatus.COMPLETED
            TaskFilter.FAILED -> task.status == TaskStatus.ERROR
        }
    }
    val activeCount = tasks.count { it.isActive }
    val totalSpeed = tasks.filter { it.isActive }.sumOf { it.speed }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Pulse", fontWeight = FontWeight.Bold) },
                actions = {
                    IconButton(onClick = onSettings) {
                        Icon(Icons.Filled.Settings, contentDescription = stringResource(R.string.settings_title))
                    }
                }
            )
        },
        floatingActionButton = {
            FloatingActionButton(onClick = onAdd) {
                Icon(Icons.Filled.Add, contentDescription = stringResource(R.string.add_title))
            }
        }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(horizontal = 16.dp)
        ) {
            if (activeCount > 0) {
                Text(
                    stringResource(R.string.header_speed, activeCount, formatBytes(totalSpeed)),
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.primary
                )
                Spacer(Modifier.height(8.dp))
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(
                    selected = filter == TaskFilter.ALL,
                    onClick = { filter = TaskFilter.ALL },
                    label = { Text(stringResource(R.string.filter_all)) }
                )
                FilterChip(
                    selected = filter == TaskFilter.ACTIVE,
                    onClick = { filter = TaskFilter.ACTIVE },
                    label = { Text(stringResource(R.string.filter_active)) }
                )
                FilterChip(
                    selected = filter == TaskFilter.COMPLETED,
                    onClick = { filter = TaskFilter.COMPLETED },
                    label = { Text(stringResource(R.string.filter_completed)) }
                )
                FilterChip(
                    selected = filter == TaskFilter.FAILED,
                    onClick = { filter = TaskFilter.FAILED },
                    label = { Text(stringResource(R.string.filter_failed)) }
                )
            }
            Spacer(Modifier.height(8.dp))
            if (filtered.isEmpty()) {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(top = 72.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(16.dp)
                ) {
                    Box(
                        modifier = Modifier.size(88.dp).background(MaterialTheme.colorScheme.surfaceContainerHigh, CircleShape),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            Icons.Filled.List,
                            contentDescription = null,
                            modifier = Modifier.size(40.dp),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    Text(
                        stringResource(R.string.no_downloads),
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            } else {
                LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(filtered, key = { it.id }) { task ->
                        TaskCard(
                            task = task,
                            onPause = { onPause(task.id) },
                            onResume = { onResume(task.id) },
                            onDelete = { onDelete(task.id) },
                            onDetails = { onDetails(task.id) },
                            onOpen = { onOpen(task) }
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun TaskCard(
    task: TaskItem,
    onPause: () -> Unit,
    onResume: () -> Unit,
    onDelete: () -> Unit,
    onDetails: () -> Unit,
    onOpen: () -> Unit
) {
    val unknownSize = stringResource(R.string.size_unknown)
    val sizeText = if (task.size > 0) {
        "${formatBytes(task.downloaded)} / ${formatBytes(task.size)}"
    } else {
        "${formatBytes(task.downloaded)} · $unknownSize"
    }
    val speedText = if (task.speed > 0) " · ${formatBytes(task.speed)}/s" else ""
    Card(
        onClick = onDetails,
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = pulseGlassColor()),
        border = BorderStroke(1.dp, pulseGlassBorderColor()),
        elevation = CardDefaults.cardElevation(defaultElevation = 1.dp)
    ) {
        Column(modifier = Modifier.padding(12.dp)) {
            Text(
                task.fileName,
                style = MaterialTheme.typography.titleSmall,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Text(
                "${statusLabel(task.status)} · $sizeText$speedText",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            if (task.status == TaskStatus.ERROR && !task.error.isNullOrBlank()) {
                Text(
                    task.error ?: "",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
            }
            Spacer(Modifier.height(8.dp))
            val fraction = task.progressFraction
            if (fraction != null) {
                LinearProgressIndicator(
                    progress = { fraction },
                    modifier = Modifier.fillMaxWidth()
                )
            } else if (task.isActive) {
                LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
            }
            Spacer(Modifier.height(4.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically
            ) {
                when (task.status) {
                    TaskStatus.DOWNLOADING, TaskStatus.PREPARING, TaskStatus.QUEUED -> {
                        TextButton(onClick = onPause) {
                            Text(stringResource(R.string.pause))
                        }
                    }
                    TaskStatus.PAUSED -> {
                        TextButton(onClick = onResume) {
                            Icon(Icons.Filled.PlayArrow, contentDescription = null)
                            Text(stringResource(R.string.resume))
                        }
                    }
                    TaskStatus.ERROR -> {
                        TextButton(onClick = onResume) {
                            Icon(Icons.Filled.PlayArrow, contentDescription = null)
                            Text(stringResource(R.string.retry))
                        }
                    }
                    TaskStatus.COMPLETED -> {
                        TextButton(onClick = onOpen) { Text(stringResource(R.string.open_action)) }
                    }
                }
                IconButton(onClick = onDelete) {
                    Icon(Icons.Filled.Delete, contentDescription = stringResource(R.string.delete))
                }
            }
        }
    }
}

@Composable
private fun statusLabel(status: TaskStatus): String = when (status) {
    TaskStatus.QUEUED -> stringResource(R.string.status_queued)
    TaskStatus.PREPARING -> stringResource(R.string.status_preparing)
    TaskStatus.DOWNLOADING -> stringResource(R.string.status_downloading)
    TaskStatus.PAUSED -> stringResource(R.string.status_paused)
    TaskStatus.COMPLETED -> stringResource(R.string.status_completed)
    TaskStatus.ERROR -> stringResource(R.string.status_error)
}

@Composable
private fun AddDialog(
    initialUrl: String,
    defaultConnections: Int,
    onDismiss: () -> Unit,
    onAdd: (String, String, Int) -> Unit
) {
    var url by remember { mutableStateOf(initialUrl) }
    var name by remember { mutableStateOf("") }
    var connections by remember { mutableStateOf(defaultConnections.coerceIn(1, 16)) }
    var error by remember { mutableStateOf<String?>(null) }
    val invalidText = stringResource(R.string.invalid_url)

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.add_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedTextField(
                    value = url,
                    onValueChange = {
                        url = it
                        error = null
                    },
                    label = { Text(stringResource(R.string.url_label)) },
                    placeholder = { Text(stringResource(R.string.url_hint)) },
                    singleLine = true,
                    isError = error != null,
                    modifier = Modifier.fillMaxWidth()
                )
                if (error != null) {
                    Text(error ?: "", color = MaterialTheme.colorScheme.error)
                }
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    label = { Text(stringResource(R.string.file_name_label)) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                Column {
                    Text("${stringResource(R.string.connections_label)}: $connections")
                    Slider(
                        value = connections.toFloat(),
                        onValueChange = { connections = it.toInt().coerceIn(1, 16) },
                        valueRange = 1f..16f,
                        steps = 14
                    )
                }
            }
        },
        confirmButton = {
            TextButton(onClick = {
                val trimmed = url.trim()
                val first = trimmed.split(Regex("\\s+")).firstOrNull() ?: ""
                if (!first.startsWith("http://") && !first.startsWith("https://")) {
                    error = invalidText
                } else {
                    onAdd(first, name.trim(), connections)
                }
            }) { Text(stringResource(R.string.add_action)) }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) }
        }
    )
}

@Composable
private fun DetailsDialog(
    task: TaskItem,
    onDismiss: () -> Unit,
    onPause: () -> Unit,
    onResume: () -> Unit,
    onOpen: () -> Unit,
    onDelete: () -> Unit
) {
    val unknownSize = stringResource(R.string.size_unknown)
    val sizeText = if (task.size > 0) {
        "${formatBytes(task.downloaded)} / ${formatBytes(task.size)}"
    } else {
        "${formatBytes(task.downloaded)} · $unknownSize"
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(task.fileName, maxLines = 2, overflow = TextOverflow.Ellipsis) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(task.url, style = MaterialTheme.typography.bodySmall)
                Text("${statusLabel(task.status)} · $sizeText")
                if (task.speed > 0) {
                    Text("${formatBytes(task.speed)}/s · ×${task.connections}")
                }
                if (task.status == TaskStatus.ERROR && !task.error.isNullOrBlank()) {
                    Text(task.error ?: "", color = MaterialTheme.colorScheme.error)
                }
                if (task.status == TaskStatus.COMPLETED && !task.filePath.isNullOrBlank()) {
                    Text(task.filePath ?: "", style = MaterialTheme.typography.bodySmall)
                }
            }
        },
        confirmButton = {
            Row {
                when (task.status) {
                    TaskStatus.DOWNLOADING, TaskStatus.PREPARING, TaskStatus.QUEUED -> {
                        TextButton(onClick = onPause) { Text(stringResource(R.string.pause)) }
                    }
                    TaskStatus.PAUSED -> {
                        TextButton(onClick = onResume) { Text(stringResource(R.string.resume)) }
                    }
                    TaskStatus.ERROR -> {
                        TextButton(onClick = onResume) { Text(stringResource(R.string.retry)) }
                    }
                    TaskStatus.COMPLETED -> {
                        TextButton(onClick = onOpen) { Text(stringResource(R.string.open_action)) }
                    }
                }
                TextButton(onClick = onDelete) { Text(stringResource(R.string.delete)) }
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) }
        }
    )
}

@Composable
private fun SettingsScreen(
    themePref: String,
    onTheme: (String) -> Unit,
    onLanguage: (String) -> Unit,
    onBack: () -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val tasks by DownloadEngine.tasks.collectAsState()
    var connections by remember { mutableStateOf(Prefs.connections(context)) }
    var maxConcurrent by remember { mutableStateOf(Prefs.maxConcurrent(context)) }
    var speedIndex by remember {
        mutableStateOf(
            listOf(0, 128, 256, 512, 1024, 2048, 5120, 10240, 25600)
                .indexOf(Prefs.speedLimitKBs(context)).takeIf { it >= 0 } ?: 0
        )
    }
    var language by remember { mutableStateOf(Prefs.language(context)) }
    var notifyComplete by remember { mutableStateOf(Prefs.notifyOnComplete(context)) }
    var focus by remember { mutableStateOf(Prefs.focusMode(context)) }
    var autoResume by remember { mutableStateOf(Prefs.autoResume(context)) }
    var clipboardWatch by remember { mutableStateOf(Prefs.clipboardWatch(context)) }
    var autoUpdate by remember { mutableStateOf(Prefs.autoCheckUpdates(context)) }
    var proxy by remember { mutableStateOf(Prefs.proxy(context)) }
    var seedAfter by remember { mutableStateOf(Prefs.torrentSeedAfterComplete(context)) }
    var ytAutoCheck by remember { mutableStateOf(Prefs.ytDlpAutoCheck(context)) }
    var seedRatioTenths by remember { mutableStateOf(Prefs.torrentSeedRatioTenths(context)) }
    var locationTick by remember { mutableStateOf(0) }
    var showAbout by remember { mutableStateOf(false) }
    val locationLabel = remember(locationTick) { Storage.locationLabel(context) }
    val hasCustomTree = remember(locationTick) { Storage.hasCustomTree(context) }
    val updateState by Updater.state.collectAsState()
    val freeSpace = remember {
        try {
            val stat = android.os.StatFs(DownloadEngine.downloadDir(context).absolutePath)
            formatBytes(stat.availableBytes)
        } catch (_: Exception) {
            "—"
        }
    }
    val folderLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null) {
            try {
                context.contentResolver.takePersistableUriPermission(
                    uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                )
            } catch (_: Exception) {
            }
            Storage.setCustomTree(context, uri)
            locationTick++
        }
    }
    val systemLabel = stringResource(R.string.theme_system)
    if (showAbout) {
        AboutProjectScreen(onBack = { showAbout = false })
        return
    }
    val speedOptions = listOf(0, 128, 256, 512, 1024, 2048, 5120, 10240, 25600)

    Column(
        modifier = Modifier.fillMaxSize().statusBarsPadding().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = onBack) {
                Icon(Icons.Filled.ArrowBack, contentDescription = stringResource(R.string.cancel))
            }
            Text(stringResource(R.string.settings_title), style = MaterialTheme.typography.titleLarge)
        }

        // ---- General (desktop parity) ----
        SettingsGroup(stringResource(R.string.settings_general)) {
            Text(stringResource(R.string.save_location), style = MaterialTheme.typography.titleSmall)
            Text(locationLabel, style = MaterialTheme.typography.bodyMedium)
            Text(
                stringResource(R.string.folder_note),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(onClick = { folderLauncher.launch(null) }) {
                    Text(stringResource(R.string.change_folder))
                }
                if (hasCustomTree) {
                    TextButton(onClick = {
                        Storage.setCustomTree(context, null)
                        locationTick++
                    }) { Text(stringResource(R.string.reset_folder)) }
                }
            }
            SettingsSwitch(stringResource(R.string.auto_resume), autoResume) { value ->
                autoResume = value
                Prefs.setAutoResume(context, value)
            }
            SettingsSwitch(stringResource(R.string.notify_complete), notifyComplete) { value ->
                notifyComplete = value
                Prefs.setNotifyOnComplete(context, value)
            }
            SettingsSwitch(stringResource(R.string.focus_mode), focus) { value ->
                focus = value
                Prefs.setFocusMode(context, value)
            }
            SettingsSwitch(stringResource(R.string.clipboard_watch), clipboardWatch) { value ->
                clipboardWatch = value
                Prefs.setClipboardWatch(context, value)
            }
        }

        // ---- Speed ----
        SettingsGroup(stringResource(R.string.settings_speed)) {
            Text(
                "${stringResource(R.string.max_concurrent)}: " +
                    if (maxConcurrent == 0) stringResource(R.string.unlimited) else maxConcurrent.toString(),
                style = MaterialTheme.typography.titleSmall
            )
            Text(
                stringResource(R.string.max_concurrent_hint),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Slider(
                value = maxConcurrent.toFloat(),
                onValueChange = { value ->
                    maxConcurrent = value.toInt().coerceIn(0, 8)
                    DownloadEngine.setMaxConcurrent(maxConcurrent)
                },
                valueRange = 0f..8f,
                steps = 7
            )
            Text(
                "${stringResource(R.string.default_connections)}: $connections",
                style = MaterialTheme.typography.titleSmall
            )
            Slider(
                value = connections.toFloat(),
                onValueChange = { value ->
                    connections = value.toInt().coerceIn(1, 16)
                    Prefs.setConnections(context, connections)
                },
                valueRange = 1f..16f,
                steps = 14
            )
            val speedKBs = speedOptions[speedIndex]
            Text(
                "${stringResource(R.string.speed_limit)}: " +
                    if (speedKBs == 0) stringResource(R.string.unlimited) else "${formatBytes(speedKBs.toLong() * 1024)}/s",
                style = MaterialTheme.typography.titleSmall
            )
            Text(
                stringResource(R.string.speed_limit_hint),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Slider(
                value = speedIndex.toFloat(),
                onValueChange = { value ->
                    speedIndex = value.toInt().coerceIn(0, speedOptions.lastIndex)
                    DownloadEngine.setSpeedLimitKBs(speedOptions[speedIndex])
                },
                valueRange = 0f..speedOptions.lastIndex.toFloat(),
                steps = speedOptions.size - 2
            )
        }

        // ---- Proxy ----
        SettingsGroup(stringResource(R.string.settings_proxy)) {
            OutlinedTextField(
                value = proxy,
                onValueChange = { value ->
                    proxy = value
                    Prefs.setProxy(context, value)
                },
                label = { Text(stringResource(R.string.settings_proxy)) },
                placeholder = { Text(stringResource(R.string.proxy_hint)) },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true
            )
            Text(
                stringResource(R.string.proxy_restart_note),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }

        // ---- Appearance ----
        SettingsGroup(stringResource(R.string.settings_appearance)) {
            Text(stringResource(R.string.language), style = MaterialTheme.typography.titleSmall)
            val languages = listOf(
                "" to systemLabel,
                "en" to "English",
                "fa" to "فارسی",
                "ja" to "日本語",
                "ru" to "Русский"
            )
            languages.forEach { (code, label) ->
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    RadioButton(
                        selected = language == code,
                        onClick = {
                            language = code
                            onLanguage(code)
                        }
                    )
                    Text(label)
                }
            }
            Spacer(Modifier.height(8.dp))
            Text(stringResource(R.string.theme), style = MaterialTheme.typography.titleSmall)
            listOf(
                "system" to stringResource(R.string.theme_system),
                "light" to stringResource(R.string.theme_light),
                "dark" to stringResource(R.string.theme_dark)
            ).forEach { (code, label) ->
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    RadioButton(selected = themePref == code, onClick = { onTheme(code) })
                    Text(label)
                }
            }
        }

        // ---- Tools ----
        SettingsGroup(stringResource(R.string.settings_tools)) {
            SettingsSwitch(stringResource(R.string.torrent_seed_after), seedAfter) { value ->
                seedAfter = value
                Prefs.setTorrentSeedAfterComplete(context, value)
            }
            Text(
                "${stringResource(R.string.seed_ratio)}: " +
                    if (seedRatioTenths == 0) stringResource(R.string.seed_ratio_unlimited)
                    else "%.1f".format(seedRatioTenths / 10.0),
                style = MaterialTheme.typography.titleSmall
            )
            Slider(
                value = seedRatioTenths.toFloat(),
                onValueChange = { value ->
                    seedRatioTenths = value.toInt().coerceIn(0, 30)
                    Prefs.setTorrentSeedRatioTenths(context, seedRatioTenths)
                },
                valueRange = 0f..30f,
                steps = 29
            )
            val ytVersion = remember {
                try {
                    com.yausername.youtubedl_android.YoutubeDL.getInstance().version(context)
                } catch (_: Exception) {
                    null
                }
            }
            val ytUpdate by com.pulse.downloadmanager.engine.YoutubeEngine.updateState.collectAsState()
            Text(
                "${stringResource(R.string.ytdlp_current)}: ${ytUpdate.currentVersion ?: ytVersion ?: "—"}",
                style = MaterialTheme.typography.bodyMedium
            )
            SettingsSwitch(stringResource(R.string.ytdlp_autocheck), ytAutoCheck) { value ->
                ytAutoCheck = value
                Prefs.setYtDlpAutoCheck(context, value)
            }
            when {
                ytUpdate.updating -> {
                    LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                    Text(stringResource(R.string.ytdlp_updating), style = MaterialTheme.typography.bodySmall)
                }
                ytUpdate.checking -> Text(stringResource(R.string.loading), style = MaterialTheme.typography.bodySmall)
                ytUpdate.error != null -> Text(
                    ytUpdate.error ?: "",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error
                )
                ytUpdate.updateAvailable -> Text(
                    stringResource(R.string.ytdlp_update_available, ytUpdate.latestVersion ?: ""),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.primary
                )
                ytUpdate.message != null -> Text(
                    ytUpdate.message ?: "",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                ytUpdate.latestVersion != null -> Text(
                    stringResource(R.string.ytdlp_up_to_date),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(
                    enabled = !ytUpdate.checking && !ytUpdate.updating,
                    onClick = { scope.launch { com.pulse.downloadmanager.engine.YoutubeEngine.checkYtDlpUpdate() } }
                ) { Text(stringResource(R.string.ytdlp_check)) }
                Button(
                    enabled = !ytUpdate.updating && !ytUpdate.checking,
                    onClick = { com.pulse.downloadmanager.engine.YoutubeEngine.updateYtDlp() }
                ) { Text(stringResource(R.string.ytdlp_update_now)) }
            }
        }

        // ---- About + updates + diagnostics ----
        SettingsGroup(stringResource(R.string.settings_about)) {
            Text(
                "${stringResource(R.string.app_version)}: ${Updater.currentVersion()}",
                style = MaterialTheme.typography.bodyMedium
            )
            TextButton(onClick = { showAbout = true }) { Text(stringResource(R.string.about_project)) }
            SettingsSwitch(stringResource(R.string.auto_check_updates), autoUpdate) { value ->
                autoUpdate = value
                Prefs.setAutoCheckUpdates(context, value)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    enabled = !updateState.checking && !updateState.downloading,
                    onClick = { scope.launch { Updater.check(force = true) } }
                ) { Text(stringResource(R.string.check_updates)) }
            }
            UpdateStatusText(updateState)
            val info = updateState.info
            if (info != null && info.hasUpdate && info.assetUrl != null) {
                Text(
                    "${stringResource(R.string.update_available)}: ${info.latest}",
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.primary
                )
                if (updateState.downloading) {
                    LinearProgressIndicator(
                        progress = { updateState.progress },
                        modifier = Modifier.fillMaxWidth()
                    )
                    Text(stringResource(R.string.update_downloading), style = MaterialTheme.typography.bodySmall)
                } else if (updateState.downloadedPath != null) {
                    Button(onClick = {
                        if (!Updater.install(context)) Updater.openInstallPermissionSettings(context)
                    }) { Text(stringResource(R.string.install_update)) }
                } else {
                    Button(onClick = {
                        scope.launch { Updater.download(context) }
                    }) { Text(stringResource(R.string.update_downloading)) }
                }
            }
            Spacer(Modifier.height(4.dp))
            Text(stringResource(R.string.diagnostics), style = MaterialTheme.typography.titleSmall)
            Text(
                "${stringResource(R.string.tasks_count)}: ${tasks.size}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Text(
                "${stringResource(R.string.free_space)}: $freeSpace",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Text(
                "${stringResource(R.string.save_location)}: $locationLabel",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Text(
                stringResource(R.string.battery_hint),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}

@Composable
private fun SettingsGroup(title: String, content: @Composable () -> Unit) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = pulseGlassColor()),
        border = BorderStroke(1.dp, pulseGlassBorderColor()),
        elevation = CardDefaults.cardElevation(defaultElevation = 1.dp)
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(title, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.primary)
            content()
        }
    }
}

@Composable
private fun SettingsSwitch(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        Text(label, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
        Switch(checked = checked, onCheckedChange = onChange)
    }
}

@Composable
private fun UpdateStatusText(state: com.pulse.downloadmanager.engine.UpdateState) {
    val info = state.info
    when {
        state.checking -> Text(stringResource(R.string.loading), style = MaterialTheme.typography.bodySmall)
        state.error != null -> Text(
            state.error ?: "",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.error
        )
        info != null && !info.hasUpdate -> Text(
            stringResource(R.string.update_latest),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        info != null -> Text(
            "${info.releaseName} (${info.latest})",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}

@Composable
private fun AboutProjectScreen(onBack: () -> Unit) {
    val context = LocalContext.current
    Column(
        modifier = Modifier.fillMaxSize().statusBarsPadding().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = onBack) {
                Icon(Icons.Filled.ArrowBack, contentDescription = stringResource(R.string.cancel))
            }
            Text(stringResource(R.string.about_project), style = MaterialTheme.typography.titleLarge)
        }
        Column(
            modifier = Modifier.fillMaxWidth(),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Box(
                modifier = Modifier.size(76.dp).background(MaterialTheme.colorScheme.primary, androidx.compose.foundation.shape.RoundedCornerShape(20.dp)),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    "P",
                    style = MaterialTheme.typography.headlineLarge,
                    color = MaterialTheme.colorScheme.onPrimary,
                    fontWeight = FontWeight.Bold
                )
            }
            Text("Pulse Download Manager", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
            Text(
                "${stringResource(R.string.app_version)} ${Updater.currentVersion()}",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Text(
                stringResource(R.string.about_tagline),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        SettingsGroup(stringResource(R.string.about_features)) {
            val features = listOf(
                stringResource(R.string.nav_downloads),
                stringResource(R.string.nav_video),
                stringResource(R.string.torrent_title),
                stringResource(R.string.ftp_title),
                stringResource(R.string.manhwa_title),
                stringResource(R.string.podcasts_title),
                stringResource(R.string.nyaa_title)
            )
            features.forEach { feature ->
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Box(
                        modifier = Modifier.size(8.dp).background(MaterialTheme.colorScheme.primary, CircleShape)
                    )
                    Text(feature, style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
        SettingsGroup(stringResource(R.string.about_project)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = {
                    try {
                        context.startActivity(
                            Intent(Intent.ACTION_VIEW, android.net.Uri.parse("https://github.com/TheGreatAzizi/Pulse-Download-Manager"))
                        )
                    } catch (_: Exception) {
                    }
                }) { Text(stringResource(R.string.about_github)) }
                OutlinedButton(onClick = {
                    try {
                        context.startActivity(
                            Intent(Intent.ACTION_VIEW, android.net.Uri.parse("https://github.com/TheGreatAzizi/Pulse-Download-Manager/releases"))
                        )
                    } catch (_: Exception) {
                    }
                }) { Text(stringResource(R.string.about_releases)) }
            }
            Text(
                stringResource(R.string.about_license),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}

private fun openFile(context: Context, task: TaskItem) {
    val path = task.filePath ?: return
    if (path.startsWith("content://")) {
        openPath(context, path)
        return
    }
    val file = File(path)
    if (!file.exists()) return
    val uri = FileProvider.getUriForFile(context, context.packageName + ".fileprovider", file)
    val mime = MimeTypeMap.getSingleton()
        .getMimeTypeFromExtension(file.extension.lowercase()) ?: "*/*"
    val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, mime)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    try {
        context.startActivity(intent)
    } catch (_: Exception) {
    }
}

private fun formatBytes(value: Long): String {
    var size = value.toDouble()
    val units = arrayOf("B", "KB", "MB", "GB", "TB")
    var unit = 0
    while (size >= 1024.0 && unit < units.size - 1) {
        size /= 1024.0
        unit++
    }
    val text = if (size >= 100 || unit == 0) {
        size.toInt().toString()
    } else if (size >= 10) {
        String.format("%.1f", size)
    } else {
        String.format("%.2f", size)
    }
    return "$text ${units[unit]}"
}
