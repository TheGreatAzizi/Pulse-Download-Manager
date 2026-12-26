package com.pulse.downloadmanager.engine

import android.content.Context
import android.net.Uri
import com.pulse.downloadmanager.model.Segment
import com.pulse.downloadmanager.model.TaskItem
import com.pulse.downloadmanager.model.TaskStatus
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.apache.commons.net.ftp.FTP
import org.apache.commons.net.ftp.FTPClient
import org.apache.commons.net.ftp.FTPSClient
import java.io.File
import java.io.IOException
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
    private val jobs = ConcurrentHashMap<String, Job>()
    private val cancelled = ConcurrentHashMap.newKeySet<String>()
    private val pendingResumes = ConcurrentHashMap.newKeySet<String>()
    private val jobLock = Any()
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
        startOrQueue(task.id)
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
        startOrQueue(task.id)
        return task
    }

    fun pause(id: String) {
        synchronized(jobLock) {
            val task = DownloadEngine.tasks.value.firstOrNull { it.id == id }
            if (task?.status == TaskStatus.COMPLETED) return
            pendingResumes.remove(id)
            cancelled.add(id)
            jobs[id]?.cancel()
        }
    }

    fun resume(id: String) {
        synchronized(jobLock) {
            val task = DownloadEngine.tasks.value.firstOrNull { it.id == id } ?: return
            if (task.status == TaskStatus.COMPLETED) return
            if (jobs.containsKey(id)) {
                // The cancelled job is still unwinding; restart once it releases its slot.
                pendingResumes.add(id)
                return
            }
            pendingResumes.remove(id)
            cancelled.remove(id)
            DownloadEngine.patchTask(id) {
                it.copy(status = TaskStatus.PREPARING, speed = 0L, error = null)
            }
            startOrQueueLocked(id)
        }
    }

    /** Starts a task that DownloadEngine already dequeued from its capacity queue. */
    fun startQueued(id: String) {
        synchronized(jobLock) {
            if (jobs.containsKey(id)) return
            if (cancelled.contains(id)) return
            val task = DownloadEngine.tasks.value.firstOrNull { it.id == id } ?: return
            if (task.status == TaskStatus.PAUSED ||
                task.status == TaskStatus.COMPLETED ||
                task.status == TaskStatus.ERROR
            ) {
                return
            }
            startOrQueueLocked(id)
        }
    }

    fun remove(id: String) {
        synchronized(jobLock) {
            pendingResumes.remove(id)
            val job = jobs[id]
            if (job != null) {
                cancelled.add(id)
                job.cancel()
            } else {
                cancelled.remove(id)
            }
        }
    }

    private fun startOrQueue(id: String) {
        synchronized(jobLock) {
            startOrQueueLocked(id)
        }
    }

    private fun startOrQueueLocked(id: String) {
        if (jobs.containsKey(id)) return
        if (cancelled.contains(id)) return
        val task = DownloadEngine.tasks.value.firstOrNull { it.id == id } ?: return
        if (task.status == TaskStatus.COMPLETED ||
            task.status == TaskStatus.PAUSED ||
            task.status == TaskStatus.ERROR
        ) {
            return
        }
        if (!DownloadEngine.reserveFtpSlot(id)) {
            DownloadEngine.queueForCapacity(id)
            return
        }
        val job = scope.launch(start = CoroutineStart.LAZY) {
            if (task.kind == "ftp-upload") runUpload(id) else runDownload(id)
        }
        jobs[id] = job
        job.invokeOnCompletion {
            jobs.remove(id, job)
            cancelled.remove(id)
            DownloadEngine.releaseFtpSlot(id)
            if (pendingResumes.remove(id) && DownloadEngine.tasks.value.any { it.id == id }) {
                resume(id)
            }
        }
        DownloadEngine.notifyActiveChanged()
        job.start()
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

    private suspend fun runDownload(id: String) {
        var client: FTPClient? = null
        try {
            val task = DownloadEngine.tasks.value.firstOrNull { it.id == id } ?: return
            DownloadEngine.patchTask(id) { it.copy(status = TaskStatus.DOWNLOADING, speed = 0L, error = null) }
            DownloadEngine.notifyActiveChanged()
            val conn = connOf(task)
            val knownSize = if (task.size > 0) task.size else probeSize(conn, task.ftpPath)
            val part = DownloadEngine.partFileFor(task, 0)
            part.parentFile?.mkdirs()
            var downloaded = if (part.exists()) part.length() else 0L
            if (knownSize > 0 && downloaded > knownSize) {
                // The remote file is smaller than our staged part; restart it.
                part.delete()
                downloaded = 0L
            }
            DownloadEngine.patchTask(id) { t ->
                t.copy(
                    size = if (knownSize > 0) knownSize else t.size,
                    downloaded = downloaded,
                    segments = listOf(
                        Segment(0L, if (knownSize > 0) knownSize - 1 else -1L, downloaded)
                    )
                )
            }
            var lastPatchBytes = downloaded
            var lastPatchDownloaded = downloaded
            var lastPatchTime = System.currentTimeMillis()
            if (knownSize <= 0 || downloaded < knownSize) {
                var ftp = connect(conn)
                client = ftp
                if (downloaded > 0) {
                    try {
                        ftp.setRestartOffset(downloaded)
                    } catch (_: Exception) {
                        part.delete()
                        downloaded = 0L
                        lastPatchBytes = 0L
                        lastPatchDownloaded = 0L
                        lastPatchTime = System.currentTimeMillis()
                    }
                }
                var input = ftp.retrieveFileStream(task.ftpPath)
                if (input == null && downloaded > 0) {
                    // Some servers reject REST; reconnect and restart from zero.
                    disconnectQuietly(ftp)
                    ftp = connect(conn)
                    client = ftp
                    part.delete()
                    downloaded = 0L
                    lastPatchBytes = 0L
                    lastPatchDownloaded = 0L
                    lastPatchTime = System.currentTimeMillis()
                    DownloadEngine.patchTask(id) { t ->
                        t.copy(
                            downloaded = 0L,
                            segments = listOf(
                                Segment(0L, if (knownSize > 0) knownSize - 1 else -1L, 0L)
                            )
                        )
                    }
                    input = ftp.retrieveFileStream(task.ftpPath)
                }
                val stream = input ?: throw IOException("FTP ${ftp.replyString.trim()}")
                val raf = RandomAccessFile(part, "rw")
                try {
                    raf.seek(downloaded)
                    stream.use { source ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            currentCoroutineContext().ensureActive()
                            if (cancelled.contains(id)) throw CancellationException("paused")
                            val n = source.read(buf)
                            if (n == -1) break
                            raf.write(buf, 0, n)
                            downloaded += n
                            DownloadEngine.throttle(n)
                            val now = System.currentTimeMillis()
                            if (downloaded - lastPatchDownloaded >= 256 * 1024 || now - lastPatchTime >= 500) {
                                val speed = if (now > lastPatchTime) {
                                    (downloaded - lastPatchBytes) * 1000L / (now - lastPatchTime)
                                } else {
                                    0L
                                }
                                lastPatchBytes = downloaded
                                lastPatchDownloaded = downloaded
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
                if (!ftp.completePendingCommand()) {
                    throw IOException("FTP transfer failed: ${ftp.replyString.trim()}")
                }
                if (knownSize > 0 && downloaded < knownSize) {
                    // Keep the partial file so a retry can resume from where it stopped.
                    throw IOException("FTP transfer incomplete ($downloaded/$knownSize bytes)")
                }
            }
            currentCoroutineContext().ensureActive()
            if (cancelled.contains(id)) throw CancellationException("paused")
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
                if (DownloadEngine.tasks.value.none { it.id == id }) {
                    // The task was removed while publishing; drop the published copy.
                    deletePublished(published, part.absolutePath)
                    part.delete()
                    return
                }
                if (published != part.absolutePath) part.delete()
                DownloadEngine.patchTask(id) { t ->
                    val finalDownloaded = if (t.size > 0) t.size else downloaded
                    val segs = t.segments.mapIndexed { idx, s ->
                        if (idx == 0) s.copy(downloaded = finalDownloaded) else s
                    }
                    t.copy(
                        status = TaskStatus.COMPLETED,
                        speed = 0L,
                        error = null,
                        downloaded = finalDownloaded,
                        segments = segs,
                        filePath = published,
                        completedAt = System.currentTimeMillis()
                    )
                }
                DownloadEngine.persistTasks()
            }
        } catch (e: CancellationException) {
            val task = DownloadEngine.tasks.value.firstOrNull { it.id == id }
            if (task != null) {
                val part = DownloadEngine.partFileFor(task, 0)
                val len = if (part.exists()) part.length() else task.downloaded
                DownloadEngine.patchTask(id) { t ->
                    val segs = t.segments.mapIndexed { idx, s ->
                        if (idx == 0) s.copy(downloaded = len) else s
                    }
                    t.copy(status = TaskStatus.PAUSED, speed = 0L, downloaded = len, segments = segs)
                }
                DownloadEngine.persistTasks()
            }
            throw e
        } catch (e: Exception) {
            if (cancelled.contains(id)) {
                val task = DownloadEngine.tasks.value.firstOrNull { it.id == id }
                if (task != null) {
                    DownloadEngine.patchTask(id) { it.copy(status = TaskStatus.PAUSED, speed = 0L) }
                    DownloadEngine.persistTasks()
                }
            } else {
                DownloadEngine.patchTask(id) {
                    it.copy(status = TaskStatus.ERROR, speed = 0L, error = shortError(e))
                }
                DownloadEngine.persistTasks()
            }
        } finally {
            client?.let { disconnectQuietly(it) }
        }
    }

    private suspend fun runUpload(id: String) {
        val context = appContext
        if (context == null) {
            DownloadEngine.patchTask(id) {
                it.copy(status = TaskStatus.ERROR, speed = 0L, error = "App context unavailable")
            }
            DownloadEngine.persistTasks()
            return
        }
        var client: FTPClient? = null
        var sent = 0L
        try {
            val task = DownloadEngine.tasks.value.firstOrNull { it.id == id } ?: return
            val uri = Uri.parse(task.localUri ?: throw IOException("Missing local file"))
            DownloadEngine.patchTask(id) {
                it.copy(status = TaskStatus.DOWNLOADING, speed = 0L, error = null, downloaded = 0L)
            }
            DownloadEngine.notifyActiveChanged()
            val raw = context.contentResolver.openInputStream(uri)
                ?: throw IOException("Cannot open local file")
            raw.use { input ->
                val ftp = connect(connOf(task))
                client = ftp
                val output = ftp.storeFileStream(task.ftpPath)
                    ?: throw IOException("FTP store failed: ${ftp.replyString.trim()}")
                var lastTime = System.currentTimeMillis()
                var lastBytes = 0L
                output.use { stream ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        currentCoroutineContext().ensureActive()
                        if (cancelled.contains(id)) throw CancellationException("paused")
                        val n = input.read(buf)
                        if (n == -1) break
                        stream.write(buf, 0, n)
                        sent += n
                        DownloadEngine.throttle(n)
                        val now = System.currentTimeMillis()
                        if (sent - lastBytes >= 256 * 1024 || now - lastTime >= 500) {
                            val speed = if (now > lastTime) {
                                (sent - lastBytes) * 1000L / (now - lastTime)
                            } else {
                                0L
                            }
                            lastBytes = sent
                            lastTime = now
                            DownloadEngine.patchTask(id) { t ->
                                t.copy(downloaded = sent, speed = speed)
                            }
                        }
                    }
                }
                if (!ftp.completePendingCommand()) {
                    if (cancelled.contains(id)) throw CancellationException("paused")
                    throw IOException("FTP store failed: ${ftp.replyString.trim()}")
                }
            }
            currentCoroutineContext().ensureActive()
            if (cancelled.contains(id)) throw CancellationException("paused")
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
            DownloadEngine.patchTask(id) { it.copy(status = TaskStatus.PAUSED, speed = 0L, downloaded = sent) }
            DownloadEngine.persistTasks()
            throw e
        } catch (e: Exception) {
            if (cancelled.contains(id)) {
                DownloadEngine.patchTask(id) { it.copy(status = TaskStatus.PAUSED, speed = 0L, downloaded = sent) }
            } else {
                DownloadEngine.patchTask(id) {
                    it.copy(status = TaskStatus.ERROR, speed = 0L, downloaded = sent, error = shortError(e))
                }
            }
            DownloadEngine.persistTasks()
        } finally {
            client?.let { disconnectQuietly(it) }
        }
    }

    private fun deletePublished(published: String, partPath: String) {
        if (published == partPath) return
        try {
            if (published.startsWith("content://")) {
                appContext?.contentResolver?.delete(Uri.parse(published), null, null)
            } else {
                File(published).delete()
            }
        } catch (_: Exception) {
        }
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
