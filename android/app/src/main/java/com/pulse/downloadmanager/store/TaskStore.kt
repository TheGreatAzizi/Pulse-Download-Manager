package com.pulse.downloadmanager.store

import android.content.Context
import com.pulse.downloadmanager.model.Segment
import com.pulse.downloadmanager.model.TaskItem
import com.pulse.downloadmanager.model.TaskStatus
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Persists the task list as JSON in app-private storage. Segment offsets are
 * saved with the tasks so a paused download can resume after the app (or the
 * device) restarts, mirroring the desktop sidecar files.
 */
class TaskStore(context: Context) {
    private val file = File(context.filesDir, "tasks.json")
    private val tmpFile = File(context.filesDir, "tasks.json.tmp")
    private val lock = Any()

    fun load(): List<TaskItem> {
        synchronized(lock) {
            if (!file.exists()) return emptyList()
            return try {
                val root = JSONObject(file.readText())
                val arr = root.optJSONArray("tasks") ?: JSONArray()
                val out = ArrayList<TaskItem>(arr.length())
                for (i in 0 until arr.length()) {
                    val o = arr.optJSONObject(i) ?: continue
                    val segs = ArrayList<Segment>()
                    val segArr = o.optJSONArray("segments") ?: JSONArray()
                    for (j in 0 until segArr.length()) {
                        val s = segArr.optJSONObject(j) ?: continue
                        segs.add(
                            Segment(
                                start = s.optLong("start", 0L),
                                end = s.optLong("end", -1L),
                                downloaded = s.optLong("downloaded", 0L)
                            )
                        )
                    }
                    var status = try {
                        TaskStatus.valueOf(o.optString("status", "PAUSED"))
                    } catch (_: Exception) {
                        TaskStatus.PAUSED
                    }
                    // Anything that was mid-flight when the process died is paused now.
                    if (status == TaskStatus.DOWNLOADING || status == TaskStatus.PREPARING || status == TaskStatus.QUEUED) {
                        status = TaskStatus.PAUSED
                    }
                    out.add(
                        TaskItem(
                            id = o.optString("id"),
                            url = o.optString("url"),
                            kind = o.optString("kind", "http"),
                            ftpHost = o.optString("ftpHost", ""),
                            ftpPort = o.optInt("ftpPort", 21),
                            ftpUser = o.optString("ftpUser", ""),
                            ftpPass = o.optString("ftpPass", ""),
                            ftpPath = o.optString("ftpPath", ""),
                            ftpTls = o.optBoolean("ftpTls", false),
                            localUri = if (o.has("localUri") && !o.isNull("localUri")) o.optString("localUri") else null,
                            subFolder = o.optString("subFolder", ""),
                            fileName = o.optString("fileName", "download"),
                            manhwaSlug = o.optString("manhwaSlug", ""),
                            manhwaSourceId = if (o.has("manhwaSourceId") && !o.isNull("manhwaSourceId")) o.optString("manhwaSourceId") else null,
                            manhwaTitle = o.optString("manhwaTitle", ""),
                            manhwaChapterKey = o.optString("manhwaChapterKey", ""),
                            manhwaChapterName = o.optString("manhwaChapterName", ""),
                            size = o.optLong("size", -1L),
                            downloaded = o.optLong("downloaded", 0L),
                            speed = 0L,
                            status = status,
                            connections = o.optInt("connections", 4),
                            etag = if (o.has("etag") && !o.isNull("etag")) o.optString("etag").ifBlank { null } else null,
                            lastModified = if (o.has("lastModified") && !o.isNull("lastModified")) o.optString("lastModified").ifBlank { null } else null,
                            referer = if (o.has("referer") && !o.isNull("referer")) o.optString("referer").ifBlank { null } else null,
                            userAgent = if (o.has("userAgent") && !o.isNull("userAgent")) o.optString("userAgent").ifBlank { null } else null,
                            resumable = o.optBoolean("resumable", false),
                            segments = segs,
                            error = if (o.has("error") && !o.isNull("error")) o.optString("error") else null,
                            filePath = if (o.has("filePath") && !o.isNull("filePath")) o.optString("filePath") else null,
                            createdAt = o.optLong("createdAt", System.currentTimeMillis()),
                            completedAt = if (o.has("completedAt") && !o.isNull("completedAt")) o.optLong("completedAt") else null
                        )
                    )
                }
                out.filter { it.id.isNotBlank() && it.url.isNotBlank() }
            } catch (_: Exception) {
                emptyList()
            }
        }
    }

    fun save(tasks: List<TaskItem>) {
        synchronized(lock) {
            try {
                val root = JSONObject()
                val arr = JSONArray()
                for (t in tasks) {
                    val o = JSONObject()
                    o.put("id", t.id)
                    o.put("url", t.url)
                    o.put("kind", t.kind)
                    o.put("ftpHost", t.ftpHost)
                    o.put("ftpPort", t.ftpPort)
                    o.put("ftpUser", t.ftpUser)
                    o.put("ftpPass", t.ftpPass)
                    o.put("ftpPath", t.ftpPath)
                    o.put("ftpTls", t.ftpTls)
                    o.put("localUri", t.localUri ?: JSONObject.NULL)
                    o.put("subFolder", t.subFolder)
                    o.put("fileName", t.fileName)
                    o.put("manhwaSlug", t.manhwaSlug)
                    o.put("manhwaSourceId", t.manhwaSourceId ?: JSONObject.NULL)
                    o.put("manhwaTitle", t.manhwaTitle)
                    o.put("manhwaChapterKey", t.manhwaChapterKey)
                    o.put("manhwaChapterName", t.manhwaChapterName)
                    o.put("size", t.size)
                    o.put("downloaded", t.downloaded)
                    o.put("status", t.status.name)
                    o.put("connections", t.connections)
                    o.put("etag", t.etag ?: JSONObject.NULL)
                    o.put("lastModified", t.lastModified ?: JSONObject.NULL)
                    o.put("referer", t.referer ?: JSONObject.NULL)
                    o.put("userAgent", t.userAgent ?: JSONObject.NULL)
                    o.put("resumable", t.resumable)
                    o.put("error", t.error ?: JSONObject.NULL)
                    o.put("filePath", t.filePath ?: JSONObject.NULL)
                    o.put("createdAt", t.createdAt)
                    o.put("completedAt", t.completedAt ?: JSONObject.NULL)
                    val segs = JSONArray()
                    for (s in t.segments) {
                        val so = JSONObject()
                        so.put("start", s.start)
                        so.put("end", s.end)
                        so.put("downloaded", s.downloaded)
                        segs.put(so)
                    }
                    o.put("segments", segs)
                    arr.put(o)
                }
                root.put("tasks", arr)
                tmpFile.writeText(root.toString())
                if (!tmpFile.renameTo(file)) {
                    tmpFile.copyTo(file, overwrite = true)
                    tmpFile.delete()
                }
            } catch (_: Exception) {
                // Persistence is best effort at this layer; the in-memory
                // state stays authoritative for the running process.
            }
        }
    }
}
