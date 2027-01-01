package com.pulse.downloadmanager.ui

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.webkit.MimeTypeMap
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowBack
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Search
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
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.path
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import com.pulse.downloadmanager.R
import com.pulse.downloadmanager.engine.DownloadEngine
import com.pulse.downloadmanager.engine.PulseShare
import com.pulse.downloadmanager.engine.Storage
import com.pulse.downloadmanager.engine.Updater
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.pulse.downloadmanager.model.TaskItem
import com.pulse.downloadmanager.model.TaskStatus
import java.io.File

private val PulseBlue = Color(0xFF2F5FD0)
private val PulseViolet = Color(0xFF7B5CE6)

/** Kept for the few surfaces that cannot use the glass modifier directly. */
@Composable
fun pulseGlassColor(): Color {
    val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    return if (dark) Color.White.copy(alpha = 0.10f) else Color.White.copy(alpha = 0.58f)
}

@Composable
fun pulseGlassBorderColor(): Color {
    val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    return if (dark) Color.White.copy(alpha = 0.18f)
    else Color.White.copy(alpha = 0.80f)
}

private fun Context.findActivity(): Activity? {
    var current: Context? = this
    while (current is android.content.ContextWrapper) {
        if (current is Activity) return current
        current = current.baseContext
    }
    return current as? Activity
}

@Composable
fun PulseTheme(dark: Boolean, content: @Composable () -> Unit) {
    val scheme = if (dark) {
        darkColorScheme(
            primary = Color(0xFF8FB0FF),
            onPrimary = Color(0xFF06173F),
            primaryContainer = Color(0xFF1D3266),
            onPrimaryContainer = Color(0xFFDCE6FF),
            secondary = Color(0xFFB7A8FF),
            secondaryContainer = Color(0xFF2B2845),
            onSecondaryContainer = Color(0xFFDAD4FF),
            tertiary = Color(0xFF8FE7F7),
            background = Color(0xFF080C16),
            onBackground = Color(0xFFEDF0F8),
            surface = Color(0xFF111726),
            onSurface = Color(0xFFEDF0F8),
            surfaceVariant = Color(0xFF1B2130),
            onSurfaceVariant = Color(0xFFB2BACB),
            surfaceContainer = Color(0xFF171E2D),
            surfaceContainerHigh = Color(0xFF212A3D),
            surfaceContainerLow = Color(0xFF101623),
            outline = Color(0xFF4A5573),
            outlineVariant = Color(0xFF2E3852)
        )
    } else {
        lightColorScheme(
            primary = PulseBlue,
            onPrimary = Color(0xFFFFFFFF),
            primaryContainer = Color(0xFFDCE6FF),
            onPrimaryContainer = Color(0xFF0B2A6B),
            secondary = PulseViolet,
            secondaryContainer = Color(0xFFE9E2FF),
            onSecondaryContainer = Color(0xFF31235C),
            tertiary = Color(0xFF0E8FAE),
            background = Color(0xFFF2F5FD),
            onBackground = Color(0xFF141826),
            surface = Color(0xFFFFFFFF),
            onSurface = Color(0xFF141826),
            surfaceVariant = Color(0xFFEDEFF6),
            onSurfaceVariant = Color(0xFF5A6172),
            surfaceContainer = Color(0xFFEDEFF6),
            surfaceContainerHigh = Color(0xFFE2E6F0),
            surfaceContainerLow = Color(0xFFF0F1F7),
            outline = Color(0xFFC0C7D8),
            outlineVariant = Color(0xFFD6DAE6)
        )
    }
    MaterialTheme(colorScheme = scheme) {
        val view = androidx.compose.ui.platform.LocalView.current
        val activity = remember(view) { view.context.findActivity() }
        androidx.compose.runtime.SideEffect {
            val window = activity?.window ?: return@SideEffect
            val controller = androidx.core.view.WindowCompat.getInsetsController(window, view)
            controller.isAppearanceLightStatusBars = !dark
            controller.isAppearanceLightNavigationBars = !dark
        }
        Surface(
            color = MaterialTheme.colorScheme.background,
            contentColor = MaterialTheme.colorScheme.onBackground
        ) {
            Box(modifier = Modifier.fillMaxSize()) {
                PulseBackdrop()
                content()
            }
        }
    }
}

private enum class TaskFilter { ALL, ACTIVE, COMPLETED, FAILED }

data class SharedLink(
    val urls: String,
    /** Suggested file name from a browser download handoff, if any. */
    val fileName: String? = null,
    /** Referer / User-Agent to send with this download, if the sending
     * browser provided them. Applied to a single-link handoff only. */
    val referer: String? = null,
    val userAgent: String? = null,
    val nonce: Long = System.nanoTime()
)

@Composable
fun PulseRoot(sharedLink: SharedLink?) {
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
        var showAdd by remember { mutableStateOf(false) }
        var handoff by remember { mutableStateOf<SharedLink?>(null) }
        var initialUrl by remember { mutableStateOf(sharedLink?.urls ?: "") }
        var initialName by remember { mutableStateOf(sharedLink?.fileName ?: "") }
        var initialReferer by remember { mutableStateOf(sharedLink?.referer) }
        var initialUserAgent by remember { mutableStateOf(sharedLink?.userAgent) }
        var selectedId by remember { mutableStateOf<String?>(null) }
        var deleteId by remember { mutableStateOf<String?>(null) }

        // Android back should never drop the user out of the app while a
        // panel, the settings screen or another tab is still open.
        BackHandler(enabled = settingsOpen) { settingsOpen = false }
        BackHandler(enabled = !settingsOpen && section != "downloads") {
            section = "downloads"
        }

        // Re-open the add dialog when a new share intent arrives.
        LaunchedEffect(sharedLink) {
            val link = sharedLink ?: return@LaunchedEffect
            if (extractLinks(link.urls).size == 1) {
                showAdd = false
                handoff = link
                return@LaunchedEffect
            }
            handoff = null
            initialUrl = link.urls
            initialName = link.fileName ?: ""
            initialReferer = link.referer
            initialUserAgent = link.userAgent
            showAdd = true
        }

        // Automatic update check from GitHub (once a day), like desktop.
        val updateState by Updater.state.collectAsState()
        var updateDismissed by remember { mutableStateOf(false) }
        val rootScope = rememberCoroutineScope()
        LaunchedEffect(Unit) {
            // Pulse Share: start the LAN server + discovery once for the
            // whole app lifetime so incoming files can be accepted from any tab.
            PulseShare.start(context)
            if (Prefs.autoCheckUpdates(context)) {
                val last = Prefs.lastUpdateCheck(context)
                if (System.currentTimeMillis() - last > 24L * 60L * 60L * 1000L) {
                    Prefs.setLastUpdateCheck(context, System.currentTimeMillis())
                    Updater.check()
                }
            }
        }
        val updateInfo = updateState.info
        val updateDialogVisible =
            updateInfo != null && updateInfo.hasUpdate && !updateDismissed && updateInfo.assetUrl != null
        var supportPromptVisible by remember { mutableStateOf(false) }
        LaunchedEffect(Unit) {
            delay(2600)
            if (!Prefs.supportPromptSeen(context)) {
                supportPromptVisible = true
                Prefs.setSupportPromptSeen(context, true)
            }
        }
        if (updateDialogVisible) {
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
        if (supportPromptVisible && !updateDialogVisible) {
            AlertDialog(
                onDismissRequest = { supportPromptVisible = false },
                title = { Text(stringResource(R.string.support_prompt_title)) },
                text = { Text(stringResource(R.string.support_prompt_body)) },
                confirmButton = {
                    TextButton(onClick = {
                        supportPromptVisible = false
                        try {
                            context.startActivity(
                                Intent(
                                    Intent.ACTION_VIEW,
                                    android.net.Uri.parse("https://daramet.com/AziziWarmCorner")
                                )
                            )
                        } catch (_: Exception) {
                        }
                    }) { Text(stringResource(R.string.support_prompt_support)) }
                },
                dismissButton = {
                    TextButton(onClick = { supportPromptVisible = false }) {
                        Text(stringResource(R.string.support_prompt_dismiss))
                    }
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
                if (resumed && Prefs.clipboardWatch(context) && !settingsOpen) {
                    val txt = clipboard.getText()?.text.orEmpty()
                    val links = extractLinks(txt)
                    val key = links.joinToString("\n")
                    if (links.isNotEmpty() && key != lastClip) {
                        if (showAdd) {
                            // Links copied back to back are appended to the open dialog.
                            // Ignore stale clipboard content from before the dialog opened.
                            if (lastClip.isNotEmpty()) {
                                val existing = extractLinks(initialUrl)
                                initialUrl = (existing + links).distinct().joinToString("\n")
                            }
                            lastClip = key
                        } else {
                            lastClip = key
                            initialUrl = key
                            showAdd = true
                        }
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
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxSize()
                        .statusBarsPadding()
                ) {
                    when (section) {
                        "video" -> YoutubeScreen()
                        "torrents" -> TorrentScreen()
                        "ftp" -> FtpScreen()
                        "browse" -> BrowseScreen()
                        "share" -> ShareScreen()
                        else -> LibraryScreen(
                            tasks = tasks,
                            onAdd = {
                                showAdd = true
                                initialUrl = ""
                                initialName = ""
                                initialReferer = null
                                initialUserAgent = null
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
                PulseBottomBar(section = section, onSelect = { section = it })
            }
        }

        handoff?.let { link ->
            DownloadConfirmDialog(
                link = link,
                onDismiss = { handoff = null }
            )
        }

        if (showAdd) {
            AddDialog(
                initialUrl = initialUrl,
                initialName = initialName,
                defaultConnections = Prefs.connections(context),
                onDismiss = {
                    showAdd = false
                    initialUrl = ""
                    initialName = ""
                    initialReferer = null
                    initialUserAgent = null
                },
                onAdd = { links, name, connections ->
                    links.forEach { link ->
                        DownloadEngine.add(
                            link,
                            if (links.size == 1) name.ifBlank { null } else null,
                            connections,
                            referer = if (links.size == 1) initialReferer else null,
                            userAgent = if (links.size == 1) initialUserAgent else null
                        )
                    }
                    if (links.size > 1) {
                        Toast.makeText(
                            context,
                            context.getString(R.string.links_added, links.size),
                            Toast.LENGTH_SHORT
                        ).show()
                    }
                    showAdd = false
                    initialUrl = ""
                    initialName = ""
                    initialReferer = null
                    initialUserAgent = null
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

        // Incoming Pulse Share files: prompt on top of every screen.
        ShareIncomingDialog()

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

/** Exchange-arrows icon for Pulse Share (not in material-icons-core). */
private val ShareSwapIcon: ImageVector by lazy {
    ImageVector.Builder(
        name = "PulseShareSwap",
        defaultWidth = 24.dp,
        defaultHeight = 24.dp,
        viewportWidth = 24f,
        viewportHeight = 24f
    ).apply {
        path(fill = SolidColor(Color.Black)) {
            moveTo(6.99f, 11f)
            lineTo(3f, 15f)
            lineTo(6.99f, 19f)
            verticalLineToRelative(-3f)
            horizontalLineTo(14f)
            verticalLineToRelative(-2f)
            horizontalLineTo(6.99f)
            close()
            moveTo(21f, 9f)
            lineTo(17.01f, 5f)
            verticalLineToRelative(3f)
            horizontalLineTo(10f)
            verticalLineToRelative(2f)
            horizontalLineToRelative(7.01f)
            verticalLineToRelative(3f)
            close()
        }
    }.build()
}

private data class PulseNavItem(
    val id: String,
    val label: String,
    val icon: androidx.compose.ui.graphics.vector.ImageVector
)

@Composable
private fun PulseBottomBar(section: String, onSelect: (String) -> Unit) {
    val items = listOf(
        PulseNavItem("downloads", stringResource(R.string.nav_downloads), Icons.AutoMirrored.Filled.List),
        PulseNavItem("video", stringResource(R.string.nav_video), Icons.Filled.PlayArrow),
        PulseNavItem("torrents", stringResource(R.string.nav_torrents), Icons.Filled.Share),
        PulseNavItem("ftp", stringResource(R.string.nav_ftp), Icons.AutoMirrored.Filled.Send),
        PulseNavItem("browse", stringResource(R.string.nav_browse), Icons.Filled.Search),
        PulseNavItem("share", stringResource(R.string.nav_share), ShareSwapIcon)
    )
    val shape = RoundedCornerShape(28.dp)
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(horizontal = 12.dp, vertical = 8.dp)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .liquidGlass(shape, elevation = 22.dp)
                .glassSheen(shape)
                .padding(horizontal = 5.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(2.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            items.forEach { item ->
                val selected = section == item.id
                val pill by animateColorAsState(
                    targetValue = if (selected) MaterialTheme.colorScheme.primary.copy(alpha = 0.16f)
                    else Color.Transparent,
                    label = "nav-pill"
                )
                val tint by animateColorAsState(
                    targetValue = if (selected) MaterialTheme.colorScheme.primary
                    else MaterialTheme.colorScheme.onSurfaceVariant,
                    label = "nav-tint"
                )
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .clip(RoundedCornerShape(21.dp))
                        .background(pill)
                        .clickable { onSelect(item.id) }
                        .padding(vertical = 8.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(2.dp)
                ) {
                    Icon(
                        imageVector = item.icon,
                        contentDescription = item.label,
                        modifier = Modifier.size(21.dp),
                        tint = tint
                    )
                    Text(
                        text = item.label,
                        style = MaterialTheme.typography.labelSmall.copy(fontSize = 10.sp),
                        color = tint,
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                        maxLines = 1,
                        softWrap = false,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }
    }
}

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
    val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f

    Box(modifier = Modifier.fillMaxSize()) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = 16.dp)
        ) {
            PulseScreenHeader(
                title = "Pulse",
                subtitle = if (activeCount > 0) {
                    stringResource(R.string.header_speed, activeCount, formatBytes(totalSpeed))
                } else null,
                actions = {
                    PulseGlassIconButton(
                        onClick = onSettings,
                        icon = Icons.Filled.Settings,
                        contentDescription = stringResource(R.string.settings_title)
                    )
                }
            )
            Spacer(Modifier.height(6.dp))
            PulseFilterRow {
                PulseFilterChip(
                    label = stringResource(R.string.filter_all),
                    selected = filter == TaskFilter.ALL,
                    onClick = { filter = TaskFilter.ALL }
                )
                PulseFilterChip(
                    label = stringResource(R.string.filter_active),
                    selected = filter == TaskFilter.ACTIVE,
                    onClick = { filter = TaskFilter.ACTIVE }
                )
                PulseFilterChip(
                    label = stringResource(R.string.filter_completed),
                    selected = filter == TaskFilter.COMPLETED,
                    onClick = { filter = TaskFilter.COMPLETED }
                )
                PulseFilterChip(
                    label = stringResource(R.string.filter_failed),
                    selected = filter == TaskFilter.FAILED,
                    onClick = { filter = TaskFilter.FAILED }
                )
            }
            Spacer(Modifier.height(12.dp))
            if (filtered.isEmpty()) {
                Box(
                    modifier = Modifier.fillMaxSize().padding(bottom = 80.dp),
                    contentAlignment = Alignment.Center
                ) {
                    PulseGlassCard(
                        modifier = Modifier.fillMaxWidth(),
                        contentPadding = PaddingValues(horizontal = 24.dp, vertical = 30.dp)
                    ) {
                        Column(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(16.dp)
                        ) {
                            val palette = rememberPulseGlassPalette()
                            Box(
                                modifier = Modifier
                                    .size(78.dp)
                                    .clip(RoundedCornerShape(26.dp))
                                    .background(
                                        Brush.linearGradient(
                                            listOf(
                                                MaterialTheme.colorScheme.primary.copy(alpha = 0.20f),
                                                MaterialTheme.colorScheme.tertiary.copy(alpha = 0.16f)
                                            )
                                        )
                                    )
                                    .border(1.dp, palette.borderTop, RoundedCornerShape(26.dp)),
                                contentAlignment = Alignment.Center
                            ) {
                                Icon(
                                    Icons.AutoMirrored.Filled.List,
                                    contentDescription = null,
                                    modifier = Modifier.size(34.dp),
                                    tint = MaterialTheme.colorScheme.primary
                                )
                            }
                            Text(
                                stringResource(R.string.no_downloads),
                                style = MaterialTheme.typography.bodyLarge,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                textAlign = androidx.compose.ui.text.style.TextAlign.Center
                            )
                        }
                    }
                }
            } else {
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(bottom = 96.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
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

        val fabShape = CircleShape
        Box(
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(end = 18.dp, bottom = 18.dp)
                .size(62.dp)
                .shadow(
                    elevation = if (dark) 10.dp else 18.dp,
                    shape = fabShape,
                    clip = false,
                    ambientColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.55f),
                    spotColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.55f)
                )
                .clip(fabShape)
                .background(
                    Brush.linearGradient(
                        listOf(MaterialTheme.colorScheme.primary, MaterialTheme.colorScheme.secondary)
                    )
                )
                .border(1.dp, Color.White.copy(alpha = 0.45f), fabShape)
                .clickable(onClick = onAdd),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                Icons.Filled.Add,
                contentDescription = stringResource(R.string.add_title),
                tint = MaterialTheme.colorScheme.onPrimary,
                modifier = Modifier.size(28.dp)
            )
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
    val palette = rememberPulseGlassPalette()
    val badgeShape = RoundedCornerShape(14.dp)
    val statusColor = when (task.status) {
        TaskStatus.DOWNLOADING, TaskStatus.PREPARING, TaskStatus.QUEUED, TaskStatus.COMPLETED ->
            MaterialTheme.colorScheme.primary
        TaskStatus.ERROR -> MaterialTheme.colorScheme.error
        TaskStatus.PAUSED -> MaterialTheme.colorScheme.onSurfaceVariant
    }
    PulseGlassCard(
        modifier = Modifier.fillMaxWidth(),
        onClick = onDetails,
        contentPadding = PaddingValues(14.dp)
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Box(
                modifier = Modifier
                    .size(42.dp)
                    .clip(badgeShape)
                    .background(
                        Brush.linearGradient(
                            listOf(
                                MaterialTheme.colorScheme.primary.copy(alpha = 0.18f),
                                MaterialTheme.colorScheme.tertiary.copy(alpha = 0.14f)
                            )
                        )
                    )
                    .border(1.dp, palette.borderTop, badgeShape),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    Icons.AutoMirrored.Filled.List,
                    contentDescription = null,
                    modifier = Modifier.size(20.dp),
                    tint = MaterialTheme.colorScheme.primary
                )
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    task.fileName,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Text(
                    "${statusLabel(task.status)} · $sizeText$speedText",
                    style = MaterialTheme.typography.bodySmall,
                    color = statusColor
                )
            }
        }
        if (task.status == TaskStatus.ERROR && !task.error.isNullOrBlank()) {
            Spacer(Modifier.height(4.dp))
            Text(
                task.error ?: "",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
        }
        Spacer(Modifier.height(10.dp))
        val fraction = task.progressFraction
        if (fraction != null) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(7.dp)
                    .clip(RoundedCornerShape(50))
                    .background(palette.track)
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxHeight()
                        .fillMaxWidth(fraction.coerceIn(0f, 1f))
                        .clip(RoundedCornerShape(50))
                        .background(
                            Brush.horizontalGradient(
                                listOf(
                                    MaterialTheme.colorScheme.primary,
                                    MaterialTheme.colorScheme.secondary
                                )
                            )
                        )
                )
            }
        } else if (task.isActive) {
            LinearProgressIndicator(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(7.dp)
                    .clip(RoundedCornerShape(50)),
                color = MaterialTheme.colorScheme.primary,
                trackColor = palette.track
            )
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
                Icon(
                    Icons.Filled.Delete,
                    contentDescription = stringResource(R.string.delete),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant
                )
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
    initialName: String = "",
    defaultConnections: Int,
    onDismiss: () -> Unit,
    onAdd: (List<String>, String, Int) -> Unit
) {
    var url by remember(initialUrl) { mutableStateOf(initialUrl) }
    var name by remember(initialName) { mutableStateOf(initialName) }
    var connections by remember { mutableStateOf(defaultConnections.coerceIn(1, 16)) }
    var error by remember { mutableStateOf<String?>(null) }
    val invalidText = stringResource(R.string.invalid_url)
    val links = extractLinks(url)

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
                    maxLines = 4,
                    isError = error != null,
                    modifier = Modifier.fillMaxWidth()
                )
                if (links.size > 1) {
                    Text(
                        stringResource(R.string.links_detected, links.size),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.primary
                    )
                }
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
                val found = extractLinks(url)
                if (found.isEmpty()) {
                    error = invalidText
                } else {
                    onAdd(found, name.trim(), connections)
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
    BackHandler { onBack() }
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
    var autoOrganize by remember { mutableStateOf(Prefs.autoOrganize(context)) }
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
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .navigationBarsPadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        PulseScreenHeader(
            title = stringResource(R.string.settings_title),
            onBack = onBack
        )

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
            SettingsSwitch(stringResource(R.string.auto_organize), autoOrganize) { value ->
                autoOrganize = value
                Prefs.setAutoOrganize(context, value)
            }
            Text(
                stringResource(R.string.auto_organize_hint),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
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
            val ytUpdate by com.pulse.downloadmanager.engine.YoutubeEngine.updateState.collectAsState()
            val ytVersion by androidx.compose.runtime.produceState<String?>(
                initialValue = ytUpdate.currentVersion,
                key1 = ytUpdate.currentVersion
            ) {
                value = ytUpdate.currentVersion ?: kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                    com.pulse.downloadmanager.engine.YoutubeEngine.currentYtDlpVersion()
                }
            }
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
                    }) { Text(stringResource(R.string.download_update)) }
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
    PulseGlassCard(
        modifier = Modifier.fillMaxWidth(),
        contentPadding = PaddingValues(18.dp)
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(9.dp)
        ) {
            Box(
                modifier = Modifier
                    .size(9.dp)
                    .clip(CircleShape)
                    .background(
                        Brush.linearGradient(
                            listOf(
                                MaterialTheme.colorScheme.primary,
                                MaterialTheme.colorScheme.secondary
                            )
                        )
                    )
            )
            Text(
                title,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.primary
            )
        }
        Spacer(Modifier.height(10.dp))
        content()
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

private val donationWallets = listOf(
    "USDT · BEP20 (BNB Chain)" to "0x026aa48a8464424949e6AcAe52DE78DFb83203E4",
    "USDT · Polygon PoS" to "0x026aa48a8464424949e6AcAe52DE78DFb83203E4",
    "TON" to "UQD_LJ0950yxxtmbnRyktCIIspWJOHvXvTU9VPX4EwAm03qa",
    "TRX · Tron" to "TXFe5kA7k4nAzf5FPUhZsDsdarJx639Rj2"
)

@Composable
private fun AboutProjectScreen(onBack: () -> Unit) {
    BackHandler { onBack() }
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    Column(
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .navigationBarsPadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        PulseScreenHeader(
            title = stringResource(R.string.about_project),
            onBack = onBack
        )
        Column(
            modifier = Modifier.fillMaxWidth(),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Image(
                painter = painterResource(R.drawable.pulse_logo),
                contentDescription = "Pulse",
                modifier = Modifier.size(88.dp)
            )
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
        SettingsGroup(stringResource(R.string.about_donations)) {
            Text(
                stringResource(R.string.about_donations_hint),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            donationWallets.forEach { (label, address) ->
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f))
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(2.dp)
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            label,
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.weight(1f)
                        )
                        TextButton(onClick = {
                            clipboard.setText(AnnotatedString(address))
                            Toast.makeText(context, R.string.about_copied, Toast.LENGTH_SHORT).show()
                        }) {
                            Text(stringResource(R.string.about_copy))
                        }
                    }
                    Text(
                        address,
                        style = MaterialTheme.typography.bodySmall,
                        fontFamily = FontFamily.Monospace,
                        textAlign = TextAlign.Left
                    )
                }
            }
            TextButton(onClick = {
                try {
                    context.startActivity(
                        Intent(
                            Intent.ACTION_VIEW,
                            android.net.Uri.parse("https://daramet.com/AziziWarmCorner")
                        )
                    )
                } catch (_: Exception) {
                }
            }) {
                Text(stringResource(R.string.about_daramet))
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

internal fun formatBytes(value: Long): String {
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
