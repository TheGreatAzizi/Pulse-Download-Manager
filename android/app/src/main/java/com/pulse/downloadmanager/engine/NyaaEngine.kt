package com.pulse.downloadmanager.engine

import android.net.Uri
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.net.URLEncoder

data class NyaaItem(
    val id: String,
    val title: String,
    val torrentUrl: String,
    val viewUrl: String,
    val publishedAt: String,
    val seeders: Int,
    val leechers: Int,
    val downloads: Int,
    val infoHash: String,
    val category: String,
    val size: String,
    val trusted: Boolean
)

/** Port of the desktop Nyaa RSS reader (src/main/nyaa.ts). */
object NyaaEngine {
    private const val RSS = "https://nyaa.si/?page=rss"

    suspend fun feed(query: String): List<NyaaItem> = withContext(Dispatchers.IO) {
        val url = if (query.trim().isBlank()) {
            RSS
        } else {
            "$RSS&q=${URLEncoder.encode(query.trim(), "UTF-8")}"
        }
        val xml = HttpUtil.getString(url, mapOf("User-Agent" to "Pulse Android"))
        val itemRegex = Regex("<item>([\\s\\S]*?)</item>", RegexOption.IGNORE_CASE)
        val out = ArrayList<NyaaItem>()
        itemRegex.findAll(xml).forEachIndexed { index, match ->
            val block = match.groupValues[1]
            val link = value(block, "link")
            val guid = value(block, "guid")
            val viewUrl = guid.ifBlank { if (Regex("/view/", RegexOption.IGNORE_CASE).containsMatchIn(link)) link else "" }
            val idFromView = Regex("/view/(\\d+)").find(viewUrl)?.groupValues?.get(1)
            val id = idFromView ?: index.toString()
            val title = value(block, "title")
            val infoHash = value(block, "infoHash")
            val torrentUrl = value(block, "magnet")
                .ifBlank { magnet(infoHash, title) }
                .ifBlank { attribute(block, "enclosure", "url") }
                .ifBlank { value(block, "download") }
                .ifBlank { if (Regex("/download/[^\\s<]+\\.torrent", RegexOption.IGNORE_CASE).containsMatchIn(link)) link else "" }
                .ifBlank { if (idFromView != null) "https://nyaa.si/download/$id.torrent" else "" }
            if (title.isNotBlank() && torrentUrl.isNotBlank()) {
                out.add(
                    NyaaItem(
                        id = id,
                        title = title,
                        torrentUrl = torrentUrl,
                        viewUrl = viewUrl,
                        publishedAt = value(block, "pubDate"),
                        seeders = number(value(block, "seeders")),
                        leechers = number(value(block, "leechers")),
                        downloads = number(value(block, "downloads")),
                        infoHash = infoHash,
                        category = value(block, "category"),
                        size = value(block, "size"),
                        trusted = value(block, "trusted").equals("yes", true)
                    )
                )
            }
        }
        out
    }

    private fun value(block: String, tag: String): String {
        val regex = Regex("<(?:(?:nyaa):)?$tag(?:\\s[^>]*)?>([\\s\\S]*?)</(?:(?:nyaa):)?$tag\\s*>", RegexOption.IGNORE_CASE)
        return decode(regex.find(block)?.groupValues?.get(1) ?: "")
    }

    private fun attribute(block: String, tag: String, name: String): String {
        val regex = Regex("<$tag\\b[^>]*\\b$name=[\"']([^\"']+)[\"']", RegexOption.IGNORE_CASE)
        return decode(regex.find(block)?.groupValues?.get(1) ?: "")
    }

    private fun decode(input: String): String =
        input.replace(Regex("<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>")) { it.groupValues[1] }
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")
            .replace("&apos;", "'")
            .trim()

    private fun number(input: String): Int = input.trim().toIntOrNull() ?: 0

    private fun magnet(infoHash: String, title: String): String {
        val hash = infoHash.trim().replace(Regex("\\s+"), "")
        if (!Regex("^[a-f\\d]{40}$", RegexOption.IGNORE_CASE).matches(hash)) return ""
        return "magnet:?xt=urn:btih:${hash.lowercase()}&dn=${Uri.encode(title)}"
    }
}
