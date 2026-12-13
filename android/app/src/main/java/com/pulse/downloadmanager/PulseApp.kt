package com.pulse.downloadmanager

import android.app.Application
import com.pulse.downloadmanager.engine.DownloadEngine
import com.pulse.downloadmanager.engine.FtpEngine
import com.pulse.downloadmanager.engine.PodcastPlayer
import com.pulse.downloadmanager.engine.TorrentEngine
import com.pulse.downloadmanager.engine.YoutubeEngine
import com.pulse.downloadmanager.ui.Prefs
import java.net.URI

class PulseApp : Application() {
    override fun onCreate() {
        super.onCreate()
        applyProxy()
        DownloadEngine.init(this)
        FtpEngine.init(this)
        PodcastPlayer.init(this)
        YoutubeEngine.init(this)
        TorrentEngine.init(this)
    }

    /**
     * Applies the user's proxy (Settings → Proxy) to the process-wide Java
     * proxy selector, which OkHttp clients use by default. Takes effect on
     * the next app start, like the desktop app's proxy setting.
     */
    private fun applyProxy() {
        val raw = Prefs.proxy(this).trim()
        val keys = listOf(
            "http.proxyHost", "http.proxyPort", "https.proxyHost", "https.proxyPort",
            "socksProxyHost", "socksProxyPort", "http.nonProxyHosts"
        )
        try {
            val uri = URI(if (raw.contains("://")) raw else "http://$raw")
            val host = uri.host ?: return
            val port = if (uri.port > 0) uri.port else 8080
            if (uri.scheme.startsWith("socks", ignoreCase = true)) {
                System.setProperty("socksProxyHost", host)
                System.setProperty("socksProxyPort", port.toString())
            } else {
                System.setProperty("http.proxyHost", host)
                System.setProperty("http.proxyPort", port.toString())
                System.setProperty("https.proxyHost", host)
                System.setProperty("https.proxyPort", port.toString())
            }
            System.setProperty("http.nonProxyHosts", "localhost|127.*|[::1]")
        } catch (_: Exception) {
            keys.forEach { System.clearProperty(it) }
        }
        if (raw.isBlank()) keys.forEach { System.clearProperty(it) }
    }
}
