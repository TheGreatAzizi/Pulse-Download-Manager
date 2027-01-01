package com.pulse.downloadmanager.ui

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.mutableStateOf
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import java.util.Locale

class MainActivity : ComponentActivity() {
    private val sharedLink = mutableStateOf<SharedLink?>(null)

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(PulseLocale.wrap(newBase))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Browser download handoff (Arcgon targets this activity): hand it
        // to the popup-only DownloadConfirmActivity and finish before any
        // Pulse UI is drawn, so only the dialog appears over the caller.
        if (forwardHandoff(intent)) {
            finish()
            return
        }
        enableEdgeToEdge()
        requestNotificationPermission()
        sharedLink.value = DownloadHandoff.parse(intent)
        setContent {
            PulseRoot(sharedLink = sharedLink.value)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        // Pulse was already open: show the popup over it, keep the app alive.
        if (forwardHandoff(intent)) return
        sharedLink.value = DownloadHandoff.parse(intent) ?: return
    }

    private fun forwardHandoff(intent: Intent?): Boolean {
        if (intent?.action != Intent.ACTION_VIEW) return false
        if (DownloadHandoff.parse(intent) == null) return false
        val forward = Intent(this, DownloadConfirmActivity::class.java).apply {
            action = intent.action
            // setDataAndType, not data=/type= separately: setting type
            // after data clears the data (and vice versa), which left
            // the popup with a null link and it finished instantly.
            setDataAndType(intent.data, intent.type)
            putExtras(intent)
        }
        startActivity(forward)
        return true
    }

    private fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT < 29) {
            val storageGranted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.WRITE_EXTERNAL_STORAGE
            ) == PackageManager.PERMISSION_GRANTED
            if (!storageGranted) {
                ActivityCompat.requestPermissions(
                    this,
                    arrayOf(Manifest.permission.WRITE_EXTERNAL_STORAGE),
                    8
                )
            }
        }
        if (Build.VERSION.SDK_INT >= 33) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 7)
            }
        }
    }
}

object PulseLocale {
    fun wrap(context: Context): Context {
        val lang = Prefs.language(context)
        if (lang.isBlank()) return context
        val locale = Locale.forLanguageTag(lang)
        val config = Configuration(context.resources.configuration)
        config.setLocale(locale)
        return context.createConfigurationContext(config)
    }
}
