package com.pulse.downloadmanager.engine

import android.content.Context
import android.webkit.CookieManager
import java.io.File
import java.io.InputStream

/**
 * YouTube cookies for yt-dlp on Android. Browser cookie databases cannot be
 * read directly, so the user either signs in inside the built-in WebView
 * (cookies are exported from CookieManager) or imports a cookies.txt file.
 * The file is stored in app-private storage and passed with `--cookies`.
 */
object YoutubeCookies {
    fun file(context: Context): File = File(context.filesDir, "youtube-cookies.txt")

    fun hasCookies(context: Context): Boolean {
        val f = file(context)
        return f.exists() && f.length() > 0
    }

    fun clear(context: Context) {
        file(context).delete()
    }

    fun exportFromWebView(context: Context): Int {
        val manager = CookieManager.getInstance()
        val hosts = listOf(
            "https://www.youtube.com" to ".youtube.com",
            "https://youtube.com" to ".youtube.com",
            "https://m.youtube.com" to ".youtube.com",
            "https://music.youtube.com" to ".youtube.com",
            "https://www.google.com" to ".google.com",
            "https://google.com" to ".google.com",
            "https://accounts.google.com" to ".google.com"
        )
        val seen = HashSet<String>()
        val lines = ArrayList<String>()
        for ((url, domain) in hosts) {
            val raw = try {
                manager.getCookie(url)
            } catch (_: Exception) {
                null
            } ?: continue
            for (part in raw.split(";")) {
                val trimmed = part.trim()
                val eq = trimmed.indexOf('=')
                if (eq <= 0) continue
                val name = trimmed.substring(0, eq).trim()
                val value = trimmed.substring(eq + 1).trim()
                if (name.isBlank()) continue
                val key = "$domain\t$name"
                if (seen.add(key)) {
                    lines.add("$domain\tTRUE\t/\tTRUE\t0\t$name\t$value")
                }
            }
        }
        if (lines.isEmpty()) return 0
        file(context).writeText("# Netscape HTTP Cookie File\n" + lines.joinToString("\n") + "\n")
        return lines.size
    }

    fun importFrom(context: Context, input: InputStream): Int {
        val bytes = input.readBytes()
        if (bytes.isEmpty()) return 0
        file(context).writeBytes(bytes)
        val text = bytes.toString(Charsets.UTF_8)
        return text.lineSequence().count { line ->
            val trimmed = line.trim()
            trimmed.isNotEmpty() && !trimmed.startsWith("#")
        }
    }
}
