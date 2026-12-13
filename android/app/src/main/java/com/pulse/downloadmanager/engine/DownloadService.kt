package com.pulse.downloadmanager.engine

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import com.pulse.downloadmanager.R
import com.pulse.downloadmanager.model.TaskItem
import com.pulse.downloadmanager.model.TaskStatus
import com.pulse.downloadmanager.ui.MainActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

class DownloadService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val seenStatuses = HashMap<String, TaskStatus>()

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
        scope.launch {
            DownloadEngine.tasks.collectLatest { tasks ->
                for (task in tasks) {
                    val prev = seenStatuses[task.id]
                    if (prev != null && prev != task.status &&
                        (task.status == TaskStatus.COMPLETED || task.status == TaskStatus.ERROR)
                    ) {
                        notifyFinished(task)
                    }
                    seenStatuses[task.id] = task.status
                }
                val active = tasks.filter { it.isActive }
                if (active.isEmpty()) {
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf()
                    return@collectLatest
                }
                val totalSpeed = active.sumOf { it.speed }
                val notification = buildNotification(active.size, totalSpeed, active)
                if (Build.VERSION.SDK_INT >= 29) {
                    startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
                } else {
                    startForeground(NOTIF_ID, notification)
                }
            }
        }
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    private fun buildNotification(activeCount: Int, totalSpeed: Long, active: List<TaskItem>): Notification {
        val single = active.singleOrNull()
        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openAppIntent())
        if (single != null) {
            val pct = single.progressFraction?.let { "${(it * 100).toInt()}%" } ?: ""
            val detail = listOfNotNull(
                pct.ifBlank { null },
                formatBytes(single.downloaded) + if (single.size > 0) " / " + formatBytes(single.size) else "",
                if (single.speed > 0) formatBytes(single.speed) + "/s" else null
            ).joinToString(" · ")
            builder.setContentTitle(single.fileName)
            builder.setContentText(detail.ifBlank { getString(R.string.header_speed, activeCount, formatBytes(totalSpeed)) })
            builder.setStyle(NotificationCompat.BigTextStyle().bigText(detail))
        } else {
            builder.setContentTitle(getString(R.string.notif_title))
            builder.setContentText(getString(R.string.header_speed, activeCount, formatBytes(totalSpeed)))
        }
        val fraction = single?.progressFraction
        if (fraction != null) {
            builder.setProgress(100, (fraction * 100).toInt(), false)
        } else {
            builder.setProgress(0, 0, true)
        }
        return builder.build()
    }

    private fun notifyFinished(task: TaskItem) {
        if (!com.pulse.downloadmanager.ui.Prefs.notifyOnComplete(this) ||
            com.pulse.downloadmanager.ui.Prefs.focusMode(this)
        ) {
            return
        }
        val completed = task.status == TaskStatus.COMPLETED
        val text = if (completed) getString(R.string.notif_completed) else (task.error ?: getString(R.string.notif_failed))
        val notification = NotificationCompat.Builder(this, FINISHED_CHANNEL_ID)
            .setSmallIcon(if (completed) android.R.drawable.stat_sys_download_done else android.R.drawable.stat_notify_error)
            .setContentTitle(task.fileName)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setAutoCancel(true)
            .setContentIntent(openAppIntent())
            .build()
        try {
            val manager = getSystemService(NotificationManager::class.java)
            manager.notify(task.id.hashCode(), notification)
        } catch (_: Exception) {
        }
    }

    private fun openAppIntent(): PendingIntent {
        val intent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        return PendingIntent.getActivity(
            this,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun createChannel() {
        val manager = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            CHANNEL_ID,
            getString(R.string.notif_channel),
            NotificationManager.IMPORTANCE_LOW
        )
        manager.createNotificationChannel(channel)
        val finished = NotificationChannel(
            FINISHED_CHANNEL_ID,
            getString(R.string.notif_channel),
            NotificationManager.IMPORTANCE_DEFAULT
        )
        manager.createNotificationChannel(finished)
    }

    companion object {
        private const val CHANNEL_ID = "pulse-downloads"
        private const val FINISHED_CHANNEL_ID = "pulse-finished"
        private const val NOTIF_ID = 1001
    }
}

private fun formatBytes(value: Long): String {
    var size = value.toDouble()
    val units = arrayOf("B", "KB", "MB", "GB", "TB")
    var unit = 0
    while (size >= 1024.0 && unit < units.size - 1) {
        size /= 1024.0
        unit++
    }
    val text = if (size >= 100 || unit == 0) {
        size.toInt().toString()
    } else if (size >= 10) {
        String.format("%.1f", size)
    } else {
        String.format("%.2f", size)
    }
    return "$text ${units[unit]}"
}
