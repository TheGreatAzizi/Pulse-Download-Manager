package com.pulse.downloadmanager.engine

import android.content.Context
import android.net.Uri
import com.pulse.downloadmanager.model.Segment
import com.pulse.downloadmanager.model.TaskItem
import com.pulse.downloadmanager.model.TaskStatus
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.apache.commons.net.ftp.FTP
import org.apache.commons.net.ftp.FTPClient
import org.apache.commons.net.ftp.FTPSClient
import java.io.File
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.io.RandomAccessFile
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

data class FtpConnection(
    val host: String,
    val port: Int,
    val user: String,
    val password: String,
    val tls: Boolean
)

data class FtpEntry(val name: String, val isDirectory: Boolean, val size: Long)

object FtpEngine {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val jobs = ConcurrentHashMap<String, kotlinx.coroutines.Job>()
    private val cancelled = ConcurrentHashMap.newKeySet<String>()
    @Volatile private var appContext: Context? = null

    fun init(context: Context) {
        appContext = context.applicationContext
    }

    suspend fun list(conn: FtpConnection, path: String): List<FtpEntry> = withContext(Dispatchers.IO) {
        val client = connect(conn)
        try {
            client.listFiles(path).map { f ->
                FtpEntry(name = f.name, isDirectory = f.isDirectory, size = if (f.isDirectory) -1L else f.size)
            }.filter { it.name != "." && it.name != ".." }
                .sortedWith(compareByDescending<FtpEntry> { it.isDirectory }.thenBy { it.name.lowercase() })
        } finally {
            disconnectQuietly(client)
        }
    }

    fun startDownload(conn: FtpConnection, remotePath: String): TaskItem {
        val fileName = remotePath.substringAfterLast("/").ifBlank { "download" }
        val task = TaskItem(
            id = UUID.randomUUID().toString(),
            url = "ftp://${conn.host}:${conn.port}$remotePath",
            kind = "ftp",
            ftpHost = conn.host,
            ftpPort = conn.port,
            ftpUser = conn.user,
            ftpPass = conn.password,
            ftpPath = remotePath,
            ftpTls = conn.tls,
            subFolder = "FTP/" + conn.host,
            fileName = fileName,
            connections = 1,
            status = TaskStatus.PREPARING,
            segments = listOf(Segment(0L, -1L))
        )
        DownloadEngine.registerTask(task)
        scope.launch {
            try {
                val size = probeSize(conn, remotePath)
                val part = DownloadEngine.partFileFor(task, 0)
                val already = if (part.exists()) part.length() else 0L
                DownloadEngine.patchTask(task.id) { t ->
                    t.copy(
                        size = size,
                        segments = listOf(Segment(0L, if (size > 0) size - 1 else -1L, already)),
                        downloaded = already
                    )
                }
                runDownload(task.id)
            } catch (e: Exception) {
                DownloadEngine.patchTask(task.id) {
                    it.copy(status = TaskStatus.ERROR, error = shortError(e))
                }
                DownloadEngine.persistTasks()
            }
        }
        return task
    }

    fun startUpload(conn: FtpConnection, remotePath: String, localUri: Uri, fileName: String, size: Long): TaskItem {
        val task = TaskItem(
            id = UUID.randomUUID().toString(),
            url = "ftp://${conn.host}:${conn.port}$remotePath",
            kind = "ftp-upload",
            ftpHost = conn.host,
            ftpPort = conn.port,
            ftpUser = conn.user,
            ftpPass = conn.password,
            ftpPath = remotePath,
            ftpTls = conn.tls,
            localUri = localUri.toString(),
            fileName = fileName,
            size = size,
            connections = 1,
            status = TaskStatus.QUEUED,
            segments = listOf(Segment(0L, if (size > 0) size - 1 else -1L))
        )
        DownloadEngine.registerTask(task)
        runUpload(task.id)
        return task
    }

    fun pause(id: String) {
        cancelled.add(id)
        jobs[id]?.cancel()
    }

    fun resume(id: String) {
        val task = DownloadEngine.tasks.value.firstOrNull { it.id == id } ?: return
        cancelled.remove(id)
        if (task.kind == "ftp-upload") runUpload(id) else runDownload(id)
    }

    private fun connOf(task: TaskItem) = FtpConnection(
        host = task.ftpHost,
        port = task.ftpPort,
        user = task.ftpUser,
        password = task.ftpPass,
        tls = task.ftpTls
    )

    private fun probeSize(conn: FtpConnection, remotePath: String): Long {
        val client = connect(conn)
        return try {
            val file = client.mlistFile(remotePath)
            if (file != null && !file.isDirectory) file.size else -1L
        } catch (_: Exception) {
            -1L
        } finally {
            disconnectQuietly(client)
        }
    }

    private fun runDownload(id: String) {
        if (jobs.containsKey(id)) return
        val job = scope.launch {
            var client: FTPClient? = null
            try {
                val task = DownloadEngine.tasks.value.firstOrNull { it.id == id } ?: return@launch
                DownloadEngine.patchTask(id) { it.copy(status = TaskStatus.DOWNLOADING, error = null) }
                val conn = connOf(task)
                val part = DownloadEngine.partFileFor(task, 0)
                part.parentFile?.mkdirs()
                var downloaded = if (part.exists()) part.length() else 0L
                client = connect(conn)
                if (downloaded > 0 && task.size > 0) {
                    try {
                        client!!.setRestartOffset(downloaded)
                    } catch (_: Exception) {
                        part.delete()
                        downloaded = 0L
                    }
                }
                val input = client!!.retrieveFileStream(task.ftpPath)
                    ?: throw IOException("FTP ${client!!.replyString.trim()}")
                val raf = RandomAccessFile(part, "rw")
                var lastPatchBytes = downloaded
                var lastPatchTime = System.currentTimeMillis()
                try {
                    raf.seek(downloaded)
                    input.use { stream ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            currentCoroutineContext().ensureActive()
                            val n = stream.read(buf)
                            if (n == -1) break
                            raf.write(buf, 0, n)
                            downloaded += n
                            val now = System.currentTimeMillis()
                            if (downloaded - lastPatchBytes >= 256 * 1024 || now - lastPatchTime >= 500) {
                                val speed = if (now > lastPatchTime) {
                                    (downloaded - lastPatchBytes) * 1000L / (now - lastPatchTime)
                                } else 0L
                                lastPatchBytes = downloaded
                                lastPatchTime = now
                                DownloadEngine.patchTask(id) { t ->
                                    val segs = t.segments.mapIndexed { idx, s ->
                                        if (idx == 0) s.copy(downloaded = downloaded) else s
                                    }
                                    t.copy(downloaded = downloaded, speed = speed, segments = segs)
                                }
                            }
                        }
                    }
                } finally {
                    raf.close()
                }
                client!!.completePendingCommand()
                // Finalize: publish the part file to the save location.
                val current = DownloadEngine.tasks.value.firstOrNull { it.id == id }
                if (current != null) {
                    val ctx = appContext
                    val published = if (ctx == null) {
                        part.absolutePath
                    } else {
                        try {
                            Storage.publishFile(ctx, part, current.fileName, current.subFolder)
                        } catch (_: Exception) {
                            part.absolutePath
                        }
                    }
                    if (published != part.absolutePath) part.delete()
                    DownloadEngine.patchTask(id) { t ->
                        t.copy(
                            status = TaskStatus.COMPLETED,
                            speed = 0L,
                            error = null,
                            downloaded = if (t.size > 0) t.size else downloaded,
                            filePath = published,
                            completedAt = System.currentTimeMillis()
                        )
                    }
                }
                DownloadEngine.persistTasks()
            } catch (e: CancellationException) {
                val task = DownloadEngine.tasks.value.firstOrNull { it.id == id }
                DownloadEngine.patchTask(id) { it.copy(status = TaskStatus.PAUSED, speed = 0L) }
                if (task != null) {
                    val part = DownloadEngine.partFileFor(task, 0)
                    val len = if (part.exists()) part.length() else 0L
                    DownloadEngine.patchTask(id) { t ->
                        val segs = t.segments.mapIndexed { idx, s -> if (idx == 0) s.copy(downloaded = len) else s }
                        t.copy(downloaded = len, segments = segs)
                    }
                }
                DownloadEngine.persistTasks()
                throw e
            } catch (e: Exception) {
                DownloadEngine.patchTask(id) {
                    it.copy(status = TaskStatus.ERROR, speed = 0L, error = shortError(e))
                }
                DownloadEngine.persistTasks()
            } finally {
                client?.let { disconnectQuietly(it) }
                jobs.remove(id)
            }
        }
        jobs[id] = job
    }

    private fun runUpload(id: String) {
        if (jobs.containsKey(id)) return
        val context = appContext ?: return
        val job = scope.launch {
            var client: FTPClient? = null
            try {
                val task = DownloadEngine.tasks.value.firstOrNull { it.id == id } ?: return@launch
                val uri = Uri.parse(task.localUri ?: throw IOException("Missing local file"))
                DownloadEngine.patchTask(id) { it.copy(status = TaskStatus.DOWNLOADING, error = null) }
                val raw = context.contentResolver.openInputStream(uri)
                    ?: throw IOException("Cannot open local file")
                var sent = 0L
                var lastTime = System.currentTimeMillis()
                var lastBytes = 0L
                val counting = object : FilterInputStream(raw) {
                    override fun read(b: ByteArray, off: Int, len: Int): Int {
                        if (cancelled.contains(id)) throw IOException("paused")
                        val n = super.read(b, off, len)
                        if (n > 0) {
                            sent += n
                            val now = System.currentTimeMillis()
                            if (sent - lastBytes >= 256 * 1024 || now - lastTime >= 500) {
                                val speed = if (now > lastTime) (sent - lastBytes) * 1000L / (now - lastTime) else 0L
                                lastBytes = sent
                                lastTime = now
                                DownloadEngine.patchTask(id) { t -> t.copy(downloaded = sent, speed = speed) }
                            }
                        }
                        return n
                    }
                }
                client = connect(connOf(task))
                val ok = client!!.storeFile(task.ftpPath, counting)
                counting.close()
                if (!ok) {
                    if (cancelled.contains(id)) throw CancellationException("paused")
                    throw IOException("FTP store failed: ${client!!.replyString.trim()}")
                }
                DownloadEngine.patchTask(id) { t ->
                    t.copy(
                        status = TaskStatus.COMPLETED,
                        speed = 0L,
                        error = null,
                        downloaded = if (t.size > 0) t.size else sent,
                        completedAt = System.currentTimeMillis()
                    )
                }
                DownloadEngine.persistTasks()
            } catch (e: CancellationException) {
                DownloadEngine.patchTask(id) { it.copy(status = TaskStatus.PAUSED, speed = 0L) }
                DownloadEngine.persistTasks()
                throw e
            } catch (e: Exception) {
                if (cancelled.contains(id)) {
                    DownloadEngine.patchTask(id) { it.copy(status = TaskStatus.PAUSED, speed = 0L) }
                } else {
                    DownloadEngine.patchTask(id) {
                        it.copy(status = TaskStatus.ERROR, speed = 0L, error = shortError(e))
                    }
                }
                DownloadEngine.persistTasks()
            } finally {
                client?.let { disconnectQuietly(it) }
                jobs.remove(id)
                cancelled.remove(id)
            }
        }
        jobs[id] = job
    }

    private fun connect(conn: FtpConnection): FTPClient {
        val client: FTPClient = if (conn.tls) {
            FTPSClient(false).apply {
                connectTimeout = 30_000
            }
        } else {
            FTPClient().apply { connectTimeout = 30_000 }
        }
        client.connect(conn.host, conn.port)
        if (conn.tls) {
            val ftps = client as FTPSClient
            ftps.execAUTH("TLS")
            ftps.execPBSZ(0L)
            ftps.execPROT("P")
        }
        if (!client.login(conn.user, conn.password)) {
            val msg = client.replyString.trim()
            disconnectQuietly(client)
            throw IOException("FTP login failed: $msg")
        }
        client.enterLocalPassiveMode()
        client.setFileType(FTP.BINARY_FILE_TYPE)
        client.controlEncoding = "UTF-8"
        client.bufferSize = 64 * 1024
        return client
    }

    private fun disconnectQuietly(client: FTPClient) {
        try {
            if (client.isConnected) {
                client.disconnect()
            }
        } catch (_: Exception) {
        }
    }

    private fun uniqueFinalFile(parent: File, name: String): File {
        var candidate = File(parent, name)
        if (!candidate.exists()) return candidate
        val ext = name.substringAfterLast(".", "")
        val base = if (ext.isBlank()) name else name.dropLast(ext.length + 1)
        var n = 1
        while (true) {
            val next = if (ext.isBlank()) "$base ($n)" else "$base ($n).$ext"
            candidate = File(parent, next)
            if (!candidate.exists()) return candidate
            n++
        }
    }

    private fun shortError(e: Exception): String =
        (e.message ?: e.javaClass.simpleName).replace(Regex("\\s+"), " ").trim().take(300)
}
