package com.pulse.downloadmanager.ui

import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.pulse.downloadmanager.R
import com.pulse.downloadmanager.engine.PulseShare
import com.pulse.downloadmanager.engine.ShareTransfer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.Locale

private data class PendingShareFile(val uri: Uri, val name: String, val size: Long)

private fun formatShareBytes(value: Long): String {
    if (value < 1024) return "$value B"
    val units = arrayOf("KB", "MB", "GB", "TB")
    var v = value.toDouble()
    var unit = -1
    while (v >= 1024 && unit < units.lastIndex) {
        v /= 1024
        unit++
    }
    return String.format(Locale.US, "%.1f %s", v, units[unit])
}

private fun shareStatusLabel(status: String, direction: String): String = status

@Composable
fun ShareScreen() {
    val context = LocalContext.current
    val state by PulseShare.state.collectAsState()
    val scope = rememberCoroutineScope()
    var pending by remember { mutableStateOf<List<PendingShareFile>>(emptyList()) }
    var aliasDraft by remember { mutableStateOf(PulseShare.currentAlias()) }
    var manualIp by remember { mutableStateOf("") }
    var probing by remember { mutableStateOf(false) }

    val pickFiles = stringResource(R.string.share_pick_first)
    val deviceFound = stringResource(R.string.share_device_found)
    val deviceNotFound = stringResource(R.string.share_device_not_found)
    val openFailed = stringResource(R.string.share_open_failed)

    val fileLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenMultipleDocuments()
    ) { uris ->
        if (uris.isNotEmpty()) {
            val picked = uris.map { uri ->
                runCatching {
                    context.contentResolver.takePersistableUriPermission(
                        uri,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION
                    )
                }
                PendingShareFile(
                    uri = uri,
                    name = PulseShare.displayName(context, uri),
                    size = PulseShare.uriSize(context, uri)
                )
            }
            pending = (pending + picked).distinctBy { it.uri.toString() }
        }
    }

    LaunchedEffect(Unit) {
        PulseShare.discoverNow()
        while (true) {
            delay(4000)
            PulseShare.discoverNow()
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        PulseScreenHeader(
            title = stringResource(R.string.nav_share),
            subtitle = stringResource(R.string.share_subtitle)
        )

        PulseGlassCard(modifier = Modifier.fillMaxWidth()) {
            Text(
                stringResource(R.string.share_this_device),
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold
            )
            if (!state.running && !state.error.isNullOrBlank()) {
                Text(
                    state.error ?: "",
                    color = MaterialTheme.colorScheme.error,
                    style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.padding(top = 6.dp)
                )
            } else {
                Text(
                    stringResource(R.string.share_listening),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 6.dp)
                )
                if (state.ips.isNotEmpty()) {
                    Text(
                        state.ips.joinToString("  ·  "),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.padding(top = 2.dp)
                    )
                }
            }
            Row(
                modifier = Modifier.fillMaxWidth().padding(top = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                OutlinedTextField(
                    value = aliasDraft,
                    onValueChange = { aliasDraft = it },
                    label = { Text(stringResource(R.string.share_device_name)) },
                    singleLine = true,
                    shape = RoundedCornerShape(16.dp),
                    modifier = Modifier.weight(1f)
                )
                Button(
                    onClick = { PulseShare.setAlias(aliasDraft) },
                    shape = RoundedCornerShape(16.dp)
                ) { Text(stringResource(R.string.share_save)) }
            }
            if (state.fingerprint.isNotBlank()) {
                Text(
                    "ID: ${state.fingerprint.take(8)}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 6.dp)
                )
            }
        }

        PulseGlassCard(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    stringResource(R.string.share_files_to_send),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.weight(1f)
                )
                if (pending.isNotEmpty()) {
                    TextButton(onClick = { pending = emptyList() }) {
                        Text(stringResource(R.string.share_clear))
                    }
                }
            }
            Button(
                onClick = { fileLauncher.launch(arrayOf("*/*")) },
                modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                shape = RoundedCornerShape(16.dp)
            ) { Text(stringResource(R.string.share_choose_files)) }
            if (pending.isEmpty()) {
                Text(
                    stringResource(R.string.share_send_hint),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 8.dp)
                )
            } else {
                val total = pending.sumOf { it.size }
                Text(
                    "${pending.size} · ${formatShareBytes(total)}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 8.dp)
                )
                pending.forEach { file ->
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            file.name,
                            style = MaterialTheme.typography.bodyMedium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f)
                        )
                        Text(
                            formatShareBytes(file.size),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        TextButton(onClick = {
                            pending = pending.filter { it.uri != file.uri }
                        }) { Text(stringResource(R.string.share_remove)) }
                    }
                }
            }
        }

        PulseGlassCard(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    stringResource(R.string.share_nearby),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.weight(1f)
                )
                TextButton(onClick = { PulseShare.discoverNow() }) {
                    Text(stringResource(R.string.share_refresh))
                }
            }
            if (state.devices.isEmpty()) {
                Text(
                    stringResource(R.string.share_no_devices),
                    style = MaterialTheme.typography.titleSmall,
                    modifier = Modifier.padding(top = 8.dp)
                )
                Text(
                    stringResource(R.string.share_no_devices_hint),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 4.dp)
                )
            } else {
                state.devices.forEach { device ->
                    PulseGlassCard(
                        modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                        shape = RoundedCornerShape(20.dp),
                        onClick = {
                            if (pending.isEmpty()) {
                                Toast.makeText(context, pickFiles, Toast.LENGTH_SHORT).show()
                            } else {
                                val uris = pending.map { it.uri }
                                pending = emptyList()
                                scope.launch {
                                    try {
                                        PulseShare.sendFiles(device.id, uris)
                                    } catch (e: CancellationException) {
                                        // Cancellation is reflected in transfer state.
                                    } catch (e: Exception) {
                                        Toast.makeText(
                                            context,
                                            e.message ?: openFailed,
                                            Toast.LENGTH_LONG
                                        ).show()
                                    }
                                }
                            }
                        },
                        contentPadding = PaddingValues(12.dp)
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(
                                modifier = Modifier
                                    .size(44.dp)
                                    .clip(CircleShape)
                                    .background(MaterialTheme.colorScheme.primaryContainer),
                                contentAlignment = Alignment.Center
                            ) {
                                Text(
                                    device.alias.trim().firstOrNull()?.uppercase() ?: "?",
                                    style = MaterialTheme.typography.titleMedium,
                                    color = MaterialTheme.colorScheme.onPrimaryContainer,
                                    fontWeight = FontWeight.Bold
                                )
                            }
                            Column(
                                modifier = Modifier.padding(start = 12.dp).weight(1f)
                            ) {
                                Text(
                                    device.alias,
                                    style = MaterialTheme.typography.titleSmall,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                                Text(
                                    listOfNotNull(device.deviceModel, device.ip).joinToString(" · "),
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

            Row(
                modifier = Modifier.fillMaxWidth().padding(top = 14.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                OutlinedTextField(
                    value = manualIp,
                    onValueChange = { manualIp = it },
                    label = { Text(stringResource(R.string.share_manual_ip)) },
                    placeholder = { Text("192.168.1.20") },
                    singleLine = true,
                    shape = RoundedCornerShape(16.dp),
                    modifier = Modifier.weight(1f)
                )
                Button(
                    enabled = manualIp.isNotBlank() && !probing,
                    onClick = {
                        probing = true
                        val ip = manualIp
                        scope.launch {
                            val ok = try {
                                PulseShare.probeIp(ip)
                            } catch (e: Exception) {
                                false
                            }
                            probing = false
                            Toast.makeText(
                                context,
                                if (ok) deviceFound else deviceNotFound,
                                Toast.LENGTH_SHORT
                            ).show()
                            if (ok) manualIp = ""
                        }
                    },
                    shape = RoundedCornerShape(16.dp)
                ) { Text(stringResource(R.string.share_add)) }
            }
        }

        Text(
            stringResource(R.string.share_transfers),
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold
        )
        if (state.transfers.isEmpty()) {
            Text(
                stringResource(R.string.share_no_transfers),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        } else {
            state.transfers.forEach { transfer ->
                ShareTransferRow(
                    transfer = transfer,
                    onCancel = { PulseShare.cancelTransfer(transfer.id) },
                    onOpen = null
                )
            }
        }

        Text(
            stringResource(R.string.share_history),
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold
        )
        if (state.history.isEmpty()) {
            Text(
                stringResource(R.string.share_no_history),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        } else {
            state.history.forEach { item ->
                PulseGlassCard(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(20.dp),
                    onClick = item.localPath?.let { path ->
                        {
                            openPublishedFile(context, path, openFailed)
                        }
                    },
                    contentPadding = PaddingValues(12.dp)
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                item.fileNames.joinToString(", "),
                                style = MaterialTheme.typography.titleSmall,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            Text(
                                "${item.peerAlias} · ${formatShareBytes(item.totalSize)} · " +
                                    shareStatusText(item.status, item.direction),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            if (!item.error.isNullOrBlank()) {
                                Text(
                                    item.error ?: "",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.error,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                        }
                        if (item.localPath != null) {
                            Text(
                                stringResource(R.string.share_open),
                                color = MaterialTheme.colorScheme.primary,
                                style = MaterialTheme.typography.labelLarge
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun shareStatusText(status: String, direction: String): String {
    return when (status) {
        "preparing" -> stringResource(R.string.share_preparing)
        "waiting" -> stringResource(R.string.share_waiting)
        "transferring" -> stringResource(
            if (direction == "send") R.string.share_sending else R.string.share_receiving
        )
        "completed" -> stringResource(R.string.share_completed)
        "failed" -> stringResource(R.string.share_failed)
        "rejected" -> stringResource(R.string.share_rejected)
        "canceled" -> stringResource(R.string.share_canceled)
        else -> shareStatusLabel(status, direction)
    }
}

@Composable
private fun ShareTransferRow(
    transfer: ShareTransfer,
    onCancel: () -> Unit,
    onOpen: (() -> Unit)?
) {
    PulseGlassCard(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(20.dp),
        onClick = onOpen,
        contentPadding = PaddingValues(12.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                transfer.fileNames.joinToString(", "),
                style = MaterialTheme.typography.titleSmall,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )
            Text(
                "${formatShareBytes(transfer.doneBytes)} / ${formatShareBytes(transfer.totalSize)}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        LinearProgressIndicator(
            progress = { transfer.progress },
            modifier = Modifier.fillMaxWidth().padding(top = 8.dp)
        )
        Row(
            modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                "${transfer.peerAlias} · ${shareStatusText(transfer.status, transfer.direction)}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )
            TextButton(onClick = onCancel) {
                Text(stringResource(R.string.share_cancel))
            }
        }
    }
}

private fun openPublishedFile(context: android.content.Context, path: String, failureMessage: String) {
    try {
        val uri = Uri.parse(path)
        val type = context.contentResolver.getType(uri) ?: "application/octet-stream"
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, type)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        context.startActivity(intent)
    } catch (e: Exception) {
        Toast.makeText(context, failureMessage, Toast.LENGTH_LONG).show()
    }
}

/** Global prompt shown on every tab while a peer waits to send files. */
@Composable
fun ShareIncomingDialog() {
    val state by PulseShare.state.collectAsState()
    val incoming = state.incoming ?: return
    AlertDialog(
        onDismissRequest = { PulseShare.respond(incoming.promptId, false) },
        title = { Text(stringResource(R.string.share_incoming_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    stringResource(R.string.share_incoming_from, incoming.fromAlias)
                )
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 200.dp)
                        .verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    incoming.files.forEach { file ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text(
                                file.fileName,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f)
                            )
                            Text(
                                formatShareBytes(file.size),
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                }
                Text(
                    "${stringResource(R.string.share_total)}: ${formatShareBytes(incoming.totalSize)}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        },
        confirmButton = {
            TextButton(onClick = { PulseShare.respond(incoming.promptId, true) }) {
                Text(stringResource(R.string.share_accept))
            }
        },
        dismissButton = {
            TextButton(onClick = { PulseShare.respond(incoming.promptId, false) }) {
                Text(stringResource(R.string.share_reject))
            }
        }
    )
}
