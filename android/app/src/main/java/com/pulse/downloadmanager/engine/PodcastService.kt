package com.pulse.downloadmanager.engine

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.media.app.NotificationCompat.MediaStyle
import androidx.media3.session.MediaSession
import coil.Coil
import coil.request.CachePolicy
import coil.request.ImageRequest
import com.pulse.downloadmanager.R
import com.pulse.downloadmanager.ui.MainActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Foreground playback service for podcasts. It calls startForeground
 * immediately in onCreate (MediaSessionService's automatic notification
 * missed Android's start deadline and crashed the app), keeps a media
 * session so the system media controls appear, and posts a notification
 * with seek/play-pause/stop actions that stays in sync with playback.
 */
class PodcastService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var mediaSession: MediaSession? = null
    @Volatile private var artworkBitmap: Bitmap? = null
    @Volatile private var artworkForUrl: String? = null
    private var lastNotificationKey: String? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
        val player = PodcastPlayer.ensurePlayer()
        if (player != null) {
            try {
                mediaSession = MediaSession.Builder(this, player).build()
            } catch (_: Exception) {
                mediaSession = null
            }
        }
        // Meet the foreground-service deadline right away, then keep updating.
        val initial = PodcastPlayer.state.value
        startForegroundCompat(buildNotification(initial))
        lastNotificationKey = notificationKey(initial)
        scope.launch {
            PodcastPlayer.state.collectLatest { state ->
                if (state.url == null) {
                    lastNotificationKey = null
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf()
                    return@collectLatest
                }
                maybeLoadArtwork(state.artworkUrl)
                updateNotification(state)
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_TOGGLE -> {
                val state = PodcastPlayer.state.value
                state.url?.let { PodcastPlayer.toggle(it, state.title) }
            }
            ACTION_SEEK_BACK -> PodcastPlayer.seekTo(PodcastPlayer.state.value.positionMs - 30_000L)
            ACTION_SEEK_FORWARD -> PodcastPlayer.seekTo(PodcastPlayer.state.value.positionMs + 30_000L)
            ACTION_STOP -> {
                PodcastPlayer.stop()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
            }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        scope.cancel()
        mediaSession?.release()
        mediaSession = null
        super.onDestroy()
    }

    private fun startForegroundCompat(notification: Notification) {
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } else {
            startForeground(NOTIF_ID, notification)
        }
    }

    private fun buildNotification(state: PlayingState): Notification {
        val title = state.title ?: getString(R.string.podcasts_title)
        val positionText = formatClock(state.positionMs / 1000)
        val durationText = if (state.durationMs > 0) formatClock(state.durationMs / 1000) else "--:--"
        val statusText = if (state.playing) {
            "$positionText / $durationText"
        } else if (state.buffering) {
            getString(R.string.loading)
        } else {
            getString(R.string.pause) + " · $positionText / $durationText"
        }
        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle(title)
            .setContentText(statusText)
            .setSubText(statusText)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(openAppIntent())
            .addAction(actionIntent(ACTION_SEEK_BACK, 1, android.R.drawable.ic_media_rew, "-30s"))
            .addAction(
                actionIntent(
                    ACTION_TOGGLE,
                    2,
                    if (state.playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play,
                    if (state.playing) getString(R.string.pause) else getString(R.string.play)
                )
            )
            .addAction(actionIntent(ACTION_SEEK_FORWARD, 3, android.R.drawable.ic_media_ff, "+30s"))
            .addAction(actionIntent(ACTION_STOP, 4, android.R.drawable.ic_menu_close_clear_cancel, getString(R.string.stop)))
        val token = mediaSession?.sessionCompatToken
        val style = MediaStyle().setShowActionsInCompactView(0, 1, 2)
        if (token != null) style.setMediaSession(token)
        builder.setStyle(style)
        if (artworkForUrl == state.artworkUrl) {
            artworkBitmap?.let { builder.setLargeIcon(it) }
        }
        if (state.durationMs > 0) {
            builder.setProgress(
                (state.durationMs / 1000).toInt().coerceAtLeast(1),
                (state.positionMs / 1000).toInt().coerceAtLeast(0),
                false
            )
        } else {
            builder.setProgress(0, 0, state.playing)
        }
        return builder.build()
    }

    private fun notificationKey(state: PlayingState): String {
        val artwork = if (artworkForUrl == state.artworkUrl) {
            artworkBitmap?.let { System.identityHashCode(it) }
        } else {
            null
        }
        return listOf(
            state.url ?: "",
            state.title ?: "",
            state.playing.toString(),
            state.buffering.toString(),
            (state.positionMs / 1000).toString(),
            (state.durationMs / 1000).toString(),
            state.artworkUrl ?: "",
            artwork?.toString() ?: ""
        ).joinToString("|")
    }

    private fun updateNotification(state: PlayingState) {
        val key = notificationKey(state)
        if (key == lastNotificationKey) return
        lastNotificationKey = key
        startForegroundCompat(buildNotification(state))
    }

    private fun maybeLoadArtwork(url: String?) {
        val target = url?.takeIf { it.isNotBlank() }
        if (target == artworkForUrl) return
        artworkForUrl = target
        artworkBitmap = null
        if (target == null) return
        scope.launch(Dispatchers.IO) {
            try {
                val request = ImageRequest.Builder(this@PodcastService)
                    .data(target)
                    .size(256)
                    .allowHardware(false)
                    .memoryCachePolicy(CachePolicy.DISABLED)
                    .build()
                val drawable = Coil.imageLoader(this@PodcastService).execute(request).drawable ?: return@launch
                val width = drawable.intrinsicWidth.coerceAtLeast(1)
                val height = drawable.intrinsicHeight.coerceAtLeast(1)
                val bmp = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
                val canvas = Canvas(bmp)
                drawable.setBounds(0, 0, canvas.width, canvas.height)
                drawable.draw(canvas)
                withContext(Dispatchers.Main) {
                    if (artworkForUrl != target) return@withContext
                    artworkBitmap = bmp
                    val state = PodcastPlayer.state.value
                    if (state.url != null) updateNotification(state)
                }
            } catch (_: Exception) {
            }
        }
    }

    private fun actionIntent(action: String, requestCode: Int, icon: Int, label: String): NotificationCompat.Action {
        val intent = Intent(this, PodcastService::class.java).setAction(action)
        val pending = PendingIntent.getService(
            this,
            requestCode,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return NotificationCompat.Action.Builder(icon, label, pending).build()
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
            getString(R.string.podcasts_title),
            NotificationManager.IMPORTANCE_LOW
        )
        manager.createNotificationChannel(channel)
    }

    companion object {
        private const val CHANNEL_ID = "pulse-playback"
        private const val NOTIF_ID = 2002
        const val ACTION_TOGGLE = "com.pulse.downloadmanager.action.PODCAST_TOGGLE"
        const val ACTION_SEEK_BACK = "com.pulse.downloadmanager.action.PODCAST_SEEK_BACK"
        const val ACTION_SEEK_FORWARD = "com.pulse.downloadmanager.action.PODCAST_SEEK_FORWARD"
        const val ACTION_STOP = "com.pulse.downloadmanager.action.PODCAST_STOP"
    }
}

private fun formatClock(totalSeconds: Long): String {
    val seconds = totalSeconds.coerceAtLeast(0L)
    val hours = seconds / 3600
    val minutes = (seconds % 3600) / 60
    val secs = seconds % 60
    return if (hours > 0) "%d:%02d:%02d".format(hours, minutes, secs) else "%d:%02d".format(minutes, secs)
}
