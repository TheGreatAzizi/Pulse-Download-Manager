package com.pulse.downloadmanager.engine

import android.content.Context
import android.content.Intent
import android.webkit.MimeTypeMap
import androidx.core.content.ContextCompat
import com.pulse.downloadmanager.model.Segment
import com.pulse.downloadmanager.model.TaskItem
import com.pulse.downloadmanager.model.TaskStatus
import com.pulse.downloadmanager.store.TaskStore
import com.pulse.downloadmanager.ui.Prefs
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Dispatcher
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.BufferedOutputStream
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.net.URL
import java.net.URLDecoder
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import kotlin.math.max

/**
 * Owns the download queue and the segmented HTTP engine.
 *
 * A task with a known size is split into one byte range per connection. Each
 * segment is written to its own `<name>.partN` file and the parts are merged
 * in order when every segment completes, so pausing keeps exact per-segment
 * progress and resuming continues with Range requests from those offsets.
 * Servers without range support and responses of unknown size fall back to a
 * single streaming segment.
 */
object DownloadEngine {
    private const val USER_AGENT = "Mozilla/5.0 (Android) Pulse Download Manager"
    private const val CHUNK = 64 * 1024
    private const val WRITE_BUFFER_BYTES = 256 * 1024

    private lateinit var appContext: Context
    private lateinit var store: TaskStore
    private lateinit var dir: File

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val client: OkHttpClient = OkHttpClient.Builder()
        .dispatcher(Dispatcher().apply {
            maxRequests = 128
            maxRequestsPerHost = 32
        })
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build()

    private val _tasks = kotlinx.coroutines.flow.MutableStateFlow<List<TaskItem>>(emptyList())
    val tasks: kotlinx.coroutines.flow.StateFlow<List<TaskItem>> = _tasks

    private val listLock = Any()
    private val capacityLock = Any()
    private val jobs = ConcurrentHashMap<String, Job>()
    private val customJobs = ConcurrentHashMap<String, Job>()
    private val ftpActive = ConcurrentHashMap.newKeySet<String>()
    private val customFetches = ConcurrentHashMap<String, suspend ((done: Int, total: Int) -> Unit) -> File>()
    private val customFolders = ConcurrentHashMap<String, String>()
    private val removing = ConcurrentHashMap.newKeySet<String>()
    private val exportingIds = ConcurrentHashMap.newKeySet<String>()
    private val segmentProgress = ConcurrentHashMap<String, Long>()

    private class SpeedMeter {
        var bytes: Long = 0L
        var timeMs: Long = 0L
        var speed: Long = 0L
    }

    private val speedMeters = ConcurrentHashMap<String, SpeedMeter>()
    @Volatile private var lastActiveCount = -1

    /** Desktop parity: at most this many tasks run at once (0 = unlimited). */
    @Volatile var maxConcurrent: Int = 3
        private set

    /** Global speed cap in bytes/sec (0 = unlimited). */
    @Volatile var speedLimitBytesPerSec: Long = 0L
        private set

    private val startQueue = java.util.ArrayDeque<String>()
    private val queuedIds = ConcurrentHashMap.newKeySet<String>()
    private val limitLock = Any()
    private var limitWindowStartMs = 0L
    private var limitWindowBytes = 0L

    fun setMaxConcurrent(value: Int) {
        maxConcurrent = value.coerceIn(0, 32)
        if (::appContext.isInitialized) Prefs.setMaxConcurrent(appContext, maxConcurrent)
        drainStartQueue()
    }

    fun setSpeedLimitKBs(value: Int) {
        val kb = value.coerceIn(0, 1024 * 1024)
        speedLimitBytesPerSec = kb.toLong() * 1024L
        if (::appContext.isInitialized) Prefs.setSpeedLimitKBs(appContext, kb)
    }

    fun init(context: Context) {
        if (::appContext.isInitialized) return
        appContext = context.applicationContext
        store = TaskStore(appContext)
        dir = Storage.stagingDir(appContext)
        val loaded = store.load()
        synchronized(listLock) {
            _tasks.value = loaded
        }
        loaded.filter { it.kind == "manhwa" }.forEach { bindManhwaMemory(it) }
        maxConcurrent = Prefs.maxConcurrent(appContext)
        speedLimitBytesPerSec = Prefs.speedLimitKBs(appContext).toLong() * 1024L
        if (Prefs.autoResume(appContext)) {
            val resumable = loaded.filter {
                it.status == TaskStatus.PAUSED || it.status == TaskStatus.QUEUED
            }.map { it.id }
            if (resumable.isNotEmpty()) {
                scope.launch {
                    resumable.forEach { resume(it) }
                }
            }
        }
    }

    fun context(): Context = appContext

    /** Staging area for parts and in-progress engine output. Finished files
     * are published to the user-visible save location by [Storage]. */
    fun downloadDir(context: Context = appContext): File = Storage.stagingDir(context)

    /**
     * [referer] / [userAgent] come from a browser download handoff (see
     * MainActivity). They are sanitized here as well as at the intent
     * boundary, stored on the task, and sent on the probe and on every
     * segment/resume request. Cookies are never accepted.
     */
    fun add(
        url: String,
        fileName: String?,
        connections: Int,
        subFolder: String = "",
        referer: String? = null,
        userAgent: String? = null,
        startPaused: Boolean = false
    ): TaskItem {
        val parsed = URL(url.trim())
        require(parsed.protocol == "http" || parsed.protocol == "https") { "Only HTTP(S) links are supported" }
        val cleanName = sanitizeFileName(fileName ?: "")
        val task = TaskItem(
            id = UUID.randomUUID().toString(),
            url = parsed.toString(),
            subFolder = sanitizeSubFolder(subFolder),
            fileName = cleanName.ifBlank { nameFromUrl(parsed) ?: "download" },
            connections = connections.coerceIn(1, 16),
            status = TaskStatus.PREPARING,
            referer = cleanHeader(referer, 2048)
                ?.takeIf { it.startsWith("http://", true) || it.startsWith("https://", true) },
            userAgent = cleanHeader(userAgent, 512)
        )
        synchronized(listLock) {
            _tasks.value = _tasks.value + task
        }
        persist()
        refreshService()
        scope.launch {
            try {
                val probe = probe(task.url, task.referer, task.userAgent)
                if (removing.contains(task.id)) return@launch
                val finalName = cleanName.ifBlank { probe.fileName }
                val segments = splitSegments(probe.size, probe.acceptRanges, task.connections)
                updateTask(task.id) { t ->
                    t.copy(
                        fileName = finalName,
                        size = probe.size,
                        etag = probe.etag,
                        lastModified = probe.lastModified,
                        resumable = probe.acceptRanges,
                        segments = segments,
                        status = if (startPaused) TaskStatus.PAUSED else TaskStatus.DOWNLOADING,
                        error = null
                    )
                }
                segments.forEachIndexed { index, seg ->
                    segmentProgress[key(task.id, index)] = seg.downloaded
                }
                persist()
                if (startPaused) refreshService() else startInternal(task.id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!removing.contains(task.id)) {
                    updateTask(task.id) { it.copy(status = TaskStatus.ERROR, error = shortError(e)) }
                    persist()
                    refreshService()
                }
            }
        }
        return task
    }

    fun pause(id: String) {
        val task = find(id) ?: return
        if (task.status == TaskStatus.COMPLETED) return
        if (task.kind.startsWith("ftp")) {
            removeFromStartQueue(id)
            FtpEngine.pause(id)
            updateTask(id) { it.copy(status = TaskStatus.PAUSED, speed = 0L) }
            persist()
            refreshService()
            drainStartQueue()
            return
        }
        if (task.kind == "manhwa") {
            synchronized(capacityLock) {
                if (find(id)?.status == TaskStatus.COMPLETED) return
                updateTask(id) { it.copy(status = TaskStatus.PAUSED, speed = 0L) }
                removeFromStartQueue(id)
                customJobs[id]?.cancel()
            }
            persist()
            refreshService()
            drainStartQueue()
            return
        }
        var cancelledActive = false
        synchronized(capacityLock) {
            val fresh = find(id) ?: return
            if (fresh.status == TaskStatus.COMPLETED) return
            removeFromStartQueue(id)
            val job = jobs[id]
            if (job != null) {
                job.cancel()
                cancelledActive = true
            } else {
                updateTask(id) { it.copy(status = TaskStatus.PAUSED, speed = 0L) }
            }
        }
        if (!cancelledActive) {
            persist()
            refreshService()
        }
        drainStartQueue()
    }

    fun resume(id: String) {
        val task = find(id) ?: return
        if (task.status == TaskStatus.COMPLETED) return
        if (exportingIds.contains(id)) return
        if (task.kind.startsWith("ftp")) {
            FtpEngine.resume(id)
            return
        }
        if (task.kind == "manhwa") {
            bindManhwaMemory(task)
            val fetch = customFetches[id]
            if (fetch != null) {
                if (!customJobs.containsKey(id)) {
                    updateTask(id) { it.copy(status = TaskStatus.DOWNLOADING, error = null, speed = 0L) }
                    persist()
                    startManhwa(find(id) ?: task, customFolders[id] ?: task.url, fetch)
                    refreshService()
                }
            } else {
                updateTask(id) {
                    it.copy(status = TaskStatus.ERROR, error = "Chapter details are missing; add it again.")
                }
                persist()
                refreshService()
            }
            return
        }
        if (jobs.containsKey(id)) return
        if (task.segments.isEmpty()) {
            updateTask(id) { it.copy(status = TaskStatus.PREPARING, error = null) }
            persist()
            scope.launch {
                try {
                    val probe = probe(task.url, task.referer, task.userAgent)
                    val segments = splitSegments(probe.size, probe.acceptRanges, task.connections)
                    updateTask(id) { t ->
                        t.copy(
                            fileName = t.fileName.ifBlank { probe.fileName },
                            size = probe.size,
                            etag = probe.etag,
                            lastModified = probe.lastModified,
                            resumable = probe.acceptRanges,
                            segments = segments,
                            error = null
                        )
                    }
                    segments.forEachIndexed { index, seg ->
                        segmentProgress[key(id, index)] = seg.downloaded
                    }
                    startInternal(id)
                } catch (e: Exception) {
                    if (!removing.contains(id)) {
                        updateTask(id) { it.copy(status = TaskStatus.ERROR, error = shortError(e)) }
                        persist()
                        refreshService()
                    }
                }
            }
        } else if (task.segments.sumOf { it.downloaded } > 0 && (!task.etag.isNullOrBlank() || !task.lastModified.isNullOrBlank())) {
            // Never splice a changed origin file onto existing partial data.
            // Tasks created before validator capture have neither field and
            // keep the previous resume behaviour.
            updateTask(id) { it.copy(status = TaskStatus.PREPARING, error = null, speed = 0L) }
            persist()
            scope.launch {
                try {
                    val probe = probe(task.url, task.referer, task.userAgent)
                    val changed = (probe.size > 0 && task.size > 0 && probe.size != task.size) ||
                        (task.segments.size > 1 && !probe.acceptRanges) ||
                        !PulseSyncBundle.validatorsMatch(
                            task.etag,
                            task.lastModified,
                            probe.etag,
                            probe.lastModified
                        )
                    if (changed) {
                        updateTask(id) {
                            it.copy(
                                status = TaskStatus.ERROR,
                                speed = 0L,
                                error = "The file changed on the server, so Pulse kept the partial download instead of mixing two versions."
                            )
                        }
                        persist()
                        refreshService()
                        return@launch
                    }
                    val fresh = find(id) ?: return@launch
                    fresh.segments.forEachIndexed { index, seg ->
                        segmentProgress[key(id, index)] = seg.downloaded
                    }
                    updateTask(id) { it.copy(status = TaskStatus.QUEUED, error = null) }
                    startInternal(id)
                    refreshService()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    if (!removing.contains(id)) {
                        updateTask(id) {
                            it.copy(status = TaskStatus.ERROR, speed = 0L, error = shortError(e))
                        }
                        persist()
                        refreshService()
                    }
                }
            }
        } else {
            task.segments.forEachIndexed { index, seg ->
                segmentProgress[key(id, index)] = seg.downloaded
            }
            startInternal(id)
        }
        refreshService()
    }

    fun canPulseSync(task: TaskItem): Boolean =
        task.kind == "http" &&
            task.status != TaskStatus.COMPLETED &&
            task.status != TaskStatus.PREPARING &&
            task.size > 0 &&
            task.segments.isNotEmpty() &&
            task.segments.all { it.end >= it.start } &&
            (task.resumable || task.segments.size > 1 || task.downloaded == 0L)

    /**
     * Pause an unfinished direct download and snapshot its segment parts into
     * a Pulse Sync bundle. The source task stays paused on this phone; the
     * bundle contains the link and downloaded ranges, never cookies/headers.
     */
    suspend fun preparePulseSyncBundle(id: String): File = withContext(Dispatchers.IO) {
        val initial = find(id) ?: throw IOException("Download not found")
        if (!canPulseSync(initial)) {
            throw IOException("Only unfinished direct downloads with a known size can continue on another device")
        }
        PulseSyncBundle.validateUrl(initial.url)
        if (!exportingIds.add(id)) throw IOException("This download is already being prepared for Pulse Sync")
        try {
            removeFromStartQueue(id)
            jobs[id]?.cancelAndJoin()
            syncProgress(id, updateSpeed = false)
            updateTask(id) { it.copy(status = TaskStatus.PAUSED, speed = 0L, error = null) }
            persist()
            refreshService()
            drainStartQueue()

            val task = find(id) ?: throw IOException("Download not found")
            val segments = task.segments
            var cursor = 0L
            for (segment in segments) {
                if (segment.start != cursor || segment.end < segment.start) {
                    throw IOException("This download's saved ranges are incomplete, so it cannot move safely")
                }
                cursor = segment.end + 1
            }
            if (cursor != task.size) {
                throw IOException("This download's saved ranges do not cover the whole file")
            }

            val ranges = mutableListOf<PulseSyncRange>()
            val sources = mutableListOf<PulseSyncBundle.RangeSource>()
            segments.forEachIndexed { index, segment ->
                val part = partFile(task, index)
                val available = if (part.isFile) part.length() else 0L
                val downloaded = minOf(segment.downloaded, segment.length, available)
                    .coerceAtLeast(0L)
                if (downloaded > 0) {
                    ranges.add(
                        PulseSyncRange(
                            start = segment.start,
                            end = segment.start + downloaded,
                            sha256 = PulseSyncBundle.hashFileSlice(part, 0L, downloaded)
                        )
                    )
                    sources.add(PulseSyncBundle.RangeSource(part, 0L, downloaded))
                }
            }
            val downloadedBytes = ranges.sumOf { it.length }
            val outDir = File(appContext.filesDir, "PulseSyncOut/${UUID.randomUUID()}")
            outDir.mkdirs()
            if (outDir.usableSpace in 1 until downloadedBytes + 1024 * 1024) {
                outDir.deleteRecursively()
                throw IOException("Not enough free space to prepare this download for Pulse Sync")
            }
            val manifest = PulseSyncManifest(
                createdAt = System.currentTimeMillis(),
                sourcePlatform = "android",
                url = task.url,
                fileName = sanitizeFileName(task.fileName).ifBlank { "download" },
                totalSize = task.size,
                etag = task.etag,
                lastModified = task.lastModified,
                ranges = ranges
            )
            val bundle = File(outDir, PulseSyncBundle.bundleFileName(manifest.fileName))
            PulseSyncBundle.writeBundle(bundle, manifest, sources)
            bundle
        } finally {
            exportingIds.remove(id)
        }
    }

    /**
     * Import a Pulse Sync bundle accepted through Pulse Share. Validates the
     * manifest, every range checksum and the origin file, rebuilds segment
     * part files, then resumes only the missing ranges.
     */
    fun importPulseSyncBundle(bundle: File): TaskItem {
        val read = PulseSyncBundle.readBundle(bundle)
        val manifest = read.manifest
        var probe: Probe? = null
        if (manifest.downloadedBytes < manifest.totalSize) {
            probe = try {
                probe(manifest.url)
            } catch (e: Exception) {
                throw IOException(
                    "The download link could not be reached (${shortError(e)}). " +
                        "The partial download stayed on the sending device."
                )
            }
            if (probe.size > 0 && probe.size != manifest.totalSize) {
                throw IOException(
                    "The file on the server changed size, so Pulse did not mix two versions. " +
                        "The partial download stayed on the sending device."
                )
            }
            if (manifest.downloadedBytes > 0 && !probe.acceptRanges) {
                throw IOException(
                    "This link does not support resume (Range requests), so the partial " +
                        "download cannot continue here."
                )
            }
            if (!PulseSyncBundle.validatorsMatch(
                    manifest.etag,
                    manifest.lastModified,
                    probe.etag,
                    probe.lastModified
                )
            ) {
                throw IOException(
                    "The file on the server changed, so Pulse did not mix two versions. " +
                        "The partial download stayed on the sending device."
                )
            }
        }

        val connections = Prefs.connections(appContext).coerceIn(1, 16)
        val planned = PulseSyncBundle.planSegments(manifest, connections)
        val taskId = UUID.randomUUID().toString()
        val segments = planned.map { Segment(it.start, it.end, it.downloaded) }
        val task = TaskItem(
            id = taskId,
            url = manifest.url,
            kind = "http",
            fileName = sanitizeFileName(manifest.fileName).ifBlank { "download" },
            size = manifest.totalSize,
            downloaded = manifest.downloadedBytes,
            status = TaskStatus.QUEUED,
            connections = planned.count { it.downloaded < it.end - it.start + 1 }
                .coerceIn(1, 16),
            etag = probe?.etag ?: manifest.etag,
            lastModified = probe?.lastModified ?: manifest.lastModified,
            resumable = probe?.acceptRanges ?: true,
            segments = segments
        )
        dir.mkdirs()
        if (dir.usableSpace in 1 until manifest.totalSize - manifest.downloadedBytes) {
            throw IOException("Not enough free space to continue this download here")
        }
        val writers = mutableMapOf<Int, BufferedOutputStream>()
        try {
            planned.forEachIndexed { index, segment ->
                val part = partFile(task, index)
                part.delete()
                if (segment.downloaded > 0) {
                    writers[index] = BufferedOutputStream(part.outputStream())
                } else {
                    part.createNewFile()
                }
            }
            PulseSyncBundle.extractRanges(bundle, read) { range, bytes, count ->
                val index = planned.indexOfFirst {
                    range.start >= it.start && range.start <= it.end && it.downloaded > 0
                }
                if (index < 0) throw IOException("Invalid Pulse Sync bundle: range has no segment")
                writers[index]?.write(bytes, 0, count)
                    ?: throw IOException("Invalid Pulse Sync bundle: range has no output")
            }
            writers.values.forEach { it.flush() }
        } catch (e: Exception) {
            writers.values.forEach { runCatching { it.close() } }
            planned.indices.forEach { partFile(task, it).delete() }
            throw e
        } finally {
            writers.values.forEach { runCatching { it.close() } }
        }

        registerTask(task)
        segments.forEachIndexed { index, segment ->
            segmentProgress[key(taskId, index)] = segment.downloaded
        }
        startInternal(taskId)
        refreshService()
        return find(taskId) ?: task
    }

    fun remove(id: String) {
        val task = find(id)
        removing.add(id)
        jobs[id]?.cancel()
        customJobs[id]?.cancel()
        removeFromStartQueue(id)
        if (task != null && task.kind.startsWith("ftp")) {
            FtpEngine.remove(id)
            removeFromStartQueue(id)
        }
        customFetches.remove(id)
        customFolders.remove(id)
        synchronized(listLock) {
            _tasks.value = _tasks.value.filter { it.id != id }
        }
        persist()
        if (task != null) {
            scope.launch {
                deleteTaskFiles(task)
                segmentProgress.keys.filter { it.startsWith("$id#") }.forEach { segmentProgress.remove(it) }
                speedMeters.remove(id)
                removing.remove(id)
            }
        } else {
            removing.remove(id)
        }
        refreshService()
    }

    private fun find(id: String): TaskItem? = _tasks.value.firstOrNull { it.id == id }

    /** Public hooks for the FTP engine, which shares this task list. */
    fun patchTask(id: String, transform: (TaskItem) -> TaskItem) {
        updateTask(id, transform)
    }

    fun registerTask(task: TaskItem) {
        synchronized(listLock) {
            val exists = _tasks.value.any { it.id == task.id }
            _tasks.value = if (exists) {
                _tasks.value.map { if (it.id == task.id) task else it }
            } else {
                _tasks.value + task
            }
        }
        persist()
        refreshService()
    }

    fun persistTasks() = persist()

    fun partFileFor(task: TaskItem, index: Int): File = partFile(task, index)

    /**
     * Runs a multi-file job (Manhwa chapter) as a task so it appears in
     * Downloads and the notification. [fetch] returns the staged folder.
     */
    fun addManhwaChapter(
        title: String,
        folder: String,
        seriesTitle: String,
        slug: String,
        sourceId: String?,
        chapterKey: String,
        chapterName: String,
        fetch: suspend ((done: Int, total: Int) -> Unit) -> File
    ) {
        val task = TaskItem(
            id = UUID.randomUUID().toString(),
            url = folder,
            kind = "manhwa",
            fileName = sanitizeFileName(title).ifBlank { "chapter" },
            manhwaSlug = slug,
            manhwaSourceId = sourceId,
            manhwaTitle = seriesTitle,
            manhwaChapterKey = chapterKey,
            manhwaChapterName = chapterName,
            status = TaskStatus.DOWNLOADING
        )
        registerTask(task)
        customFetches[task.id] = fetch
        customFolders[task.id] = folder
        startManhwa(task, folder, fetch)
    }

    private fun rebuildManhwaFetch(
        task: TaskItem
    ): (suspend ((done: Int, total: Int) -> Unit) -> File)? {
        if (task.manhwaSlug.isBlank() || task.manhwaChapterKey.isBlank()) return null
        val seriesTitle = task.manhwaTitle.ifBlank { task.fileName }
        val chapterName = task.manhwaChapterName.ifBlank { task.fileName }
        return { onProgress ->
            val details = MangaDetails(
                item = MangaItem(
                    slug = task.manhwaSlug,
                    sourceId = task.manhwaSourceId,
                    title = seriesTitle,
                    description = "",
                    status = null,
                    year = null,
                    tags = emptyList(),
                    coverUrl = null
                ),
                authors = emptyList(),
                chapters = emptyList()
            )
            val chapter = MangaChapter(key = task.manhwaChapterKey, name = chapterName, pages = 0)
            ManhwaEngine.downloadChapter(details, chapter, onProgress)
        }
    }

    private fun bindManhwaMemory(task: TaskItem) {
        if (task.kind != "manhwa") return
        customFolders.putIfAbsent(task.id, task.url)
        if (!customFetches.containsKey(task.id)) {
            rebuildManhwaFetch(task)?.let { customFetches[task.id] = it }
        }
    }

    private fun startManhwa(
        task: TaskItem,
        folder: String,
        fetch: suspend ((done: Int, total: Int) -> Unit) -> File
    ) {
        var createdJob: Job? = null
        synchronized(capacityLock) {
            if (customJobs.containsKey(task.id)) return
            val fresh = find(task.id) ?: return
            if (fresh.status == TaskStatus.PAUSED ||
                fresh.status == TaskStatus.COMPLETED ||
                fresh.status == TaskStatus.ERROR
            ) {
                return
            }
            if (hasCapacityLocked()) {
                updateTask(task.id) {
                    it.copy(status = TaskStatus.DOWNLOADING, error = null, speed = 0L)
                }
                val created = scope.launch(start = CoroutineStart.LAZY) {
                    try {
                        val staged = fetch { done, total ->
                            updateTask(task.id) { t ->
                                t.copy(downloaded = done.toLong(), size = total.toLong(), speed = 0L)
                            }
                        }
                        val published = publishFolder(staged, folder)
                        updateTask(task.id) {
                            it.copy(
                                status = TaskStatus.COMPLETED,
                                speed = 0L,
                                filePath = published,
                                downloaded = it.size,
                                completedAt = System.currentTimeMillis()
                            )
                        }
                    } catch (e: CancellationException) {
                        if (!removing.contains(task.id)) {
                            updateTask(task.id) { it.copy(status = TaskStatus.PAUSED, speed = 0L) }
                        }
                    } catch (e: Exception) {
                        if (!removing.contains(task.id)) {
                            updateTask(task.id) {
                                it.copy(status = TaskStatus.ERROR, speed = 0L, error = shortError(e))
                            }
                        }
                    }
                }
                created.invokeOnCompletion {
                    customJobs.remove(task.id)
                    persist()
                    refreshService()
                    drainStartQueue()
                }
                customJobs[task.id] = created
                createdJob = created
            } else {
                updateTask(task.id) { it.copy(status = TaskStatus.QUEUED, speed = 0L) }
                enqueueStart(task.id)
            }
        }
        val job = createdJob
        if (job == null) {
            persist()
            refreshService()
            drainStartQueue()
            return
        }
        job.start()
        refreshService()
    }

    private fun publishFolder(staged: File, folder: String): String {
        var last = staged.absolutePath
        staged.listFiles()?.sortedBy { it.name }?.forEach { page ->
            try {
                if (Storage.existsPublished(appContext, folder, page.name)) {
                    // Already downloaded earlier; do not create a duplicate copy.
                    last = page.absolutePath
                    page.delete()
                    return@forEach
                }
                last = Storage.publishFile(appContext, page, page.name, folder)
                if (last != page.absolutePath) page.delete()
            } catch (_: Exception) {
            }
        }
        return last
    }

    private fun updateTask(id: String, transform: (TaskItem) -> TaskItem) {
        synchronized(listLock) {
            _tasks.value = _tasks.value.map { if (it.id == id) transform(it) else it }
        }
    }

    private fun persist() {
        store.save(_tasks.value)
    }

    private fun key(taskId: String, index: Int): String = "$taskId#$index"

    private fun partFile(task: TaskItem, index: Int): File =
        File(dir, "${task.id}.part$index")

    private fun hasCapacityLocked(): Boolean {
        val limit = maxConcurrent
        return limit <= 0 || (jobs.size + customJobs.size + ftpActive.size) < limit
    }

    private fun hasCapacity(): Boolean = synchronized(capacityLock) { hasCapacityLocked() }

    internal fun reserveFtpSlot(id: String): Boolean = synchronized(capacityLock) {
        if (ftpActive.contains(id)) return true
        if (!hasCapacityLocked()) return false
        ftpActive.add(id)
        true
    }

    internal fun releaseFtpSlot(id: String) {
        ftpActive.remove(id)
        refreshService()
        drainStartQueue()
    }

    internal fun queueForCapacity(id: String) {
        enqueueStart(id)
        updateTask(id) { it.copy(status = TaskStatus.QUEUED, speed = 0L) }
        persist()
        refreshService()
    }

    private fun enqueueStart(id: String) {
        synchronized(startQueue) {
            if (queuedIds.add(id)) startQueue.addLast(id)
        }
    }

    private fun removeFromStartQueue(id: String) {
        synchronized(startQueue) {
            queuedIds.remove(id)
            startQueue.remove(id)
        }
    }

    private fun drainStartQueue() {
        while (hasCapacity()) {
            val next = synchronized(startQueue) {
                val id = startQueue.pollFirst() ?: return@synchronized null
                queuedIds.remove(id)
                id
            } ?: break
            val task = find(next) ?: continue
            if (task.status == TaskStatus.PAUSED ||
                task.status == TaskStatus.COMPLETED ||
                task.status == TaskStatus.ERROR
            ) {
                continue
            }
            if (task.kind == "manhwa") {
                bindManhwaMemory(task)
                val fetch = customFetches[next]
                val folder = customFolders[next]
                if (fetch != null && folder != null) {
                    startManhwa(task, folder, fetch)
                } else {
                    updateTask(next) {
                        it.copy(status = TaskStatus.ERROR, error = "Chapter details are missing; add it again.")
                    }
                    persist()
                    refreshService()
                }
            } else if (task.kind.startsWith("ftp")) {
                FtpEngine.startQueued(next)
            } else {
                startInternal(next)
            }
        }
    }

    internal suspend fun throttle(bytes: Int) {
        val limit = speedLimitBytesPerSec
        if (limit <= 0L) return
        var waitMs = 0L
        synchronized(limitLock) {
            val now = System.currentTimeMillis()
            if (limitWindowStartMs == 0L || now - limitWindowStartMs >= 1000L) {
                limitWindowStartMs = now
                limitWindowBytes = 0L
            }
            limitWindowBytes += bytes
            if (limitWindowBytes > limit) {
                waitMs = (limitWindowStartMs + 1000L - now).coerceAtLeast(0L)
                limitWindowStartMs = now
                limitWindowBytes = bytes.toLong()
            }
        }
        if (waitMs > 0L) delay(waitMs)
    }

    private fun startInternal(id: String) {
        var admitted = false
        synchronized(capacityLock) {
            if (jobs.containsKey(id)) return
            val task = find(id) ?: return
            if (task.status == TaskStatus.PAUSED || task.status == TaskStatus.COMPLETED) return
            if (hasCapacityLocked()) {
                val job = scope.launch(start = CoroutineStart.LAZY) { runTask(id) }
                jobs[id] = job
                job.invokeOnCompletion {
                    // If runTask never started (cancelled while lazy) its finally
                    // block did not run, so release the slot and settle the state here.
                    if (jobs.remove(id, job)) {
                        if (!removing.contains(id)) {
                            val current = find(id)
                            if (current != null && (
                                    current.status == TaskStatus.QUEUED ||
                                        current.status == TaskStatus.PREPARING ||
                                        current.status == TaskStatus.DOWNLOADING
                                    )
                            ) {
                                updateTask(id) { it.copy(status = TaskStatus.PAUSED, speed = 0L) }
                                persist()
                            }
                        }
                        refreshService()
                        drainStartQueue()
                    }
                }
                job.start()
                admitted = true
            } else {
                updateTask(id) { it.copy(status = TaskStatus.QUEUED) }
                enqueueStart(id)
            }
        }
        if (!admitted) {
            persist()
            refreshService()
            drainStartQueue()
            return
        }
        refreshService()
    }

    private suspend fun runTask(id: String) {
        val ticker = scope.launch {
            var ticks = 0
            while (true) {
                delay(300)
                syncProgress(id, updateSpeed = true)
                ticks++
                if (ticks % 7 == 0) persist()
            }
        }
        try {
            val task = find(id) ?: return
            updateTask(id) { it.copy(status = TaskStatus.DOWNLOADING, error = null) }
            refreshService()
            coroutineScope {
                task.segments.mapIndexed { index, segment ->
                    async { runSegment(id, task, index, segment) }
                }.awaitAll()
            }
            ticker.cancel()
            if (!removing.contains(id)) {
                finalizeTask(id)
            }
        } catch (e: CancellationException) {
            ticker.cancel()
            syncProgress(id, updateSpeed = false)
            if (!removing.contains(id)) {
                updateTask(id) { it.copy(status = TaskStatus.PAUSED, speed = 0L) }
                persist()
            }
            refreshService()
            throw e
        } catch (e: Exception) {
            ticker.cancel()
            syncProgress(id, updateSpeed = false)
            if (!removing.contains(id)) {
                updateTask(id) { it.copy(status = TaskStatus.ERROR, speed = 0L, error = shortError(e)) }
                persist()
            }
            refreshService()
        } finally {
            jobs.remove(id)
            refreshService()
            drainStartQueue()
        }
    }

    private suspend fun runSegment(taskId: String, task: TaskItem, index: Int, segment: Segment) {
        val part = partFile(task, index)
        part.parentFile?.mkdirs()
        val segKey = key(taskId, index)
        var downloaded = segmentProgress[segKey] ?: segment.downloaded
        var retries = 0
        while (true) {
            currentCoroutineContext().ensureActive()
            val segEnd = segment.end
            if (segEnd >= 0 && downloaded >= segEnd - segment.start + 1) break
            val pos = segment.start + downloaded
            try {
                val builder = Request.Builder()
                    .url(task.url)
                    .header("User-Agent", task.userAgent ?: USER_AGENT)
                task.referer?.let { builder.header("Referer", it) }
                if (segEnd >= 0) {
                    builder.header("Range", "bytes=$pos-$segEnd")
                } else if (pos > 0) {
                    builder.header("Range", "bytes=$pos-")
                }
                client.newCall(builder.build()).execute().use { resp ->
                    if (resp.code == 416) {
                        if (!(segEnd >= 0 && downloaded >= segEnd - segment.start + 1)) {
                            throw IOException("HTTP 416")
                        }
                        return@use
                    }
                    if (!resp.isSuccessful) throw IOException("HTTP ${resp.code} ${resp.message}")
                    val body = resp.body ?: throw IOException("Empty response")
                    val raf = RandomAccessFile(part, "rw")
                    try {
                        if (resp.code == 200 && pos > segment.start) {
                            // Server ignored the Range header: restart this segment.
                            raf.setLength(0)
                            downloaded = 0L
                            segmentProgress[segKey] = 0L
                        }
                        if (!part.exists() || part.length() < downloaded) {
                            // Part file was lost; start the segment over.
                            raf.setLength(0)
                            downloaded = 0L
                            segmentProgress[segKey] = 0L
                        }
                        var streamPos = segment.start + downloaded
                        // Part files hold only their own segment, so the file
                        // offset is relative while streamPos tracks the
                        // absolute position used for Range requests.
                        raf.seek(downloaded)
                        val writeBuf = ByteArray(WRITE_BUFFER_BYTES)
                        var writeBufLen = 0
                        fun flushWriteBuf() {
                            if (writeBufLen > 0) {
                                raf.write(writeBuf, 0, writeBufLen)
                                writeBufLen = 0
                            }
                        }
                        try {
                            body.byteStream().buffered(CHUNK).use { input ->
                                val buf = ByteArray(CHUNK)
                                while (true) {
                                    currentCoroutineContext().ensureActive()
                                    val n = input.read(buf)
                                    if (n == -1) break
                                    val allowed = if (segEnd >= 0) {
                                        val remain = segEnd + 1 - streamPos
                                        if (remain <= 0L) 0 else minOf(n.toLong(), remain).toInt()
                                    } else {
                                        n
                                    }
                                    if (allowed <= 0) {
                                        flushWriteBuf()
                                        raf.setLength(segEnd - segment.start + 1)
                                        streamPos = segEnd + 1
                                        downloaded = streamPos - segment.start
                                        segmentProgress[segKey] = downloaded
                                        break
                                    }
                                    if (allowed >= writeBuf.size) {
                                        flushWriteBuf()
                                        raf.write(buf, 0, allowed)
                                    } else {
                                        if (writeBufLen + allowed > writeBuf.size) {
                                            flushWriteBuf()
                                        }
                                        System.arraycopy(buf, 0, writeBuf, writeBufLen, allowed)
                                        writeBufLen += allowed
                                    }
                                    throttle(allowed)
                                    streamPos += allowed
                                    downloaded = streamPos - segment.start
                                    segmentProgress[segKey] = downloaded
                                    if (allowed < n) {
                                        flushWriteBuf()
                                        if (segEnd >= 0) {
                                            raf.setLength(segEnd - segment.start + 1)
                                            streamPos = segEnd + 1
                                            downloaded = streamPos - segment.start
                                            segmentProgress[segKey] = downloaded
                                        }
                                        break
                                    }
                                }
                            }
                        } finally {
                            flushWriteBuf()
                        }
                    } finally {
                        raf.close()
                    }
                }
                if (segEnd == -1L) break
                if (downloaded < segEnd - segment.start + 1) {
                    // Server closed the connection early; request the rest.
                    if (retries >= 5) throw IOException("Connection closed early")
                    retries++
                    delay(300L)
                    continue
                }
                break
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (retries >= 5) throw e
                retries++
                delay(800L * retries)
            }
        }
        segmentProgress[segKey] = downloaded
    }

    private fun syncProgress(id: String, updateSpeed: Boolean) {
        val now = System.currentTimeMillis()
        updateTask(id) { t ->
            val newSegments = t.segments.mapIndexed { index, seg ->
                seg.copy(downloaded = segmentProgress[key(id, index)] ?: seg.downloaded)
            }
            val total = newSegments.sumOf { it.downloaded }
            var speed = t.speed
            if (updateSpeed) {
                val meter = speedMeters.getOrPut(id) { SpeedMeter() }
                if (meter.timeMs == 0L) {
                    meter.bytes = total
                    meter.timeMs = now
                } else {
                    val dt = now - meter.timeMs
                    if (dt >= 300) {
                        val delta = max(0L, total - meter.bytes)
                        val instant = delta * 1000L / dt
                        speed = if (t.speed == 0L) instant else (t.speed + instant) / 2
                        meter.bytes = total
                        meter.timeMs = now
                    }
                }
            } else {
                speed = 0L
                speedMeters.remove(id)
            }
            t.copy(segments = newSegments, downloaded = total, speed = speed)
        }
    }

    private suspend fun finalizeTask(id: String) = withContext(Dispatchers.IO) {
        val task = find(id) ?: return@withContext
        syncProgress(id, updateSpeed = false)
        val current = find(id) ?: return@withContext
        val out = uniqueFinalFile(dir, current.fileName)
        if (current.segments.size <= 1) {
            val part = partFile(current, 0)
            if (part.exists()) {
                if (!part.renameTo(out)) {
                    part.inputStream().buffered(WRITE_BUFFER_BYTES).use { input ->
                        out.outputStream().buffered(WRITE_BUFFER_BYTES).use { output ->
                            input.copyTo(output, WRITE_BUFFER_BYTES)
                        }
                    }
                    part.delete()
                }
            } else {
                out.createNewFile()
            }
        } else {
            out.outputStream().buffered(WRITE_BUFFER_BYTES).use { output ->
                current.segments.forEachIndexed { index, _ ->
                    val part = partFile(current, index)
                    if (part.exists()) {
                        part.inputStream().buffered(WRITE_BUFFER_BYTES).use {
                            it.copyTo(output, WRITE_BUFFER_BYTES)
                        }
                    }
                }
            }
            current.segments.forEachIndexed { index, _ -> partFile(current, index).delete() }
        }
        val finalSegments = current.segments.map { seg ->
            seg.copy(downloaded = if (seg.length > 0) seg.length else seg.downloaded)
        }
        val stagedLength = out.length()
        val published = try {
            Storage.publishFile(appContext, out, current.fileName, current.subFolder)
        } catch (_: Exception) {
            out.absolutePath
        }
        if (published != out.absolutePath) {
            out.delete()
        }
        updateTask(id) { t ->
            t.copy(
                status = TaskStatus.COMPLETED,
                speed = 0L,
                error = null,
                filePath = published,
                completedAt = System.currentTimeMillis(),
                segments = finalSegments,
                downloaded = if (t.size > 0) t.size else stagedLength
            )
        }
        speedMeters.remove(id)
        persist()
        refreshService()
    }

    private fun deleteTaskFiles(task: TaskItem) {
        try {
            if (task.kind == "manhwa") {
                try {
                    File(dir, task.url).deleteRecursively()
                } catch (_: Exception) {
                }
                return
            }
            task.segments.indices.forEach { partFile(task, it).delete() }
            // Also sweep part files beyond the stored segment list.
            dir.listFiles()?.filter {
                it.name.startsWith("${task.id}.part")
            }?.forEach { it.delete() }
            task.filePath?.let { path ->
                if (path.startsWith("content://")) {
                    try {
                        appContext.contentResolver.delete(android.net.Uri.parse(path), null, null)
                    } catch (_: Exception) {
                    }
                } else {
                    try {
                        File(path).delete()
                    } catch (_: Exception) {
                    }
                }
            }
        } catch (_: Exception) {
        }
    }

    /** Read-only probe for the confirmation dialog; sends the handed-over headers. */
    suspend fun inspect(url: String, referer: String?, userAgent: String?): LinkInfo =
        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
            val page = cleanHeader(referer, 2048)
                ?.takeIf { it.startsWith("http://", true) || it.startsWith("https://", true) }
            val p = probe(url, page, cleanHeader(userAgent, 512))
            LinkInfo(p.size, p.fileName, p.acceptRanges)
        }

    private data class Probe(
        val size: Long,
        val fileName: String,
        val acceptRanges: Boolean,
        val etag: String? = null,
        val lastModified: String? = null
    )

    private fun probe(url: String, referer: String? = null, userAgent: String? = null): Probe = withContextBlocking {
        val builder = Request.Builder()
            .url(url)
            .header("User-Agent", userAgent ?: USER_AGENT)
            .header("Range", "bytes=0-0")
        referer?.let { builder.header("Referer", it) }
        val request = builder.build()
        client.newCall(request).execute().use { resp ->
            if (resp.code != 206 && !resp.isSuccessful) {
                throw IOException("HTTP ${resp.code} ${resp.message}")
            }
            var size = -1L
            var acceptRanges = false
            if (resp.code == 206) {
                acceptRanges = true
                val range = resp.header("Content-Range") ?: ""
                val total = range.substringAfterLast("/").trim()
                size = total.toLongOrNull() ?: -1L
            } else {
                size = resp.header("Content-Length")?.toLongOrNull() ?: -1L
            }
            val finalUrl = resp.request.url.toString()
            val disposition = resp.header("Content-Disposition") ?: ""
            val fromHeader = dispositionFilename(disposition)
            val contentType = (resp.header("Content-Type") ?: "").substringBefore(";").trim()
            var name = sanitizeFileName(fromHeader ?: nameFromUrl(URL(finalUrl)) ?: "download")
            if (name.isBlank() || name == "." ) name = "download"
            if (!name.contains(".") && contentType.isNotBlank()) {
                val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(contentType)
                if (!ext.isNullOrBlank()) name = "$name.$ext"
            }
            Probe(
                size = size,
                fileName = name,
                acceptRanges = acceptRanges,
                etag = resp.header("ETag")?.takeIf { it.isNotBlank() },
                lastModified = resp.header("Last-Modified")?.takeIf { it.isNotBlank() }
            )
        }
    }

    private fun splitSegments(size: Long, acceptRanges: Boolean, connections: Int): List<Segment> {
        if (size <= 0 || !acceptRanges || connections <= 1) {
            return listOf(Segment(start = 0L, end = if (size > 0) size - 1 else -1L))
        }
        val count = connections.coerceAtMost(32)
        val chunk = (size + count - 1) / count
        val out = ArrayList<Segment>()
        var start = 0L
        while (start < size) {
            val end = minOf(start + chunk - 1, size - 1)
            out.add(Segment(start = start, end = end))
            start = end + 1
        }
        return out
    }

    private fun refreshService() {
        val active = _tasks.value.count { it.isActive }
        if (active == lastActiveCount) return
        lastActiveCount = active
        if (!::appContext.isInitialized) return
        try {
            if (active > 0) {
                ContextCompat.startForegroundService(
                    appContext,
                    Intent(appContext, DownloadService::class.java)
                )
            } else {
                appContext.stopService(Intent(appContext, DownloadService::class.java))
            }
        } catch (_: Exception) {
        }
    }

    internal fun notifyActiveChanged() {
        lastActiveCount = -1
        refreshService()
    }

    private fun dispositionFilename(header: String): String? {
        val star = Regex("filename\\*?=([^;]+)", RegexOption.IGNORE_CASE).find(header) ?: return null
        var value = star.groupValues[1].trim().removeSurrounding("\"")
        if (value.contains("''")) value = value.substringAfter("''")
        return try {
            URLDecoder.decode(value, "UTF-8")
        } catch (_: Exception) {
            value
        }
    }

    private fun nameFromUrl(url: URL): String? {
        val path = url.path ?: return null
        val last = path.substringAfterLast("/").trim()
        if (last.isBlank()) return null
        return try {
            URLDecoder.decode(last, "UTF-8")
        } catch (_: Exception) {
            last
        }
    }

    private fun sanitizeFileName(raw: String): String {
        val cleaned = raw.replace(Regex("[/\\\\:*?\"<>|\\u0000-\\u001f]"), "_")
            .replace(Regex("\\s+"), " ")
            .trim()
            .trim('.', ' ')
        return cleaned.take(180)
    }

    /** Header values must never contain CR/LF (header injection) and are
     * length-capped; anything else is dropped. */
    private fun cleanHeader(raw: String?, maxLength: Int): String? {
        val value = raw?.filter { it.code >= 0x20 && it.code != 0x7f }
            ?.trim()?.take(maxLength)
        return value?.ifBlank { null }
    }

    private fun sanitizeSubFolder(raw: String): String =
        raw.split('/').map { sanitizeFileName(it) }.filter { it.isNotBlank() }.joinToString("/").take(300)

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

    private inline fun <T> withContextBlocking(block: () -> T): T = block()
}

data class LinkInfo(val size: Long, val fileName: String, val resumable: Boolean)
