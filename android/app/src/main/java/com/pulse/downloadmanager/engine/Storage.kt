package com.pulse.downloadmanager.engine

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import androidx.documentfile.provider.DocumentFile
import com.pulse.downloadmanager.ui.Prefs
import java.io.File
import java.io.IOException
import java.io.InputStream

/**
 * Publishes finished downloads to user-visible storage.
 *
 * Downloads are staged in app-private storage while they run (parts, torrent
 * data, yt-dlp output). On completion the finished file is copied to either
 * the folder the user picked with the system picker (persisted SAF tree) or
 * the public Downloads/Pulse folder via MediaStore (API 29+) / the legacy
 * Downloads directory (API 26-28, permission permitting).
 */
object Storage {
    private const val PREFS = "pulse-settings"
    private const val KEY_TREE = "save_tree_uri"
    const val DEFAULT_LABEL = "Download/Pulse"

    fun stagingDir(context: Context): File {
        // Internal storage on purpose: engines (libtorrent above all) open
        // many files concurrently in here. On Android 16 / HyperOS the
        // MediaProvider FUSE daemon crashes under that load
        // (pf_open NodeTracker check) and the system then kills this
        // process when the FUSE volume remounts. Internal files bypass
        // FUSE entirely; finished files are still published to
        // Downloads/Pulse through MediaStore by publishFile.
        return File(context.filesDir, "PulseParts").apply { mkdirs() }
    }

    fun customTree(context: Context): DocumentFile? {
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(KEY_TREE, null) ?: return null
        return try {
            DocumentFile.fromTreeUri(context, Uri.parse(raw))
        } catch (_: Exception) {
            null
        }
    }

    fun setCustomTree(context: Context, uri: Uri?) {
        val editor = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        if (uri == null) editor.remove(KEY_TREE) else editor.putString(KEY_TREE, uri.toString())
        editor.apply()
    }

    fun locationLabel(context: Context): String {
        val tree = customTree(context) ?: return DEFAULT_LABEL
        return tree.name ?: tree.uri.lastPathSegment ?: DEFAULT_LABEL
    }

    fun hasCustomTree(context: Context): Boolean = customTree(context) != null

    /**
     * Copies [source] into the chosen destination and returns the published
     * location (a content URI string, or a filesystem path on the legacy
     * fallback). Throws on failure so callers can keep the staged file.
     */
    fun publishFile(context: Context, source: File, displayName: String, subFolder: String = ""): String {
        val mime = mimeForName(displayName)
        source.inputStream().use { input ->
            return publishStream(context, input, displayName, subFolder, mime)
        }
    }

    fun publishStream(
        context: Context,
        input: InputStream,
        displayName: String,
        subFolder: String,
        mime: String
    ): String {
        val targetSubFolder = effectiveSubFolder(context, displayName, subFolder)
        val tree = customTree(context)
        if (tree != null) {
            return publishToTree(context, tree, input, displayName, targetSubFolder, mime)
        }
        return if (Build.VERSION.SDK_INT >= 29) {
            publishToMediaStore(context, input, displayName, targetSubFolder, mime)
        } else {
            publishLegacy(context, input, displayName, targetSubFolder)
        }
    }

    private val VIDEO_EXT = setOf(
        "mp4", "mkv", "webm", "avi", "mov", "flv", "m4v", "ts", "wmv", "mpg", "mpeg"
    )
    private val AUDIO_EXT = setOf("mp3", "m4a", "aac", "flac", "ogg", "opus", "wav", "wma")
    private val IMAGE_EXT = setOf("jpg", "jpeg", "png", "gif", "webp", "bmp", "svg", "avif")
    private val ARCHIVE_EXT = setOf("zip", "rar", "7z", "tar", "gz", "xz", "bz2", "iso")
    private val DOC_EXT = setOf("pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "epub")
    private val APP_EXT = setOf("exe", "msi", "apk", "dmg", "deb", "rpm", "appimage")

    /** Mirrors the desktop categoryFor mapping so folder names match across platforms. */
    fun categoryFor(fileName: String): String {
        val ext = fileName.substringAfterLast('.', "").lowercase()
        return when (ext) {
            in VIDEO_EXT -> "video"
            in AUDIO_EXT -> "audio"
            in IMAGE_EXT -> "image"
            in ARCHIVE_EXT -> "archive"
            in DOC_EXT -> "document"
            in APP_EXT -> "app"
            else -> "other"
        }
    }

    /**
     * Adds the type folder (`video/`, `audio/`, ...) in front of the requested
     * sub-folder when auto-organize is on. Existing group folders such as
     * "Audio" or "Video" that already match the category are left alone.
     */
    fun effectiveSubFolder(context: Context, displayName: String, subFolder: String): String {
        if (!Prefs.autoOrganize(context)) return subFolder
        val clean = subFolder.trim('/')
        val category = categoryFor(displayName)
        if (clean.isBlank()) return category
        val first = clean.substringBefore('/')
        if (first.equals(category, ignoreCase = true)) return clean
        return "$category/$clean"
    }

    private fun publishToTree(
        context: Context,
        tree: DocumentFile,
        input: InputStream,
        displayName: String,
        subFolder: String,
        mime: String
    ): String {
        var dir = tree
        for (segment in subFolder.split('/').filter { it.isNotBlank() }) {
            dir = dir.findFile(segment) ?: dir.createDirectory(segment)
                ?: throw IOException("Cannot create folder $segment")
        }
        var name = displayName
        var existing = dir.findFile(name)
        var counter = 1
        while (existing != null) {
            name = suffixed(displayName, counter)
            existing = dir.findFile(name)
            counter++
        }
        val created = dir.createFile(mime, name) ?: throw IOException("Cannot create file $name")
        val stream = context.contentResolver.openOutputStream(created.uri)
            ?: throw IOException("Cannot open output for $name")
        try {
            input.copyTo(stream)
        } catch (e: Exception) {
            try {
                context.contentResolver.delete(created.uri, null, null)
            } catch (_: Exception) {
            }
            throw e
        } finally {
            stream.close()
        }
        return created.uri.toString()
    }

    private fun publishToMediaStore(
        context: Context,
        input: InputStream,
        displayName: String,
        subFolder: String,
        mime: String
    ): String {
        val resolver = context.contentResolver
        val relativePath = buildString {
            append(Environment.DIRECTORY_DOWNLOADS)
            append("/Pulse")
            val cleanSub = subFolder.trim('/')
            if (cleanSub.isNotBlank()) {
                append('/')
                append(cleanSub)
            }
        }
        var name = displayName
        var counter = 1
        while (mediaStoreNameExists(context, name, relativePath)) {
            name = suffixed(displayName, counter)
            counter++
        }
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, name)
            put(MediaStore.Downloads.MIME_TYPE, mime)
            put(MediaStore.Downloads.RELATIVE_PATH, relativePath)
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: throw IOException("MediaStore insert failed")
        try {
            val stream = resolver.openOutputStream(uri) ?: throw IOException("Cannot open MediaStore output")
            stream.use { input.copyTo(it) }
        } catch (e: Exception) {
            try {
                resolver.delete(uri, null, null)
            } catch (_: Exception) {
            }
            throw e
        }
        return uri.toString()
    }

    private fun mediaStoreNameExists(context: Context, name: String, relativePath: String): Boolean {
        return try {
            val projection = arrayOf(MediaStore.Downloads._ID)
            val selection = "${MediaStore.Downloads.DISPLAY_NAME}=? AND ${MediaStore.Downloads.RELATIVE_PATH}=?"
            context.contentResolver.query(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                projection,
                selection,
                arrayOf(name, "$relativePath/"),
                null
            )?.use { cursor -> cursor.count > 0 } ?: false
        } catch (_: Exception) {
            false
        }
    }

    @Suppress("DEPRECATION")
    private fun publishLegacy(
        context: Context,
        input: InputStream,
        displayName: String,
        subFolder: String
    ): String {
        val base = File(
            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
            "Pulse"
        )
        val dir = if (subFolder.isBlank()) base else File(base, subFolder.trim('/'))
        dir.mkdirs()
        var target = File(dir, displayName)
        var counter = 1
        while (target.exists()) {
            target = File(dir, suffixed(displayName, counter))
            counter++
        }
        target.outputStream().use { input.copyTo(it) }
        return target.absolutePath
    }

    /** True when a file with this name already exists in the published folder. */
    fun existsPublished(context: Context, subFolder: String, displayName: String): Boolean {
        val targetSubFolder = effectiveSubFolder(context, displayName, subFolder)
        val tree = customTree(context)
        if (tree != null) {
            var dir: DocumentFile = tree
            for (segment in targetSubFolder.split('/').filter { it.isNotBlank() }) {
                val next = dir.findFile(segment) ?: return false
                dir = next
            }
            return dir.findFile(displayName) != null
        }
        return if (Build.VERSION.SDK_INT >= 29) {
            val relativePath = buildString {
                append(Environment.DIRECTORY_DOWNLOADS)
                append("/Pulse")
                val cleanSub = targetSubFolder.trim('/')
                if (cleanSub.isNotBlank()) {
                    append('/')
                    append(cleanSub)
                }
            }
            mediaStoreNameExists(context, displayName, relativePath)
        } else {
            val base = File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                "Pulse"
            )
            File(
                if (targetSubFolder.isBlank()) base else File(base, targetSubFolder.trim('/')),
                displayName
            ).exists()
        }
    }

    fun publishDirectory(
        context: Context,
        sourceDir: File,
        rootName: String,
        deleteSource: Boolean = true
    ): String? {
        var first: String? = null
        sourceDir.walkTopDown().filter { it.isFile }.forEach { file ->
            val relative = file.relativeTo(sourceDir).path.replace('\\', '/')
            val parent = relative.substringBeforeLast('/', "")
            val sub = if (parent.isBlank()) rootName else "$rootName/$parent"
            val published = publishFile(context, file, file.name, sub)
            if (first == null) first = published
            if (deleteSource) file.delete()
        }
        if (deleteSource) {
            // Remove now-empty directories bottom-up.
            sourceDir.walkBottomUp().filter { it.isDirectory }.forEach { it.delete() }
        }
        return first
    }

    private fun suffixed(name: String, counter: Int): String {
        val ext = name.substringAfterLast(".", "")
        return if (ext.isBlank() || ext.length > 10) {
            "$name ($counter)"
        } else {
            val base = name.dropLast(ext.length + 1)
            "$base ($counter).$ext"
        }
    }

    private fun mimeForName(name: String): String {
        val ext = name.substringAfterLast(".", "").lowercase()
        MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)?.let { return it }
        return "application/octet-stream"
    }
}
