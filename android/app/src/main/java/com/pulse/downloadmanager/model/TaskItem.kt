package com.pulse.downloadmanager.model

enum class TaskStatus {
    QUEUED,
    PREPARING,
    DOWNLOADING,
    PAUSED,
    COMPLETED,
    ERROR
}

data class Segment(
    val start: Long,
    /** Inclusive end offset, or -1 when the total size is unknown. */
    val end: Long,
    var downloaded: Long = 0L
) {
    val length: Long get() = if (end >= 0) end - start + 1 else -1L
    val isComplete: Boolean get() = end >= 0 && downloaded >= length
}

data class TaskItem(
    val id: String,
    val url: String,
    /** "http" for direct downloads, "ftp" / "ftp-upload" for the FTP engine. */
    var kind: String = "http",
    var ftpHost: String = "",
    var ftpPort: Int = 21,
    var ftpUser: String = "",
    var ftpPass: String = "",
    var ftpPath: String = "",
    var ftpTls: Boolean = false,
    var localUri: String? = null,
    /** Sub-folder under the save location, e.g. Podcasts/<show>. */
    var subFolder: String = "",
    var fileName: String,
    /** Metadata used to rebuild Manhwa chapter downloads after a restart. */
    var manhwaSlug: String = "",
    var manhwaSourceId: String? = null,
    var manhwaTitle: String = "",
    var manhwaChapterKey: String = "",
    var manhwaChapterName: String = "",
    var size: Long = -1L,
    var downloaded: Long = 0L,
    var speed: Long = 0L,
    var status: TaskStatus = TaskStatus.QUEUED,
    var connections: Int = 4,
    /** Origin validators captured at probe time; used by Pulse Sync and safe resume. */
    var etag: String? = null,
    var lastModified: String? = null,
    /** Referer / User-Agent handed over by the sending browser, if any.
     * Persisted so a resume after restart sends the same headers. Never
     * holds cookies or credentials. */
    var referer: String? = null,
    var userAgent: String? = null,
    var resumable: Boolean = false,
    var segments: List<Segment> = emptyList(),
    var error: String? = null,
    var filePath: String? = null,
    val createdAt: Long = System.currentTimeMillis(),
    var completedAt: Long? = null
) {
    val progressFraction: Float?
        get() = if (size > 0) (downloaded.toFloat() / size.toFloat()).coerceIn(0f, 1f) else null
    val isActive: Boolean
        get() = status == TaskStatus.DOWNLOADING || status == TaskStatus.PREPARING || status == TaskStatus.QUEUED
}
