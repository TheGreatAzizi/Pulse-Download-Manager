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
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import com.pulse.downloadmanager.R
import com.pulse.downloadmanager.engine.DownloadEngine
import com.pulse.downloadmanager.engine.Storage
import com.pulse.downloadmanager.model.TaskItem
import com.pulse.downloadmanager.model.TaskStatus
import java.io.File

private val PulseBlue = androidx.compose.ui.graphics.Color(0xFF2F5FD0)

@Composable
fun PulseTheme(dark: Boolean, content: @Composable () -> Unit) {
    val scheme = if (dark) {
        darkColorScheme(primary = PulseBlue)
    } else {
        lightColorScheme(primary = PulseBlue)
    }
    MaterialTheme(colorScheme = scheme, content = content)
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
                Box(modifier = Modifier.weight(1f)) {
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
                NavigationBar {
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
                Text(
                    stringResource(R.string.no_downloads),
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(top = 32.dp)
                )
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
        modifier = Modifier.fillMaxWidth()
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
    var connections by remember { mutableStateOf(Prefs.connections(context)) }
    var language by remember { mutableStateOf(Prefs.language(context)) }
    var locationTick by remember { mutableStateOf(0) }
    val locationLabel = remember(locationTick) { Storage.locationLabel(context) }
    val hasCustomTree = remember(locationTick) { Storage.hasCustomTree(context) }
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

    Column(modifier = Modifier.fillMaxSize().padding(16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = onBack) {
                Icon(Icons.Filled.ArrowBack, contentDescription = stringResource(R.string.cancel))
            }
            Text(stringResource(R.string.settings_title), style = MaterialTheme.typography.titleLarge)
        }
        Spacer(Modifier.height(16.dp))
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
        Spacer(Modifier.height(16.dp))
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
        Spacer(Modifier.height(16.dp))
        Text("${stringResource(R.string.default_connections)}: $connections", style = MaterialTheme.typography.titleSmall)
        Slider(
            value = connections.toFloat(),
            onValueChange = { value ->
                connections = value.toInt().coerceIn(1, 16)
                Prefs.setConnections(context, connections)
            },
            valueRange = 1f..16f,
            steps = 14
        )
        Spacer(Modifier.height(16.dp))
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
                }) {
                    Text(stringResource(R.string.reset_folder))
                }
            }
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
