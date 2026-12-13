package com.pulse.downloadmanager.engine

import android.content.Context
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okio.BufferedSink
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.MulticastSocket
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.Collections
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

data class ShareDevice(
    val id: String,
    val alias: String,
    val deviceModel: String?,
    val deviceType: String?,
    val fingerprint: String,
    val ip: String,
    val port: Int,
    val protocol: String,
    val lastSeen: Long
)

data class ShareFileMeta(
    val id: String,
    val fileName: String,
    val size: Long,
    val fileType: String,
    val sha256: String? = null,
    val modified: String? = null
)

data class ShareIncoming(
    val promptId: String,
    val fromAlias: String,
    val fromFingerprint: String,
    val ip: String,
    val files: List<ShareFileMeta>,
    val totalSize: Long,
    val receivedAt: Long
)

data class ShareTransfer(
    val id: String,
    val direction: String,
    val peerAlias: String,
    val peerIp: String? = null,
    val fileNames: List<String>,
    val totalSize: Long,
    var doneBytes: Long = 0L,
    var status: String,
    var error: String? = null,
    val startedAt: Long = System.currentTimeMillis(),
    var finishedAt: Long? = null,
    var localPath: String? = null
) {
    val progress: Float
        get() = if (totalSize > 0) (doneBytes.toFloat() / totalSize).coerceIn(0f, 1f) else 0f
}

data class ShareHistoryItem(
    val id: String,
    val direction: String,
    val peerAlias: String,
    val fileNames: List<String>,
    val totalSize: Long,
    val status: String,
    val error: String? = null,
    val startedAt: Long,
    val finishedAt: Long? = null,
    val localPath: String? = null
)

data class ShareUiState(
    val running: Boolean = false,
    val error: String? = null,
    val alias: String = "",
    val fingerprint: String = "",
    val ips: List<String> = emptyList(),
    val devices: List<ShareDevice> = emptyList(),
    val incoming: ShareIncoming? = null,
    val transfers: List<ShareTransfer> = emptyList(),
    val history: List<ShareHistoryItem> = emptyList()
)

/**
 * Pulse Share: LocalSend protocol v2 over plain HTTP on the LAN
 * (https://github.com/localsend/protocol). Multicast UDP discovery on
 * 224.0.0.167:53317, HTTP register/prepare-upload/upload endpoints, exactly
 * like the desktop implementation, so phone and desktop find each other and
 * can also exchange files with a real LocalSend app.
 */
object PulseShare {
    const val PORT = 53317
    private const val MULTICAST_ADDR = "224.0.0.167"
    private const val PROTOCOL_VERSION = "2.2"
    private const val PROMPT_TIMEOUT_MS = 90_000L
    private const val DEVICE_TTL_MS = 120_000L

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val executors = Executors.newCachedThreadPool { r ->
        Thread(r, "pulse-share").apply { isDaemon = true }
    }

    val state = MutableStateFlow(ShareUiState())

    @Volatile
    private var appContext: Context? = null

    @Volatile
    private var started = false

    private var alias = "Pulse Phone"
    private var fingerprint: String = UUID.randomUUID().toString()

    private val devices = ConcurrentHashMap<String, ShareDevice>()
    private val transfers = ConcurrentHashMap<String, ShareTransfer>()
    private val history = mutableListOf<ShareHistoryItem>()
    private val sessions = ConcurrentHashMap<String, Session>()
    private val sendCalls = ConcurrentHashMap<String, okhttp3.Call>()
    private val canceledTransfers = ConcurrentHashMap.newKeySet<String>()

    @Volatile
    private var pendingDeferred: CompletableDeferred<Boolean>? = null

    @Volatile
    private var udpSocket: MulticastSocket? = null

    @Volatile
    private var multicastLock: WifiManager.MulticastLock? = null

    private class Session(
        val id: String,
        val peerIp: String,
        val transferId: String,
        val tokens: Map<String, String>,
        val files: List<ShareFileMeta>,
        val dir: File,
        var received: Int = 0,
        var firstPath: String? = null,
        @Volatile var canceled: Boolean = false
    )

    private val trustAllClient: OkHttpClient by lazy {
        val trustManager = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) = Unit
            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) = Unit
            override fun getAcceptedIssuers(): Array<X509Certificate> = arrayOf()
        }
        val sslContext = SSLContext.getInstance("TLS")
        sslContext.init(null, arrayOf(trustManager), SecureRandom())
        OkHttpClient.Builder()
            .sslSocketFactory(sslContext.socketFactory, trustManager)
            .hostnameVerifier { _, _ -> true }
            .connectTimeout(5, java.util.concurrent.TimeUnit.SECONDS)
            .readTimeout(130, java.util.concurrent.TimeUnit.SECONDS)
            .writeTimeout(180, java.util.concurrent.TimeUnit.SECONDS)
            .build()
    }

    private val uploadClient: OkHttpClient
        get() = trustAllClient.newBuilder()
            .readTimeout(10, java.util.concurrent.TimeUnit.MINUTES)
            .build()

    // ------------------------------------------------------------ lifecycle

    fun start(context: Context) {
        if (started) return
        started = true
        appContext = context.applicationContext
        loadPersist()
        state.update {
            it.copy(
                alias = alias,
                fingerprint = fingerprint,
                ips = localIps(),
                history = history.toList()
            )
        }
        scope.launch { runServer() }
        scope.launch { runUdpReceiver() }
        scope.launch { announceLoop() }
    }

    fun currentAlias(): String = state.value.alias.ifBlank { alias }

    private fun prefs() = appContext?.getSharedPreferences("pulse-share", Context.MODE_PRIVATE)

    private fun defaultAlias(): String {
        val model = listOf(Build.MANUFACTURER, Build.MODEL)
            .map { it?.trim().orEmpty() }
            .filter { it.isNotBlank() }
            .joinToString(" ")
        return if (model.isNotBlank()) model.take(40) else "Pulse Phone"
    }

    private fun loadPersist() {
        val p = prefs() ?: return
        fingerprint = p.getString("fingerprint", fingerprint) ?: fingerprint
        alias = p.getString("alias", null)?.takeIf { it.isNotBlank() } ?: defaultAlias()
        val raw = p.getString("history", null)
        if (!raw.isNullOrBlank()) {
            try {
                val arr = JSONArray(raw)
                history.clear()
                for (i in 0 until arr.length()) {
                    val o = arr.getJSONObject(i)
                    val names = mutableListOf<String>()
                    val namesArr = o.optJSONArray("fileNames")
                    if (namesArr != null) for (j in 0 until namesArr.length()) names.add(namesArr.optString(j))
                    history.add(
                        ShareHistoryItem(
                            id = o.optString("id", UUID.randomUUID().toString()),
                            direction = o.optString("direction", "send"),
                            peerAlias = o.optString("peerAlias", ""),
                            fileNames = names,
                            totalSize = o.optLong("totalSize", 0),
                            status = o.optString("status", "completed"),
                            error = o.optString("error").ifBlank { null },
                            startedAt = o.optLong("startedAt", 0),
                            finishedAt = if (o.isNull("finishedAt")) null else o.optLong("finishedAt"),
                            localPath = o.optString("localPath").ifBlank { null }
                        )
                    )
                }
            } catch (_: Exception) {
            }
        }
    }

    private fun savePersist() {
        val p = prefs() ?: return
        val arr = JSONArray()
        history.take(50).forEach { h ->
            val o = JSONObject()
            o.put("id", h.id)
            o.put("direction", h.direction)
            o.put("peerAlias", h.peerAlias)
            val names = JSONArray()
            h.fileNames.forEach { names.put(it) }
            o.put("fileNames", names)
            o.put("totalSize", h.totalSize)
            o.put("status", h.status)
            o.put("error", h.error ?: JSONObject.NULL)
            o.put("startedAt", h.startedAt)
            o.put("finishedAt", h.finishedAt ?: JSONObject.NULL)
            o.put("localPath", h.localPath ?: JSONObject.NULL)
            arr.put(o)
        }
        p.edit()
            .putString("fingerprint", fingerprint)
            .putString("alias", alias)
            .putString("history", arr.toString())
            .apply()
    }

    fun setAlias(newAlias: String) {
        val clean = newAlias.trim().take(40)
        alias = clean.ifBlank { defaultAlias() }
        prefs()?.edit()?.putString("alias", alias)?.apply()
        state.update { it.copy(alias = alias) }
        scope.launch { runCatching { announceOnce() } }
    }

    // ------------------------------------------------------------ state helpers

    private fun localIps(): List<String> {
        return try {
            Collections.list(NetworkInterface.getNetworkInterfaces()).flatMap { iface ->
                if (!iface.isUp || iface.isLoopback) emptyList()
                else Collections.list(iface.inetAddresses).filter { addr ->
                    !addr.isLoopbackAddress && addr is Inet4Address
                }.map { it.hostAddress ?: "" }.filter { it.isNotBlank() }
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun subnetBroadcasts(): List<String> {
        val out = mutableSetOf<String>()
        try {
            for (iface in Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!iface.isUp || iface.isLoopback) continue
                val prefix = iface.interfaceAddresses.firstOrNull {
                    it.address is Inet4Address && it.networkPrefixLength > 0
                } ?: continue
                val ip = (prefix.address as Inet4Address).address
                val maskLen = prefix.networkPrefixLength.toInt()
                if (ip.size != 4) continue
                val broadcast = ByteArray(4)
                for (i in 0..3) {
                    val bits = maskLen - i * 8
                    val maskByte = when {
                        bits >= 8 -> 0xFF
                        bits <= 0 -> 0
                        else -> (0xFF shl (8 - bits)) and 0xFF
                    }
                    broadcast[i] = (ip[i].toInt() or maskByte.inv()).toByte()
                }
                out.add(InetAddress.getByAddress(broadcast).hostAddress ?: continue)
            }
        } catch (_: Exception) {
        }
        return out.toList()
    }

    private fun refreshDevicesState() {
        val now = System.currentTimeMillis()
        val list = devices.values
            .filter { now - it.lastSeen < DEVICE_TTL_MS }
            .sortedByDescending { it.lastSeen }
        state.update { it.copy(devices = list, ips = localIps()) }
    }

    private fun refreshTransfersState() {
        val list = transfers.values
            .filter { it.status !in TERMINAL_STATUSES }
            .sortedByDescending { it.startedAt }
            .map { it.copy() }
        state.update { it.copy(transfers = list) }
    }

    private val TERMINAL_STATUSES = setOf("completed", "failed", "rejected", "canceled")

    private fun finishTransfer(transfer: ShareTransfer, status: String, error: String? = null) {
        synchronized(transfers) {
            if (transfer.status in TERMINAL_STATUSES) return
            transfer.status = status
            transfer.finishedAt = System.currentTimeMillis()
            if (error != null) transfer.error = error
            transfers.remove(transfer.id)
            val item = ShareHistoryItem(
                id = transfer.id,
                direction = transfer.direction,
                peerAlias = transfer.peerAlias,
                fileNames = transfer.fileNames,
                totalSize = transfer.totalSize,
                status = status,
                error = transfer.error,
                startedAt = transfer.startedAt,
                finishedAt = transfer.finishedAt,
                localPath = transfer.localPath
            )
            history.removeAll { it.id == item.id }
            history.add(0, item)
            while (history.size > 50) history.removeAt(history.lastIndex)
        }
        savePersist()
        state.update { it.copy(history = history.toList()) }
        refreshTransfersState()
    }

    private fun upsertDevice(info: JSONObject, ip: String): ShareDevice? {
        val fp = info.optString("fingerprint")
        if (fp.isBlank() || fp == fingerprint || ip.isBlank()) return null
        val device = ShareDevice(
            id = "$fp@$ip",
            alias = info.optString("alias").trim().ifBlank { "Unknown device" }.take(60),
            deviceModel = info.optString("deviceModel").ifBlank { null },
            deviceType = info.optString("deviceType").ifBlank { null },
            fingerprint = fp,
            ip = ip,
            port = info.optInt("port", PORT),
            protocol = if (info.optString("protocol") == "https") "https" else "http",
            lastSeen = System.currentTimeMillis()
        )
        devices[device.id] = device
        refreshDevicesState()
        return device
    }

    // ------------------------------------------------------------ discovery

    private fun infoJson(announce: Boolean? = null): JSONObject {
        val o = JSONObject()
        o.put("alias", alias)
        o.put("version", PROTOCOL_VERSION)
        o.put("deviceModel", Build.MODEL ?: "Android")
        o.put("deviceType", "mobile")
        o.put("fingerprint", fingerprint)
        o.put("port", PORT)
        o.put("protocol", "http")
        o.put("download", false)
        if (announce != null) o.put("announce", announce)
        return o
    }

    private fun responseInfoJson(): JSONObject {
        val o = JSONObject()
        o.put("alias", alias)
        o.put("version", PROTOCOL_VERSION)
        o.put("deviceModel", Build.MODEL ?: "Android")
        o.put("deviceType", "mobile")
        o.put("fingerprint", fingerprint)
        o.put("download", false)
        return o
    }

    fun discoverNow() {
        scope.launch { runCatching { announceOnce() } }
    }

    private fun announceOnce() {
        val payload = infoJson(announce = true).toString().toByteArray(Charsets.UTF_8)
        val targets = mutableSetOf(MULTICAST_ADDR, "255.255.255.255")
        targets.addAll(subnetBroadcasts())
        val group = InetAddress.getByName(MULTICAST_ADDR)
        val socket = udpSocket
        if (socket != null) {
            for (target in targets) {
                runCatching {
                    val addr = InetAddress.getByName(target)
                    socket.send(DatagramPacket(payload, payload.size, addr, PORT))
                }
            }
        } else {
            DatagramSocket().use { tmp ->
                tmp.broadcast = true
                for (target in targets) {
                    runCatching {
                        val addr = InetAddress.getByName(target)
                        tmp.send(DatagramPacket(payload, payload.size, addr, PORT))
                    }
                }
            }
        }
        // Touch multicast group variable so the constant is clearly the group.
        check(group.hostAddress == MULTICAST_ADDR)
    }

    private suspend fun announceLoop() {
        while (true) {
            runCatching { announceOnce() }
            val before = devices.size
            val now = System.currentTimeMillis()
            devices.entries.removeIf { now - it.value.lastSeen >= DEVICE_TTL_MS }
            if (devices.size != before) refreshDevicesState()
            delay(5000)
        }
    }

    private fun runUdpReceiver() {
        val ctx = appContext ?: return
        try {
            val wifi = ctx.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            multicastLock = wifi?.createMulticastLock("pulse-share")?.apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (_: Exception) {
        }
        val socket = try {
            MulticastSocket(PORT).apply { soTimeout = 0 }
        } catch (e: Exception) {
            state.update { it.copy(error = e.message) }
            return
        }
        udpSocket = socket
        try {
            val group = InetAddress.getByName(MULTICAST_ADDR)
            val iface = Collections.list(NetworkInterface.getNetworkInterfaces()).firstOrNull { net ->
                try {
                    net.isUp && net.supportsMulticast() && Collections.list(net.inetAddresses).any { a ->
                        a is Inet4Address && !a.isLoopbackAddress
                    }
                } catch (_: Exception) {
                    false
                }
            }
            if (iface != null) {
                socket.joinGroup(InetSocketAddress(group, PORT), iface)
            } else {
                @Suppress("DEPRECATION")
                socket.joinGroup(group)
            }
        } catch (e: Exception) {
            state.update { it.copy(error = e.message) }
        }
        val buffer = ByteArray(8192)
        while (true) {
            val packet = DatagramPacket(buffer, buffer.size)
            try {
                socket.receive(packet)
            } catch (e: Exception) {
                if (socket.isClosed) break
                continue
            }
            val text = String(packet.data, packet.offset, packet.length, Charsets.UTF_8)
            val info = try {
                JSONObject(text)
            } catch (_: Exception) {
                continue
            }
            val fp = info.optString("fingerprint")
            if (fp.isBlank() || fp == fingerprint) continue
            val senderIp = packet.address?.hostAddress ?: continue
            upsertDevice(info, senderIp)
            if (info.optBoolean("announce", false)) {
                val port = info.optInt("port", PORT)
                val protocol = if (info.optString("protocol") == "https") "https" else "http"
                scope.launch { httpRegisterTo(senderIp, port, protocol) }
                runCatching {
                    val reply = infoJson(announce = false).toString().toByteArray(Charsets.UTF_8)
                    socket.send(DatagramPacket(reply, reply.size, packet.address, PORT))
                }
            }
        }
    }

    private fun httpRegisterTo(ip: String, port: Int, protocol: String) {
        try {
            val body = RequestBody.create(
                "application/json".toMediaType(),
                infoJson().toString()
            )
            val request = Request.Builder()
                .url("$protocol://$ip:$port/api/localsend/v2/register")
                .post(body)
                .build()
            trustAllClient.newCall(request).execute().close()
        } catch (_: Exception) {
        }
    }

    suspend fun probeIp(ipRaw: String): Boolean = withContext(Dispatchers.IO) {
        val ip = ipRaw.trim().removePrefix("http://").removePrefix("https://")
            .split(':', '/')[0].trim()
        if (ip.isBlank() || !ip.matches(Regex("[A-Za-z0-9.\\-]+"))) return@withContext false
        try {
            val body = RequestBody.create("application/json".toMediaType(), infoJson().toString())
            val request = Request.Builder()
                .url("http://$ip:$PORT/api/localsend/v2/register")
                .post(body)
                .build()
            trustAllClient.newCall(request).execute().use { response ->
                if (!response.isSuccessful) return@withContext false
                val text = response.body?.string() ?: return@withContext false
                val json = JSONObject(text)
                upsertDevice(
                    JSONObject(json.toString()).put("port", PORT).put("protocol", "http"),
                    ip
                ) != null
            }
        } catch (_: Exception) {
            false
        }
    }

    // ------------------------------------------------------------ HTTP server

    private fun runServer() {
        val server = ServerSocket()
        server.reuseAddress = true
        try {
            server.bind(InetSocketAddress(PORT))
        } catch (e: Exception) {
            state.update {
                it.copy(
                    running = false,
                    error = "Port $PORT is already in use (another Pulse or LocalSend may be running): ${e.message}"
                )
            }
            return
        }
        state.update { it.copy(running = true, error = null, ips = localIps()) }
        while (true) {
            val client = try {
                server.accept()
            } catch (_: Exception) {
                break
            }
            executors.execute {
                try {
                    handleClient(client)
                } catch (_: Exception) {
                } finally {
                    runCatching { client.close() }
                }
            }
        }
    }

    private fun handleClient(socket: Socket) {
        socket.soTimeout = 300_000
        val input = BufferedInputStream(socket.getInputStream())
        val out: OutputStream = BufferedOutputStream(socket.getOutputStream())
        val headerText = readHeaderBlock(input) ?: return
        val lines = headerText.split("\r\n")
        if (lines.isEmpty()) return
        val parts = lines[0].split(" ")
        if (parts.size < 2) return
        val method = parts[0].uppercase()
        val rawPath = parts[1]
        val headers = mutableMapOf<String, String>()
        for (i in 1 until lines.size) {
            val colon = lines[i].indexOf(':')
            if (colon > 0) {
                headers[lines[i].substring(0, colon).trim().lowercase()] =
                    lines[i].substring(colon + 1).trim()
            }
        }
        val bodyStream: InputStream = when {
            headers["transfer-encoding"]?.contains("chunked", true) == true ->
                ChunkedInputStream(input)
            headers["content-length"] != null ->
                LimitedInputStream(input, headers["content-length"]!!.toLongOrNull() ?: 0L)
            else -> LimitedInputStream(input, 0L)
        }

        val peerIp = socket.inetAddress?.hostAddress?.removePrefix("::ffff:") ?: ""
        val pathOnly = rawPath.substringBefore('?')
        val query = parseQuery(rawPath.substringAfter('?', ""))

        when {
            method == "GET" && pathOnly == "/api/localsend/v2/info" ->
                writeJson(out, 200, responseInfoJson().toString())

            method == "POST" && pathOnly == "/api/localsend/v2/register" -> {
                val body = readLimitedBytes(bodyStream, MAX_JSON_BYTES)
                runCatching { upsertDevice(JSONObject(String(body, Charsets.UTF_8)), peerIp) }
                writeJson(out, 200, responseInfoJson().toString())
            }

            method == "POST" && pathOnly == "/api/localsend/v2/prepare-upload" ->
                handlePrepareUpload(bodyStream, peerIp, out)

            method == "POST" && pathOnly == "/api/localsend/v2/upload" ->
                handleUpload(bodyStream, peerIp, query, out)

            method == "POST" && pathOnly == "/api/localsend/v2/cancel" -> {
                val sessionId = query["sessionId"] ?: ""
                val session = sessions.remove(sessionId)
                if (session != null) {
                    session.canceled = true
                    writeEmpty(out, 200)
                    val transfer = transfers[session.transferId]
                    if (transfer != null) finishTransfer(transfer, "canceled", "Canceled by sender")
                } else {
                    writeEmpty(out, 200)
                }
            }

            else -> writeEmpty(out, 404)
        }
        out.flush()
    }

    private fun handlePrepareUpload(bodyStream: InputStream, peerIp: String, out: OutputStream) {
        val ctx = appContext ?: run {
            writeEmpty(out, 500)
            return
        }
        val body = try {
            JSONObject(String(readLimitedBytes(bodyStream, MAX_JSON_BYTES), Charsets.UTF_8))
        } catch (_: Exception) {
            writeEmpty(out, 400)
            return
        }
        val info = body.optJSONObject("info") ?: JSONObject()
        val filesObj = body.optJSONObject("files") ?: JSONObject()
        val files = mutableListOf<ShareFileMeta>()
        val keys = filesObj.keys()
        while (keys.hasNext()) {
            val f = filesObj.optJSONObject(keys.next()) ?: continue
            val id = f.optString("id")
            if (id.isBlank()) continue
            files.add(
                ShareFileMeta(
                    id = id,
                    fileName = sanitizeFileName(f.optString("fileName", "file")),
                    size = f.optLong("size", 0),
                    fileType = f.optString("fileType", "application/octet-stream"),
                    sha256 = f.optString("sha256").ifBlank { null },
                    modified = f.optJSONObject("metadata")?.optString("modified")?.ifBlank { null }
                )
            )
        }
        val fp = info.optString("fingerprint")
        if (files.isEmpty() || fp.isBlank() || fp == fingerprint) {
            writeEmpty(out, 400)
            return
        }
        if (pendingDeferred != null) {
            writeEmpty(out, 409)
            return
        }
        val incoming = ShareIncoming(
            promptId = UUID.randomUUID().toString(),
            fromAlias = info.optString("alias").trim().ifBlank { "Unknown device" }.take(60),
            fromFingerprint = fp,
            ip = peerIp,
            files = files,
            totalSize = files.sumOf { it.size },
            receivedAt = System.currentTimeMillis()
        )
        val transfer = ShareTransfer(
            id = UUID.randomUUID().toString(),
            direction = "receive",
            peerAlias = incoming.fromAlias,
            peerIp = peerIp,
            fileNames = files.map { it.fileName },
            totalSize = incoming.totalSize,
            status = "waiting"
        )
        transfers[transfer.id] = transfer
        refreshTransfersState()

        val accepted = runBlockingPrompt(incoming)
        if (!accepted) {
            finishTransfer(transfer, "rejected")
            writeEmpty(out, 403)
            return
        }

        val sessionId = UUID.randomUUID().toString()
        val tokens = mutableMapOf<String, String>()
        val tokenObj = JSONObject()
        for (file in files) {
            val token = UUID.randomUUID().toString()
            tokens[file.id] = token
            tokenObj.put(file.id, token)
        }
        val dir = File(ctx.filesDir, "PulseShare/$sessionId").apply { mkdirs() }
        sessions[sessionId] = Session(sessionId, peerIp, transfer.id, tokens, files, dir)
        transfer.status = "transferring"
        refreshTransfersState()
        val response = JSONObject()
        response.put("sessionId", sessionId)
        response.put("files", tokenObj)
        writeJson(out, 200, response.toString())
    }

    /** Blocks a server thread until the user answers the incoming prompt. */
    private fun runBlockingPrompt(incoming: ShareIncoming): Boolean {
        val deferred = CompletableDeferred<Boolean>()
        pendingDeferred = deferred
        state.update { it.copy(incoming = incoming) }
        var accepted = false
        try {
            accepted = kotlinx.coroutines.runBlocking {
                withTimeoutOrNull(PROMPT_TIMEOUT_MS) { deferred.await() } ?: false
            }
        } catch (_: Exception) {
            accepted = false
        } finally {
            if (pendingDeferred === deferred) {
                pendingDeferred = null
                state.update { if (it.incoming?.promptId == incoming.promptId) it.copy(incoming = null) else it }
            }
        }
        return accepted
    }

    fun respond(promptId: String, accept: Boolean): Boolean {
        val deferred = pendingDeferred ?: return false
        if (state.value.incoming?.promptId != promptId) return false
        pendingDeferred = null
        state.update { it.copy(incoming = null) }
        return deferred.complete(accept)
    }

    private fun handleUpload(
        bodyStream: InputStream,
        peerIp: String,
        query: Map<String, String>,
        out: OutputStream
    ) {
        val ctx = appContext ?: run {
            writeEmpty(out, 500)
            return
        }
        val sessionId = query["sessionId"] ?: ""
        val fileId = query["fileId"] ?: ""
        val token = query["token"] ?: ""
        val session = sessions[sessionId]
        if (session == null || session.tokens[fileId] != token || session.peerIp != peerIp) {
            writeEmpty(out, 403)
            return
        }
        val meta = session.files.firstOrNull { it.id == fileId } ?: run {
            writeEmpty(out, 400)
            return
        }
        val transfer = transfers[session.transferId]
        val staged = File(session.dir, meta.fileName)
        val digest = MessageDigest.getInstance("SHA-256")
        var received = 0L
        var lastProgressAt = 0L
        val completedBefore = session.files
            .takeWhile { it.id != meta.id }
            .sumOf { it.size }
        try {
            staged.outputStream().use { fileOut ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val n = bodyStream.read(buffer)
                    if (n < 0) break
                    digest.update(buffer, 0, n)
                    fileOut.write(buffer, 0, n)
                    received += n
                    val now = System.currentTimeMillis()
                    if (transfer != null && now - lastProgressAt > 150) {
                        lastProgressAt = now
                        transfer.doneBytes = minOf(transfer.totalSize, completedBefore + received)
                        refreshTransfersState()
                    }
                }
            }
        } catch (e: Exception) {
            runCatching { staged.delete() }
            if (!session.canceled && transfer != null) {
                finishTransfer(transfer, "failed", e.message)
            }
            writeEmpty(out, 500)
            return
        }

        if (session.canceled) {
            runCatching { staged.delete() }
            writeEmpty(out, 403)
            return
        }
        val hashHex = digest.digest().joinToString("") { "%02x".format(it) }
        if ((meta.size > 0 && received != meta.size) ||
            (!meta.sha256.isNullOrBlank() && !meta.sha256.equals(hashHex, ignoreCase = true))
        ) {
            runCatching { staged.delete() }
            if (transfer != null) finishTransfer(transfer, "failed", "Checksum mismatch")
            writeEmpty(out, 422)
            return
        }

        val published = try {
            Storage.publishFile(ctx, staged, meta.fileName, "Shared")
        } catch (e: Exception) {
            if (transfer != null) finishTransfer(transfer, "failed", e.message)
            writeEmpty(out, 500)
            return
        }
        runCatching { staged.delete() }
        session.received++
        if (session.firstPath == null) session.firstPath = published
        if (transfer != null) {
            transfer.localPath = session.firstPath
            transfer.doneBytes = minOf(transfer.totalSize, completedBefore + received)
            if (session.received >= session.tokens.size) {
                sessions.remove(session.id)
                session.dir.deleteRecursively()
                transfer.doneBytes = transfer.totalSize
                finishTransfer(transfer, "completed")
            } else {
                refreshTransfersState()
            }
        }
        writeEmpty(out, 200)
    }

    // ------------------------------------------------------------ sending

    suspend fun sendFiles(deviceId: String, uris: List<Uri>) {
        val ctx = appContext ?: throw IOException("Share service is not started")
        val device = devices[deviceId] ?: throw IOException("Device is no longer nearby")
        if (uris.isEmpty()) throw IOException("Choose at least one file")

        data class Outgoing(val uri: Uri, val meta: ShareFileMeta)

        val transfer = ShareTransfer(
            id = UUID.randomUUID().toString(),
            direction = "send",
            peerAlias = device.alias,
            peerIp = device.ip,
            fileNames = uris.map { displayName(ctx, it) },
            totalSize = 0,
            status = "preparing"
        )
        transfers[transfer.id] = transfer
        refreshTransfersState()

        var sessionId: String? = null
        var baseUrl: String? = null
        try {
            val outgoing = mutableListOf<Outgoing>()
            var total = 0L
            for (uri in uris) {
                if (canceledTransfers.contains(transfer.id)) throw CancellationException("Canceled")
                val size = uriSize(ctx, uri)
                val sha = withContext(Dispatchers.IO) { sha256Uri(ctx, uri) }
                val meta = ShareFileMeta(
                    id = UUID.randomUUID().toString(),
                    fileName = displayName(ctx, uri),
                    size = size,
                    fileType = mimeForUri(ctx, uri),
                    sha256 = sha
                )
                outgoing.add(Outgoing(uri, meta))
                total += size
            }
            // totalSize is a val on the snapshot class; rebuild the entry.
            val sized = transfer.copy(totalSize = total, status = "waiting")
            transfers[transfer.id] = sized
            transfer.doneBytes = 0
            refreshTransfersState()
            val active = transfers[transfer.id] ?: sized

            val filesObj = JSONObject()
            for (item in outgoing) {
                val f = JSONObject()
                f.put("id", item.meta.id)
                f.put("fileName", item.meta.fileName)
                f.put("size", item.meta.size)
                f.put("fileType", item.meta.fileType)
                f.put("sha256", item.meta.sha256 ?: JSONObject.NULL)
                filesObj.put(item.meta.id, f)
            }
            val prepareBody = JSONObject()
            prepareBody.put("info", infoJson())
            prepareBody.put("files", filesObj)
            val base = "${if (device.protocol == "https") "https" else "http"}://${device.ip}:${device.port}"
            baseUrl = base
            val prepareRequest = Request.Builder()
                .url("$base/api/localsend/v2/prepare-upload")
                .post(RequestBody.create("application/json".toMediaType(), prepareBody.toString()))
                .build()
            val prepareCall = trustAllClient.newCall(prepareRequest)
            sendCalls[transfer.id] = prepareCall
            val prepareResponse = withContext(Dispatchers.IO) { prepareCall.execute() }
            val prepareText = prepareResponse.body?.string()
            prepareResponse.close()
            if (canceledTransfers.contains(transfer.id)) throw CancellationException("Canceled")
            if (prepareResponse.code == 403) {
                finishTransfer(active, "rejected")
                return
            }
            if (!prepareResponse.isSuccessful) {
                throw IOException("Receiver responded ${prepareResponse.code}")
            }
            val prepareJson = JSONObject(prepareText ?: "{}")
            sessionId = prepareJson.optString("sessionId")
            val tokensObj = prepareJson.optJSONObject("files") ?: JSONObject()
            active.status = "transferring"
            refreshTransfersState()

            var completed = 0L
            for (item in outgoing) {
                if (canceledTransfers.contains(transfer.id)) throw CancellationException("Canceled")
                val token = tokensObj.optString(item.meta.id)
                if (token.isBlank()) continue
                val body = object : RequestBody() {
                    override fun contentType(): MediaType =
                        "application/octet-stream".toMediaType()

                    override fun contentLength(): Long = item.meta.size

                    override fun writeTo(sink: BufferedSink) {
                        val input = ctx.contentResolver.openInputStream(item.uri)
                            ?: throw IOException("Cannot open file")
                        input.use { stream ->
                            val buffer = ByteArray(64 * 1024)
                            var sent = 0L
                            var lastAt = 0L
                            while (true) {
                                if (canceledTransfers.contains(transfer.id)) {
                                    throw CancellationException("Canceled")
                                }
                                val n = stream.read(buffer)
                                if (n < 0) break
                                sink.write(buffer, 0, n)
                                sent += n
                                val now = System.currentTimeMillis()
                                if (now - lastAt > 150) {
                                    lastAt = now
                                    active.doneBytes =
                                        minOf(active.totalSize, completed + sent)
                                    refreshTransfersState()
                                }
                            }
                            sink.flush()
                        }
                    }
                }
                val uploadRequest = Request.Builder()
                    .url(
                        "$base/api/localsend/v2/upload?sessionId=$sessionId" +
                            "&fileId=${item.meta.id}&token=$token"
                    )
                    .post(body)
                    .build()
                val call = uploadClient.newCall(uploadRequest)
                sendCalls[transfer.id] = call
                val response = withContext(Dispatchers.IO) { call.execute() }
                response.close()
                if (!response.isSuccessful) {
                    throw IOException("Upload failed (${response.code})")
                }
                completed += item.meta.size
                active.doneBytes = completed
                refreshTransfersState()
            }
            active.doneBytes = active.totalSize
            finishTransfer(active, "completed")
        } catch (e: CancellationException) {
            postCancel(baseUrl, sessionId)
            val active = transfers[transfer.id] ?: transfer
            finishTransfer(active, "canceled", "Canceled")
        } catch (e: Exception) {
            postCancel(baseUrl, sessionId)
            val active = transfers[transfer.id] ?: transfer
            if (canceledTransfers.contains(transfer.id)) {
                finishTransfer(active, "canceled", "Canceled")
            } else {
                finishTransfer(active, "failed", e.message)
            }
            throw e
        } finally {
            sendCalls.remove(transfer.id)
            canceledTransfers.remove(transfer.id)
            refreshTransfersState()
        }
    }

    private fun postCancel(baseUrl: String?, sessionId: String?) {
        if (baseUrl.isNullOrBlank() || sessionId.isNullOrBlank()) return
        scope.launch {
            runCatching {
                val request = Request.Builder()
                    .url("$baseUrl/api/localsend/v2/cancel?sessionId=$sessionId")
                    .post(RequestBody.create(null, ByteArray(0)))
                    .build()
                trustAllClient.newCall(request).execute().close()
            }
        }
    }

    fun cancelTransfer(transferId: String) {
        canceledTransfers.add(transferId)
        sendCalls[transferId]?.cancel()
        // Receiving side: cancel the session so the upload handler aborts.
        val session = sessions.values.firstOrNull { it.transferId == transferId }
        if (session != null) {
            session.canceled = true
            sessions.remove(session.id)
            val transfer = transfers[transferId]
            if (transfer != null) finishTransfer(transfer, "canceled", "Canceled")
        } else {
            val transfer = transfers[transferId]
            if (transfer != null && transfer.direction == "send") {
                finishTransfer(transfer, "canceled", "Canceled")
            }
            refreshTransfersState()
        }
    }

    // ------------------------------------------------------------ file helpers

    fun displayName(context: Context, uri: Uri): String {
        var name: String? = null
        try {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) name = c.getString(0)
            }
        } catch (_: Exception) {
        }
        val raw = name?.takeIf { it.isNotBlank() } ?: uri.lastPathSegment?.substringAfterLast('/') ?: "file"
        return sanitizeFileName(raw)
    }

    fun uriSize(context: Context, uri: Uri): Long {
        var size = -1L
        try {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst() && !c.isNull(0)) size = c.getLong(0)
            }
        } catch (_: Exception) {
        }
        if (size >= 0) return size
        return try {
            context.contentResolver.openAssetFileDescriptor(uri, "r")?.use { it.length } ?: 0L
        } catch (_: Exception) {
            0L
        }
    }

    private fun mimeForUri(context: Context, uri: Uri): String {
        context.contentResolver.getType(uri)?.let { if (it.isNotBlank()) return it }
        val ext = uri.lastPathSegment?.substringAfterLast(".", "")?.lowercase() ?: ""
        return MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
    }

    private fun sha256Uri(context: Context, uri: Uri): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val input = context.contentResolver.openInputStream(uri) ?: throw IOException("Cannot open file")
        input.use { stream ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val n = stream.read(buffer)
                if (n < 0) break
                digest.update(buffer, 0, n)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun sanitizeFileName(name: String): String {
        val base = name.replace('\\', '/').substringAfterLast('/')
        val clean = base.replace(Regex("[\\\\/:*?\"<>|\\u0000-\\u001f]"), "_")
            .trimStart('.')
            .trim()
        return clean.ifBlank { "file" }
    }

    // ------------------------------------------------------------ HTTP helpers

    private val MAX_JSON_BYTES = 1024 * 1024

    private fun readHeaderBlock(input: InputStream): String? {
        val bytes = ByteArrayOutputStream()
        var matched = 0
        val terminator = byteArrayOf('\r'.code.toByte(), '\n'.code.toByte(), '\r'.code.toByte(), '\n'.code.toByte())
        while (true) {
            val b = input.read()
            if (b < 0) return if (bytes.size() > 0) bytes.toString("ISO-8859-1") else null
            bytes.write(b)
            matched = if (b.toByte() == terminator[matched]) matched + 1 else 0
            if (matched == 4) break
            if (bytes.size() > 64 * 1024) return null
        }
        val text = bytes.toString("ISO-8859-1")
        return text.removeSuffix("\r\n\r\n")
    }

    private fun readLimitedBytes(input: InputStream, limit: Int): ByteArray {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        var total = 0
        while (true) {
            val n = input.read(buffer)
            if (n < 0) break
            total += n
            if (total > limit) throw IOException("Request body too large")
            out.write(buffer, 0, n)
        }
        return out.toByteArray()
    }

    private fun parseQuery(query: String): Map<String, String> {
        if (query.isBlank()) return emptyMap()
        val out = mutableMapOf<String, String>()
        for (pair in query.split('&')) {
            val idx = pair.indexOf('=')
            if (idx >= 0) {
                out[java.net.URLDecoder.decode(pair.substring(0, idx), "UTF-8")] =
                    java.net.URLDecoder.decode(pair.substring(idx + 1), "UTF-8")
            } else if (pair.isNotBlank()) {
                out[java.net.URLDecoder.decode(pair, "UTF-8")] = ""
            }
        }
        return out
    }

    private fun writeJson(out: OutputStream, code: Int, body: String) {
        val payload = body.toByteArray(Charsets.UTF_8)
        val reason = reasonFor(code)
        val head = "HTTP/1.1 $code $reason\r\n" +
            "Content-Type: application/json; charset=utf-8\r\n" +
            "Content-Length: ${payload.size}\r\n" +
            "Connection: close\r\n\r\n"
        out.write(head.toByteArray(Charsets.ISO_8859_1))
        out.write(payload)
    }

    private fun writeEmpty(out: OutputStream, code: Int) {
        val head = "HTTP/1.1 $code ${reasonFor(code)}\r\n" +
            "Content-Length: 0\r\nConnection: close\r\n\r\n"
        out.write(head.toByteArray(Charsets.ISO_8859_1))
    }

    private fun reasonFor(code: Int): String = when (code) {
        200 -> "OK"
        400 -> "Bad Request"
        403 -> "Forbidden"
        404 -> "Not Found"
        409 -> "Conflict"
        422 -> "Unprocessable Entity"
        500 -> "Internal Server Error"
        else -> "Status"
    }

    private class LimitedInputStream(
        private val underlying: InputStream,
        private var remaining: Long
    ) : InputStream() {
        override fun read(): Int {
            if (remaining <= 0) return -1
            val b = underlying.read()
            if (b >= 0) remaining--
            return b
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (remaining <= 0) return -1
            val want = minOf(len.toLong(), remaining).toInt()
            val n = underlying.read(b, off, want)
            if (n > 0) remaining -= n
            return n
        }

        override fun close() = underlying.close()
    }

    private class ChunkedInputStream(private val underlying: InputStream) : InputStream() {
        private var remainingInChunk = 0L
        private var finished = false
        private val single = ByteArray(1)

        override fun read(): Int {
            val n = read(single, 0, 1)
            return if (n < 0) -1 else single[0].toInt() and 0xFF
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (finished) return -1
            if (remainingInChunk <= 0L) {
                val size = readChunkSize()
                if (size <= 0L) {
                    finished = true
                    return -1
                }
                remainingInChunk = size
            }
            val want = minOf(len.toLong(), remainingInChunk).toInt()
            val n = underlying.read(b, off, want)
            if (n < 0) {
                finished = true
                return -1
            }
            remainingInChunk -= n
            if (remainingInChunk == 0L) {
                // Consume the CRLF after the chunk data.
                underlying.read()
                underlying.read()
            }
            return n
        }

        private fun readChunkSize(): Long {
            val line = StringBuilder()
            while (true) {
                val b = underlying.read()
                if (b < 0) return -1
                if (b == '\n'.code) break
                if (b != '\r'.code) line.append(b.toChar())
                if (line.length > 32) return -1
            }
            val hex = line.toString().substringBefore(';').trim()
            return hex.toLongOrNull(16) ?: -1
        }

        override fun close() = underlying.close()
    }
}
