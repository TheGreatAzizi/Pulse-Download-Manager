package com.pulse.downloadmanager.engine

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.net.URLEncoder

data class MangaItem(
    val slug: String,
    val sourceId: String?,
    val title: String,
    val description: String,
    val status: String?,
    val year: Int?,
    val tags: List<String>,
    val coverUrl: String?
)

data class MangaChapter(
    val key: String,
    val name: String,
    val pages: Int
)

data class MangaDetails(
    val item: MangaItem,
    val authors: List<String>,
    val chapters: List<MangaChapter>
)

object ManhwaEngine {
    private const val API = "https://api.asurascans.com/api/series"
    private const val USER_AGENT = "Pulse-Download-Manager/1.0"
    private const val REFERER = "https://asurascans.com/"

    suspend fun search(query: String): List<MangaItem> = withContext(Dispatchers.IO) {
        val term = query.trim().lowercase()
        if (term.isBlank()) {
            val page = api("$API?sort=newest&order=desc&limit=20&offset=0")
            return@withContext parseItems(page)
        }
        // The listing endpoint ignores title filters, so walk the catalogue
        // like the desktop app, bounded to the first 40 pages on mobile.
        val first = api("$API?sort=newest&order=desc&limit=20&offset=0")
        val meta = first.optJSONObject("meta")
        val total = meta?.optInt("total", 0) ?: 0
        val pageSize = meta?.optInt("per_page", 20)?.takeIf { it > 0 } ?: 20
        val pages = ((total + pageSize - 1) / pageSize).coerceIn(1, 40)
        val batches = ArrayList<List<MangaItem>>()
        batches.add(parseItemsRaw(first))
        var start = 1
        while (start < pages) {
            val batchStart = start
            val results = coroutineScope {
                (batchStart until minOf(batchStart + 4, pages)).map { pageIndex ->
                    async {
                        try {
                            parseItemsRaw(api("$API?sort=newest&order=desc&limit=$pageSize&offset=${pageIndex * pageSize}"))
                        } catch (_: Exception) {
                            emptyList()
                        }
                    }
                }.awaitAll()
            }
            batches.addAll(results)
            start += 4
        }
        val words = term.split(Regex("\\s+")).filter { it.isNotBlank() }
        batches.flatten()
            .filter { item ->
                val text = "${item.title} ${item.slug} ${item.description}".lowercase()
                words.all { text.contains(it) }
            }
            .take(20)
    }

    suspend fun details(slug: String, sourceId: String?): MangaDetails = withContext(Dispatchers.IO) {
        coroutineScope {
            val infoDeferred = async {
                val primary = if (!sourceId.isNullOrBlank()) sourceId else slug
                val root = try {
                    api("$API/${enc(primary)}")
                } catch (e: Exception) {
                    if (sourceId.isNullOrBlank() || primary == slug) throw e
                    api("$API/${enc(slug)}")
                }
                val series = root.optJSONObject("data")?.optJSONObject("series") ?: root.optJSONObject("series")
                series ?: throw IllegalStateException("Series details were not returned.")
            }
            val feedDeferred = async {
                api("$API/${enc(slug)}/chapters")
            }
            val series = infoDeferred.await()
            val feed = feedDeferred.await()
            val item = parseSeries(series)
            val authors = listOfNotNull(series.optString("author").ifBlank { null }, series.optString("artist").ifBlank { null })
            val chapters = ArrayList<MangaChapter>()
            val arr = feed.optJSONArray("data") ?: return@coroutineScope MangaDetails(item, authors, emptyList())
            for (i in 0 until arr.length()) {
                val ch = arr.optJSONObject(i) ?: continue
                if (ch.optBoolean("is_premium", false)) continue
                val number = if (ch.has("number") && !ch.isNull("number")) ch.opt("number")?.toString() else null
                val key = number ?: ch.optString("slug").ifBlank { ch.optString("id") }
                if (key.isBlank()) continue
                val titlePart = ch.optString("title")
                val name = if (number != null && titlePart.isNotBlank()) "Chapter $number - $titlePart" else "Chapter ${number ?: titlePart.ifBlank { key }}"
                chapters.add(MangaChapter(key = key, name = name, pages = ch.optInt("page_count", 0)))
            }
            MangaDetails(item = item, authors = authors, chapters = chapters)
        }
    }

    suspend fun chapterPages(slug: String, chapterKey: String): List<String> = withContext(Dispatchers.IO) {
        val root = api("$API/${enc(slug)}/chapters/${enc(chapterKey)}")
        val data = root.optJSONObject("data")
        if (!data?.optString("access_gate").isNullOrBlank()) {
            throw IllegalStateException("This chapter is not available for download.")
        }
        val pages = data?.optJSONObject("chapter")?.optJSONArray("pages")
        val out = ArrayList<String>()
        if (pages != null) {
            for (i in 0 until pages.length()) {
                val p = pages.optJSONObject(i) ?: continue
                val url = p.optString("url")
                if (url.startsWith("http")) out.add(url)
            }
        }
        if (out.isEmpty()) throw IllegalStateException("This chapter returned no pages.")
        out
    }

    suspend fun downloadChapter(
        details: MangaDetails,
        chapter: MangaChapter,
        onProgress: (done: Int, total: Int) -> Unit
    ): File = withContext(Dispatchers.IO) {
        val pages = chapterPages(details.item.slug, chapter.key)
        val root = File(DownloadEngine.downloadDir(), "Manhwa/${sanitize(details.item.title)}/${sanitize(chapter.name)}")
        root.mkdirs()
        pages.forEachIndexed { index, url ->
            val ext = url.substringBefore('?').substringAfterLast(".", "jpg").take(5)
                .ifBlank { "jpg" }
            val target = File(root, "%02d.%s".format(index + 1, ext))
            if (!target.exists() || target.length() == 0L) {
                var lastError: Exception? = null
                var done = false
                var attempt = 0
                while (!done && attempt < 3) {
                    attempt++
                    try {
                        val request = Request.Builder()
                            .url(url)
                            .header("User-Agent", USER_AGENT)
                            .header("Referer", REFERER)
                            .build()
                        HttpUtil.client.newCall(request).execute().use { resp ->
                            if (!resp.isSuccessful) throw IllegalStateException("Image HTTP ${resp.code}")
                            val bytes = resp.body?.bytes() ?: throw IllegalStateException("Empty image")
                            target.writeBytes(bytes)
                        }
                        done = true
                    } catch (e: Exception) {
                        lastError = e
                        if (attempt < 3) kotlinx.coroutines.delay(600L * attempt)
                    }
                }
                if (!done) throw lastError ?: IllegalStateException("Image download failed")
            }
            onProgress(index + 1, pages.size)
        }
        root
    }

    /** Downloads every page of a chapter through the shared task list so it shows in Downloads and notifications. */
    fun enqueueChapter(details: MangaDetails, chapter: MangaChapter) {
        DownloadEngine.addManhwaChapter(
            title = "${details.item.title} - ${chapter.name}",
            folder = "Manhwa/${sanitize(details.item.title)}/${sanitize(chapter.name)}",
            seriesTitle = details.item.title,
            slug = details.item.slug,
            sourceId = details.item.sourceId,
            chapterKey = chapter.key,
            chapterName = chapter.name,
            fetch = { onProgress ->
                downloadChapter(details, chapter, onProgress)
            }
        )
    }

    suspend fun readChapter(slug: String, chapterKey: String): List<String> = chapterPages(slug, chapterKey)


    private fun api(url: String): JSONObject {
        val text = HttpUtil.getString(url, mapOf("Accept" to "application/json", "User-Agent" to USER_AGENT))
        return JSONObject(text)
    }

    private fun parseItems(root: JSONObject): List<MangaItem> = parseItemsRaw(root)

    private fun parseItemsRaw(root: JSONObject): List<MangaItem> {
        val arr = root.optJSONArray("data") ?: return emptyList()
        val out = ArrayList<MangaItem>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            out.add(parseSeries(o))
        }
        return out
    }

    private fun parseSeries(o: JSONObject): MangaItem {
        val tags = ArrayList<String>()
        val type = o.optString("type")
        if (type.isNotBlank()) tags.add(type)
        val genres = o.optJSONArray("genres")
        if (genres != null) {
            for (i in 0 until minOf(genres.length(), 8)) {
                val g = genres.optJSONObject(i)
                val name = g?.optString("name") ?: genres.optString(i)
                if (name.isNotBlank()) tags.add(name)
            }
        }
        return MangaItem(
            slug = o.optString("slug"),
            sourceId = if (o.has("id") && !o.isNull("id")) o.opt("id")?.toString() else null,
            title = o.optString("title"),
            description = cleanHtml(o.optString("description")),
            status = o.optString("status").ifBlank { null },
            year = if (o.has("release_year") && !o.isNull("release_year")) o.optInt("release_year") else null,
            tags = tags.take(8),
            coverUrl = listOf(o.optString("cover"), o.optString("cover_url"), o.optString("cover_image"))
                .firstOrNull { it.startsWith("http") }
        )
    }

    private fun cleanHtml(value: String): String =
        value.replace(Regex("<[^>]*>"), " ").replace(Regex("\\s+"), " ").trim()

    private fun enc(value: String): String = URLEncoder.encode(value, "UTF-8")

    private fun sanitize(raw: String): String =
        raw.replace(Regex("[/\\\\:*?\"<>|\\u0000-\\u001f]"), "_").trim().ifBlank { "download" }
}
