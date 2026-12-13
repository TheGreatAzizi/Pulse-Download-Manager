package com.pulse.downloadmanager.ui

import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.pulse.downloadmanager.R
import com.pulse.downloadmanager.engine.FtpConnection
import com.pulse.downloadmanager.engine.FtpEngine
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
fun FtpScreen() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var host by remember { mutableStateOf("") }
    var port by remember { mutableStateOf("21") }
    var user by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var tls by remember { mutableStateOf(false) }
    var conn by remember { mutableStateOf<FtpConnection?>(null) }
    var path by remember { mutableStateOf("/") }
    var entries by remember { mutableStateOf<List<com.pulse.downloadmanager.engine.FtpEntry>>(emptyList()) }
    var loading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    fun load(connection: FtpConnection, target: String) {
        loading = true
        error = null
        scope.launch {
            try {
                entries = withContext(Dispatchers.IO) { FtpEngine.list(connection, target) }
                path = target
            } catch (e: Exception) {
                error = (e.message ?: e.javaClass.simpleName).take(300)
            } finally {
                loading = false
            }
        }
    }

    val uploadLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
        val active = conn ?: return@rememberLauncherForActivityResult
        if (uri != null) {
            var displayName = "upload.bin"
            var size = -1L
            try {
                context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        displayName = cursor.getString(0) ?: displayName
                        size = if (cursor.isNull(1)) -1L else cursor.getLong(1)
                    }
                }
            } catch (_: Exception) {
            }
            val remote = joinPath(path, displayName)
            FtpEngine.startUpload(active, remote, uri, displayName, size)
        }
    }

    Column(
        modifier = Modifier.fillMaxSize().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        PulseScreenHeader(title = stringResource(R.string.ftp_title))
        PulseGlassCard(
            modifier = Modifier.fillMaxWidth(),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(14.dp)
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = host,
                        onValueChange = { host = it },
                        label = { Text(stringResource(R.string.ftp_host)) },
                        singleLine = true,
                        shape = androidx.compose.foundation.shape.RoundedCornerShape(16.dp),
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = port,
                        onValueChange = { port = it.filter { c -> c.isDigit() } },
                        label = { Text(stringResource(R.string.ftp_port)) },
                        singleLine = true,
                        shape = androidx.compose.foundation.shape.RoundedCornerShape(16.dp),
                        modifier = Modifier.width(96.dp)
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = user,
                        onValueChange = { user = it },
                        label = { Text(stringResource(R.string.ftp_username)) },
                        singleLine = true,
                        shape = androidx.compose.foundation.shape.RoundedCornerShape(16.dp),
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = password,
                        onValueChange = { password = it },
                        label = { Text(stringResource(R.string.ftp_password)) },
                        singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        shape = androidx.compose.foundation.shape.RoundedCornerShape(16.dp),
                        modifier = Modifier.weight(1f)
                    )
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked = tls, onCheckedChange = { tls = it })
                    Text(stringResource(R.string.ftp_tls))
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        enabled = host.trim().isNotBlank() && !loading,
                        onClick = {
                            val connection = FtpConnection(
                                host = host.trim(),
                                port = port.toIntOrNull() ?: if (tls) 990 else 21,
                                user = user.trim().ifBlank { "anonymous" },
                                password = password,
                                tls = tls
                            )
                            conn = connection
                            load(connection, "/")
                        }
                    ) { Text(stringResource(R.string.ftp_connect)) }
                    if (conn != null) {
                        TextButton(onClick = {
                            conn = null
                            entries = emptyList()
                            path = "/"
                        }) { Text(stringResource(R.string.ftp_disconnect)) }
                    }
                }
            }
        }
        if (!error.isNullOrBlank()) {
            Text(error ?: "", color = MaterialTheme.colorScheme.error)
        }
        val active = conn
        if (active != null) {
            Text(path, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (path != "/") {
                    TextButton(onClick = { load(active, parentPath(path)) }) { Text("..") }
                }
                TextButton(onClick = { uploadLauncher.launch(arrayOf("*/*")) }) {
                    Text(stringResource(R.string.ftp_upload_file))
                }
            }
            if (loading) {
                Text(stringResource(R.string.loading))
            }
            LazyColumn(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                items(entries, key = { it.name }) { entry ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                if (entry.isDirectory) {
                                    load(active, joinPath(path, entry.name))
                                } else {
                                    FtpEngine.startDownload(active, joinPath(path, entry.name))
                                }
                            }
                            .padding(vertical = 10.dp, horizontal = 4.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                entry.name,
                                style = MaterialTheme.typography.bodyMedium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            if (!entry.isDirectory) {
                                Text(
                                    fmtBytes(entry.size.coerceAtLeast(0L)),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        }
                        if (!entry.isDirectory) {
                            Text(stringResource(R.string.download_chapter), color = MaterialTheme.colorScheme.primary)
                        }
                    }
                }
            }
        }
        Spacer(Modifier.height(4.dp))
    }
}

private fun joinPath(parent: String, name: String): String =
    if (parent.endsWith("/")) "$parent$name" else "$parent/$name"

private fun parentPath(path: String): String {
    val trimmed = path.trimEnd('/')
    val idx = trimmed.lastIndexOf('/')
    return if (idx <= 0) "/" else trimmed.substring(0, idx)
}
