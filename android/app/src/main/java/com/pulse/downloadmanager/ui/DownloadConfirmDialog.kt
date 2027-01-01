package com.pulse.downloadmanager.ui

import android.content.Intent
import android.os.Build
import android.os.StatFs
import android.view.WindowManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import com.pulse.downloadmanager.R
import com.pulse.downloadmanager.engine.DownloadEngine
import com.pulse.downloadmanager.engine.LinkInfo
import com.pulse.downloadmanager.engine.Storage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

private val ArcScheme = darkColorScheme(
    primary = Color(0xFFA98BFF), onPrimary = Color(0xFF1B0B45),
    surface = Color(0xFF1C1630), onSurface = Color(0xFFF1EDFF),
    onSurfaceVariant = Color(0xFFA9A0C6), surfaceVariant = Color(0xFF2A2245),
    outline = Color(0xFF463A6B), secondaryContainer = Color(0xFF352B57),
    onSecondaryContainer = Color(0xFFE6DEFF)
)
private val SoftWarning = Color(0xFFE5A9C8)
private val FieldShape = RoundedCornerShape(18.dp)
private val Ltr = TextStyle(textDirection = TextDirection.Ltr, fontSize = 14.sp)

@Composable
fun DownloadConfirmDialog(link: SharedLink, onDismiss: () -> Unit) {
    // key(link): a new handoff never inherits the previous one's edits or headers.
    key(link) {
        MaterialTheme(colorScheme = ArcScheme, typography = MaterialTheme.typography) {
            Dialog(
                onDismissRequest = onDismiss,
                properties = DialogProperties(usePlatformDefaultWidth = false, dismissOnClickOutside = false)
            ) { Sheet(link, onDismiss) }
        }
    }
}

@Composable
private fun Sheet(link: SharedLink, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val url = remember { extractLinks(link.urls).first() }

    val view = LocalView.current
    SideEffect {
        val window = (view.parent as? DialogWindowProvider)?.window ?: return@SideEffect
        window.setDimAmount(0.55f)
        if (Build.VERSION.SDK_INT >= 31) {
            window.addFlags(WindowManager.LayoutParams.FLAG_BLUR_BEHIND)
            window.attributes = window.attributes.apply { blurBehindRadius = 48 }
        }
    }

    var referer by remember { mutableStateOf(link.referer.orEmpty()) }
    var base by remember { mutableStateOf("") }
    var ext by remember { mutableStateOf("") }
    var nameEdited by remember { mutableStateOf(false) }
    var info by remember { mutableStateOf<LinkInfo?>(null) }
    var failed by remember { mutableStateOf(false) }
    var expanded by remember { mutableStateOf(false) }
    var multi by remember { mutableStateOf(true) }
    var advanced by remember { mutableStateOf(false) }
    var connections by remember { mutableStateOf(Prefs.connections(context).coerceIn(2, 16)) }
    var folderTick by remember { mutableStateOf(0) }

    fun setName(full: String) {
        val dot = full.lastIndexOf('.')
        val split = dot > 0 && full.length - dot <= 11
        base = if (split) full.substring(0, dot) else full
        ext = if (split) full.substring(dot + 1) else ""
    }
    LaunchedEffect(Unit) {
        setName(link.fileName ?: url.substringBefore('?').substringBefore('#').substringAfterLast('/'))
    }
    LaunchedEffect(referer) {
        info = null
        failed = false
        delay(500) // debounce typing
        try {
            val result = DownloadEngine.inspect(url, referer, link.userAgent)
            info = result
            if (link.fileName == null && !nameEdited) setName(result.fileName)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
        }
    }

    val folder = remember(folderTick) { Storage.locationLabel(context) }
    // Same volume the Settings screen reports.
    val space = remember(folderTick) {
        runCatching {
            val stat = StatFs(DownloadEngine.downloadDir(context).absolutePath)
            stat.availableBytes to stat.totalBytes
        }.getOrNull()
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null) {
            runCatching {
                context.contentResolver.takePersistableUriPermission(
                    uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                )
            }
            Storage.setCustomTree(context, uri)
            folderTick++
        }
    }

    fun submit(paused: Boolean) {
        val suffix = ext.trim().trimStart('.')
        val name = if (base.isBlank()) "" else if (suffix.isEmpty()) base.trim() else "${base.trim()}.$suffix"
        DownloadEngine.add(
            url,
            name.ifBlank { null }, // the engine sanitizes it again
            if (multi) connections else 1,
            referer = referer.ifBlank { null },
            userAgent = link.userAgent,
            startPaused = paused
        )
        onDismiss()
    }

    Surface(
        shape = RoundedCornerShape(28.dp),
        color = MaterialTheme.colorScheme.surface,
        modifier = Modifier.padding(16.dp).widthIn(max = 480.dp).fillMaxWidth().imePadding()
    ) {
        Column(Modifier.padding(20.dp)) {
            Text(stringResource(R.string.hd_title), fontSize = 24.sp, fontWeight = FontWeight.Bold)
            Column(
                Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                val resume = when {
                    info != null -> stringResource(if (info!!.resumable) R.string.hd_yes else R.string.hd_no)
                    failed -> stringResource(R.string.hd_failed)
                    else -> stringResource(R.string.hd_checking)
                }
                Column {
                    Label(stringResource(R.string.hd_link) + "  |  " + stringResource(R.string.hd_resume, resume),
                        if (failed || info?.resumable == false) SoftWarning else null)
                    Surface(
                        shape = FieldShape,
                        color = MaterialTheme.colorScheme.surfaceVariant,
                        modifier = Modifier.fillMaxWidth().clickable { expanded = !expanded }
                    ) {
                        Text(url, style = Ltr, maxLines = if (expanded) Int.MAX_VALUE else 1,
                            overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                            modifier = Modifier.padding(14.dp))
                    }
                    Row {
                        TextButton(onClick = { clipboard.setText(AnnotatedString(url)) }) {
                            Text(stringResource(R.string.hd_copy))
                        }
                        TextButton(onClick = {
                            val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, url)
                            context.startActivity(Intent.createChooser(send, null))
                        }) { Text(stringResource(R.string.hd_share)) }
                    }
                }
                if (link.referer != null) {
                    Field(stringResource(R.string.hd_page), referer, Modifier.fillMaxWidth()) { referer = it }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Field(stringResource(R.string.hd_name), base, Modifier.weight(1f)) { base = it; nameEdited = true }
                    Field(stringResource(R.string.hd_ext), ext, Modifier.width(92.dp)) { ext = it; nameEdited = true }
                }
                val size = info?.size ?: -1L
                Column {
                    Label(stringResource(R.string.hd_size))
                    Text(if (size >= 0) stringResource(R.string.hd_bytes, formatBytes(size), size)
                        else stringResource(if (info == null && !failed) R.string.hd_checking else R.string.hd_unknown))
                }
                space?.let { (free, total) ->
                    Column {
                        Label(stringResource(R.string.hd_storage))
                        val percent = String.format("%.1f", free * 100.0 / total.coerceAtLeast(1))
                        Text(stringResource(R.string.hd_space, formatBytes(free), formatBytes(total), percent))
                        if (size > free) Label(stringResource(R.string.hd_low), SoftWarning)
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Label(stringResource(R.string.hd_folder))
                        Text(folder)
                    }
                    TextButton(onClick = { picker.launch(null) }) { Text(stringResource(R.string.hd_change)) }
                }
                HorizontalDivider(color = MaterialTheme.colorScheme.outline)
                Toggle(stringResource(R.string.hd_multi), multi) { multi = it }
                Toggle(stringResource(R.string.hd_advanced), advanced) { advanced = it }
                if (advanced && multi) {
                    Column {
                        Label("${stringResource(R.string.connections_label)}: $connections")
                        Slider(connections.toFloat(), { connections = it.toInt() }, valueRange = 2f..16f, steps = 13)
                    }
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val pad = PaddingValues(horizontal = 8.dp)
                TextButton(onDismiss, Modifier.weight(1f), shape = CircleShape, contentPadding = pad) {
                    Text(stringResource(R.string.hd_cancel))
                }
                FilledTonalButton({ submit(true) }, Modifier.weight(1f), shape = CircleShape, contentPadding = pad) {
                    Text(stringResource(R.string.hd_add))
                }
                Button({ submit(false) }, Modifier.weight(1.4f), shape = CircleShape, contentPadding = pad) {
                    Text(stringResource(R.string.hd_start))
                }
            }
        }
    }
}

@Composable
private fun Label(text: String, color: Color? = null) {
    Text(text, fontSize = 12.sp, color = color ?: MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(bottom = 4.dp))
}

@Composable
private fun Field(label: String, value: String, modifier: Modifier, onChange: (String) -> Unit) {
    Column(modifier) {
        Label(label)
        OutlinedTextField(value, onChange, singleLine = true, textStyle = Ltr, shape = FieldShape,
            modifier = Modifier.fillMaxWidth())
    }
}

@Composable
private fun Toggle(text: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(text, Modifier.weight(1f))
        Switch(checked, onChange)
    }
}
