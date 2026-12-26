package com.pulse.downloadmanager.engine

import android.content.Context
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import org.libtorrent4j.Priority
import org.libtorrent4j.SessionManager
import org.libtorrent4j.Sha1Hash
import org.libtorrent4j.TorrentInfo
import java.io.File

data class TorrentUi(
    val hash: String,
    val name: String,
    val progress: Float = 0f,
    val downloadRate: Int = 0,
    val uploadRate: Int = 0,
    val seeds: Int = 0,
    val peers: Int = 0,
    val totalDone: Long = 0L,
    val totalWanted: Long = 0L,
    val totalUpload: Long = 0L,
    val finished: Boolean = false,
    val paused: Boolean = false,
    val stateName: String = ""
)

data class TorrentFileEntry(val path: String, val size: Long)

data class PendingSelection(
    val hash: String,
    val name: String,
    val files: List<TorrentFileEntry>,
    val magnet: String?,
    val torrentBytes: ByteArray
)

object TorrentEngine {
    private data class Record(
        val hash: String,
        var name: String,
        val magnet: String?,
        val torrentFilePath: String?,
        var paused: Boolean = false,
        var published: Boolean = false,
        var publishedPath: String? = null
    )

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var session: SessionManager? = null
    private var appContext: Context? = null
    private val records = ArrayList<Record>()
    private val lock = Any()
    private val publishing = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    private val pausedByPolicy = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    private val publishAttempts = java.util.concurrent.ConcurrentHashMap<String, Long>()

    private val _torrents = MutableStateFlow<List<TorrentUi>>(emptyList())
    val torrents: StateFlow<List<TorrentUi>> = _torrents
    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error
    private val _busy = MutableStateFlow(false)
    val busy: StateFlow<Boolean> = _busy
    private val _pending = MutableStateFlow<PendingSelection?>(null)
    val pending: StateFlow<PendingSelection?> = _pending

    fun init(context: Context) {
        if (appContext != null) return
        appContext = context.applicationContext
        loadRecords(context.applicationContext)
        refresh()
        // The libtorrent session allocates roughly a gigabyte of disk-cache
        // mappings, so it is started lazily (see ensureSession) only when
        // torrents are actually used. Starting it at every app launch got
        // the process OOM-killed (exit reason SIGNALED, ~0.94 GB PSS).
        scope.launch {
            while (true) {
                delay(1000)
                refresh()
            }
        }
    }

    /** Starts the torrent session on first use. Safe to call repeatedly. */
    fun ensureStarted() {
        scope.launch {
            try {
                withContext(Dispatchers.IO) { ensureSession() }
            } catch (e: Exception) {
                _error.value = e.message ?: e.javaClass.simpleName
            }
        }
    }

    @Synchronized
    private fun ensureSession(): SessionManager {
        session?.let { return it }
        val manager = SessionManager()
        manager.start()
        try {
            val pack = manager.settings()
            pack.activeDownloads(2)
            pack.activeSeeds(1)
            pack.activeLimit(3)
            manager.applySettings(pack)
            manager.maxConnections(80)
        } catch (_: Exception) {
        }
        session = manager
        synchronized(lock) { records.toList() }.forEach { record ->
            try {
                val info = loadInfo(record)
                if (info != null) {
                    manager.download(info, saveDir())
                    if (record.paused) {
                        manager.find(Sha1Hash.parseHex(record.hash))?.pause()
                    }
                }
            } catch (_: Exception) {
            }
        }
        refresh()
        return manager
    }

    /** One-tap add used by the Nyaa screen: downloads every file. */
    fun addMagnet(magnet: String) {
        val uri = magnet.trim()
        if (!uri.startsWith("magnet:?")) {
            _error.value = "Invalid magnet link"
            return
        }
        launchBusy {
            val bytes = fetchMagnetBytes(uri)
            addInfoBytes(bytes, uri, selected = null)
        }
    }

    fun addTorrentBytes(bytes: ByteArray) {
        launchBusy {
            addInfoBytes(bytes, magnet = null, selected = null)
        }
    }

    /** Fetches metadata and waits for the user to pick files. */
    fun prepareMagnet(magnet: String) {
        val uri = magnet.trim()
        if (!uri.startsWith("magnet:?")) {
            _error.value = "Invalid magnet link"
            return
        }
        launchBusy {
            val bytes = fetchMagnetBytes(uri)
            _pending.value = makePending(bytes, uri)
        }
    }

    fun prepareTorrentBytes(bytes: ByteArray) {
        launchBusy {
            _pending.value = makePending(bytes, magnet = null)
        }
    }

    fun confirmPending(selected: Set<Int>) {
        val pending = _pending.value ?: return
        launchBusy {
            addInfoBytes(pending.torrentBytes, pending.magnet, selected)
            _pending.value = null
        }
    }

    fun cancelPending() {
        _pending.value = null
    }

    fun pause(hash: String) {
        scope.launch {
            try {
                session?.find(Sha1Hash.parseHex(hash))?.pause()
                synchronized(lock) { records.firstOrNull { it.hash == hash }?.paused = true }
                persist()
                refresh()
            } catch (_: Exception) {
            }
        }
    }

    fun resume(hash: String) {
        scope.launch {
            try {
                val manager = session ?: ensureSession()
                val handle = manager.find(Sha1Hash.parseHex(hash))
                if (handle == null) {
                    val record = synchronized(lock) { records.firstOrNull { it.hash == hash } }
                    val info = record?.let { loadInfo(it) }
                    if (info != null) manager.download(info, saveDir())
                } else {
                    handle.resume()
                }
                synchronized(lock) { records.firstOrNull { it.hash == hash }?.paused = false }
                pausedByPolicy.remove(hash)
                persist()
                refresh()
            } catch (_: Exception) {
            }
        }
    }

    fun remove(hash: String) {
        scope.launch {
            try {
                val manager = session
                val handle = try {
                    manager?.find(Sha1Hash.parseHex(hash))
                } catch (_: Exception) {
                    null
                }
                if (manager != null && handle != null) {
                    try {
                        manager.remove(handle)
                    } catch (_: Exception) {
                    }
                }
                synchronized(lock) { records.removeAll { it.hash == hash } }
                persist()
                refresh()
            } catch (_: Exception) {
            }
        }
    }

    private fun launchBusy(block: suspend () -> Unit) {
        scope.launch {
            _busy.value = true
            _error.value = null
            try {
                withContext(Dispatchers.IO) { block() }
            } catch (e: Exception) {
                _error.value = (e.message ?: e.javaClass.simpleName).replace(Regex("\\s+"), " ").trim().take(400)
            } finally {
                _busy.value = false
            }
        }
    }

    private fun requireSession(): SessionManager = ensureSession()

    private fun fetchMagnetBytes(uri: String): ByteArray {
        val manager = requireSession()
        val tmpDir = File(appContext!!.cacheDir, "magnet-tmp").apply { mkdirs() }
        return manager.fetchMagnet(uri, 30, tmpDir)
            ?: throw IllegalStateException("Timed out fetching torrent metadata")
    }

    private fun makePending(bytes: ByteArray, magnet: String?): PendingSelection {
        val info = TorrentInfo(bytes)
        val storage = info.files()
        val files = (0 until storage.numFiles()).map { index ->
            TorrentFileEntry(path = storage.filePath(index), size = storage.fileSize(index))
        }
        return PendingSelection(
            hash = info.infoHash().toHex().lowercase(),
            name = info.name(),
            files = files,
            magnet = magnet,
            torrentBytes = bytes
        )
    }

    private fun addInfoBytes(bytes: ByteArray, magnet: String?, selected: Set<Int>?) {
        val manager = requireSession()
        val info = TorrentInfo(bytes)
        val hash = info.infoHash().toHex().lowercase()
        val ctx = appContext!!
        val dir = File(ctx.filesDir, "torrent-files").apply { mkdirs() }
        val stored = File(dir, "$hash.torrent")
        if (!stored.exists()) stored.writeBytes(bytes)
        synchronized(lock) {
            if (records.any { it.hash == hash }) return
            records.add(
                Record(
                    hash = hash,
                    name = info.name(),
                    magnet = magnet,
                    torrentFilePath = stored.absolutePath
                )
            )
        }
        persist()
        manager.download(info, saveDir())
        if (selected != null) {
            val storage = info.files()
            val priorities = Priority.array(Priority.IGNORE, storage.numFiles())
            for (index in selected) {
                if (index in priorities.indices) priorities[index] = Priority.DEFAULT
            }
            try {
                manager.find(Sha1Hash.parseHex(hash))?.prioritizeFiles(priorities)
            } catch (_: Exception) {
            }
        }
        refresh()
    }

    private fun saveDir(): File =
        File(DownloadEngine.downloadDir(appContext!!), "Torrents").apply { mkdirs() }

    private fun loadInfo(record: Record): TorrentInfo? {
        return try {
            when {
                record.torrentFilePath != null -> {
                    val f = File(record.torrentFilePath)
                    if (f.exists()) TorrentInfo(f) else null
                }
                record.magnet != null -> {
                    val manager = session ?: return null
                    val tmpDir = File(appContext!!.cacheDir, "magnet-tmp").apply { mkdirs() }
                    val bytes = manager.fetchMagnet(record.magnet, 30, tmpDir) ?: return null
                    TorrentInfo.bdecode(bytes)
                }
                else -> null
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun refresh() {
        val manager = session
        val snapshot = synchronized(lock) { records.toList() }
        val ui = snapshot.map { record ->
            val status = try {
                manager?.find(Sha1Hash.parseHex(record.hash))?.status()
            } catch (_: Exception) {
                null
            }
            if (status == null) {
                TorrentUi(
                    hash = record.hash,
                    name = record.name,
                    paused = record.paused,
                    stateName = "fetching"
                )
            } else {
                if (status.name().isNotBlank()) record.name = status.name()
                TorrentUi(
                    hash = record.hash,
                    name = status.name().ifBlank { record.name },
                    progress = status.progress(),
                    downloadRate = status.downloadRate(),
                    uploadRate = status.uploadRate(),
                    seeds = status.numSeeds(),
                    peers = status.numPeers(),
                    totalDone = status.totalDone(),
                    totalWanted = status.totalWanted(),
                    totalUpload = try { status.totalUpload() } catch (_: Exception) { 0L },
                    finished = status.isFinished(),
                    paused = record.paused,
                    stateName = status.state().name
                )
            }
        }
        _torrents.value = ui
        // Seeding policy from Settings → Tools (desktop parity).
        val appCtx = appContext
        if (appCtx != null && manager != null) {
            val seedAfter = com.pulse.downloadmanager.ui.Prefs.torrentSeedAfterComplete(appCtx)
            val ratioTenths = com.pulse.downloadmanager.ui.Prefs.torrentSeedRatioTenths(appCtx)
            for (item in ui) {
                if (!item.finished || pausedByPolicy.contains(item.hash)) continue
                val shouldPause = !seedAfter ||
                    (ratioTenths > 0 && item.totalWanted > 0 &&
                        item.totalUpload.toDouble() / item.totalWanted.toDouble() >= ratioTenths / 10.0)
                if (!shouldPause) continue
                if (!item.paused) {
                    try {
                        manager.find(Sha1Hash.parseHex(item.hash))?.pause()
                    } catch (_: Exception) {
                    }
                }
                var cleanup: File? = null
                synchronized(lock) {
                    pausedByPolicy.add(item.hash)
                    val rec = records.firstOrNull { it.hash == item.hash }
                    if (rec != null) {
                        rec.paused = true
                        if (rec.published) cleanup = stagedSource(rec)
                    }
                }
                persist()
                cleanup?.let { deleteStaged(it) }
            }
        }
        // Publish finished torrents into the user-visible save location once.
        // Back off after a failure: if MediaProvider is unhealthy, retrying
        // every second only makes the crash loop worse.
        for (item in ui) {
            if (item.finished && !publishing.contains(item.hash)) {
                val record = snapshot.firstOrNull { it.hash == item.hash }
                if (record != null && !record.published) {
                    val lastAttempt = publishAttempts[item.hash] ?: 0L
                    if (System.currentTimeMillis() - lastAttempt < 30_000L) continue
                    publishAttempts[item.hash] = System.currentTimeMillis()
                    publishing.add(item.hash)
                    scope.launch {
                        try {
                            publishFinished(record)
                        } catch (_: Exception) {
                        } finally {
                            publishing.remove(item.hash)
                        }
                    }
                }
            }
        }
    }

    private fun publishFinished(record: Record) {
        val ctx = appContext ?: return
        val source = stagedSource(record) ?: return
        // Publish a copy so seeding can continue from saveDir() when enabled.
        val published = try {
            if (source.isDirectory) {
                Storage.publishDirectory(
                    ctx,
                    source,
                    "Torrents/" + source.name,
                    deleteSource = false
                )
            } else {
                Storage.publishFile(ctx, source, source.name, "Torrents")
            }
        } catch (_: Exception) {
            null
        }
        if (published != null) {
            var keepForSeeding = false
            synchronized(lock) {
                records.firstOrNull { it.hash == record.hash }?.apply {
                    this.published = true
                    publishedPath = published
                    // Seeding is only active while the policy has not stopped it.
                    keepForSeeding = com.pulse.downloadmanager.ui.Prefs.torrentSeedAfterComplete(ctx) &&
                        !pausedByPolicy.contains(record.hash)
                }
            }
            persist()
            if (!keepForSeeding) deleteStaged(source)
            refresh()
        }
    }

    private fun stagedSource(record: Record): File? {
        return try {
            val base = saveDir().canonicalFile
            val root = File(base, record.name)
            val candidate = when {
                root.exists() && root.canonicalFile.parentFile == base -> root
                else -> base.listFiles()?.firstOrNull {
                    it.name == record.name && it.canonicalFile.parentFile == base
                }
            }
            candidate?.takeIf { it.exists() }
        } catch (_: Exception) {
            null
        }
    }

    private fun deleteStaged(source: File) {
        try {
            source.deleteRecursively()
        } catch (_: Exception) {
        }
    }

    private fun persist() {
        val ctx = appContext ?: return
        try {
            val root = JSONObject()
            val arr = JSONArray()
            synchronized(lock) {
                for (r in records) {
                    val o = JSONObject()
                    o.put("hash", r.hash)
                    o.put("name", r.name)
                    o.put("magnet", r.magnet ?: JSONObject.NULL)
                    o.put("torrentFilePath", r.torrentFilePath ?: JSONObject.NULL)
                    o.put("paused", r.paused)
                    o.put("published", r.published)
                    o.put("publishedPath", r.publishedPath ?: JSONObject.NULL)
                    arr.put(o)
                }
            }
            root.put("torrents", arr)
            File(ctx.filesDir, "torrents.json").writeText(root.toString())
        } catch (_: Exception) {
        }
    }

    private fun loadRecords(context: Context) {
        synchronized(lock) {
            records.clear()
            try {
                val file = File(context.filesDir, "torrents.json")
                if (!file.exists()) return
                val root = JSONObject(file.readText())
                val arr = root.optJSONArray("torrents") ?: return
                for (i in 0 until arr.length()) {
                    val o = arr.optJSONObject(i) ?: continue
                    records.add(
                        Record(
                            hash = o.optString("hash"),
                            name = o.optString("name", "torrent"),
                            magnet = if (o.has("magnet") && !o.isNull("magnet")) o.optString("magnet") else null,
                            torrentFilePath = if (o.has("torrentFilePath") && !o.isNull("torrentFilePath")) o.optString("torrentFilePath") else null,
                            paused = o.optBoolean("paused", false),
                            published = o.optBoolean("published", false),
                            publishedPath = if (o.has("publishedPath") && !o.isNull("publishedPath")) o.optString("publishedPath") else null
                        )
                    )
                }
            } catch (_: Exception) {
            }
        }
    }
}
