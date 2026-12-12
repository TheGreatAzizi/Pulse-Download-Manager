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
    val finished: Boolean = false,
    val paused: Boolean = false,
    val stateName: String = ""
)

object TorrentEngine {
    private data class Record(
        val hash: String,
        var name: String,
        val magnet: String?,
        val torrentFilePath: String?,
        var paused: Boolean = false
    )

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var session: SessionManager? = null
    private var appContext: Context? = null
    private val records = ArrayList<Record>()
    private val lock = Any()

    private val _torrents = MutableStateFlow<List<TorrentUi>>(emptyList())
    val torrents: StateFlow<List<TorrentUi>> = _torrents
    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error
    private val _busy = MutableStateFlow(false)
    val busy: StateFlow<Boolean> = _busy

    fun init(context: Context) {
        if (session != null) return
        appContext = context.applicationContext
        loadRecords(context.applicationContext)
        scope.launch {
            try {
                val manager = SessionManager()
                manager.start()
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
                while (true) {
                    delay(1000)
                    refresh()
                }
            } catch (e: Exception) {
                _error.value = e.message ?: e.javaClass.simpleName
            }
        }
    }

    fun addMagnet(magnet: String) {
        val uri = magnet.trim()
        if (!uri.startsWith("magnet:?")) {
            _error.value = "Invalid magnet link"
            return
        }
        launchBusy {
            val manager = requireSession()
            val tmpDir = File(appContext!!.cacheDir, "magnet-tmp").apply { mkdirs() }
            val bytes = manager.fetchMagnet(uri, 30, tmpDir)
                ?: throw IllegalStateException("Timed out fetching torrent metadata")
            val info = TorrentInfo.bdecode(bytes)
            val hash = info.infoHash().toHex().lowercase()
            synchronized(lock) {
                if (records.any { it.hash == hash }) return@launchBusy
                records.add(Record(hash = hash, name = info.name(), magnet = uri, torrentFilePath = null))
            }
            persist()
            manager.download(info, saveDir())
            refresh()
        }
    }

    fun addTorrentBytes(bytes: ByteArray) {
        launchBusy {
            val manager = requireSession()
            val info = TorrentInfo(bytes)
            val hash = info.infoHash().toHex().lowercase()
            val ctx = appContext!!
            val dir = File(ctx.filesDir, "torrent-files").apply { mkdirs() }
            val stored = File(dir, "$hash.torrent")
            if (!stored.exists()) stored.writeBytes(bytes)
            synchronized(lock) {
                if (records.any { it.hash == hash }) return@launchBusy
                records.add(
                    Record(
                        hash = hash,
                        name = info.name(),
                        magnet = null,
                        torrentFilePath = stored.absolutePath
                    )
                )
            }
            persist()
            manager.download(info, saveDir())
            refresh()
        }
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
                val manager = session ?: return@launch
                val handle = manager.find(Sha1Hash.parseHex(hash))
                if (handle == null) {
                    val record = synchronized(lock) { records.firstOrNull { it.hash == hash } }
                    val info = record?.let { loadInfo(it) }
                    if (info != null) manager.download(info, saveDir())
                } else {
                    handle.resume()
                }
                synchronized(lock) { records.firstOrNull { it.hash == hash }?.paused = false }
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

    private fun requireSession(): SessionManager =
        session ?: throw IllegalStateException("Torrent engine is starting, try again in a moment")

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
                    finished = status.isFinished(),
                    paused = record.paused,
                    stateName = status.state().name
                )
            }
        }
        _torrents.value = ui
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
                            paused = o.optBoolean("paused", false)
                        )
                    )
                }
            } catch (_: Exception) {
            }
        }
    }
}
