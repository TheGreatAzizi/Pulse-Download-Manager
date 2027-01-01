package com.pulse.downloadmanager.ui

import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.mutableStateOf

/**
 * Popup-only entry point for browser download handoffs, like 1DM: this
 * activity has a translucent theme and shows only the confirmation dialog,
 * so the calling app (e.g. Arcgon) stays visible behind it and the Pulse
 * main UI never opens. Cancel/Back/Start/Add all finish() straight back to
 * the caller. Excluded from recents; launched without NEW_TASK it sits in
 * the caller's task, so no Pulse task appears either.
 *
 * Browsers may target this activity directly with an explicit component
 * intent, or keep targeting MainActivity (Arcgon does) — MainActivity
 * forwards ACTION_VIEW handoffs here before drawing anything.
 * DownloadEngine is initialised by PulseApp, so no main UI is needed for
 * the probe or for Start/Add.
 */
class DownloadConfirmActivity : ComponentActivity() {
    private val link = mutableStateOf<SharedLink?>(null)

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(PulseLocale.wrap(newBase))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val parsed = DownloadHandoff.parse(intent)
        if (parsed == null) {
            finish()
            return
        }
        link.value = parsed
        setContent {
            link.value?.let { current ->
                DownloadConfirmDialog(link = current, onDismiss = { finish() })
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        // A second handoff replaces the first; key(link) in the dialog
        // resets its edits/headers. An unparseable intent keeps the old one.
        DownloadHandoff.parse(intent)?.let { link.value = it }
    }
}

/**
 * Download handoff contract (used by Arcgon and other browsers):
 *  - ACTION_SEND text/plain, EXTRA_TEXT = URL(s)            (existing)
 *  - ACTION_VIEW, data = http/https URL, targeted with an explicit
 *    component/package intent, plus optional extras:
 *      extra_filename / filename   suggested file name
 *      extra_referer               Referer header value (page URL)
 *      extra_useragent             User-Agent header value
 *      headers (Bundle)            may carry "Referer" / "User-Agent"
 *    Any other extra/header (Cookie, Authorization, ...) is ignored on
 *    purpose: Pulse never receives, stores or logs credentials.
 * Nothing downloads without the user confirming in the dialog first.
 */
internal object DownloadHandoff {
    fun parse(intent: Intent?): SharedLink? {
        if (intent == null) return null
        val urls = when (intent.action) {
            Intent.ACTION_SEND -> {
                val text = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim() ?: return null
                extractLinks(text)
            }
            Intent.ACTION_VIEW -> {
                val data = intent.data ?: return null
                val scheme = data.scheme?.lowercase()
                if (scheme != "http" && scheme != "https") return null
                listOf(data.toString())
            }
            else -> return null
        }.filter { it.startsWith("http://", true) || it.startsWith("https://", true) }
        if (urls.isEmpty()) return null
        val headers = try {
            @Suppress("DEPRECATION")
            intent.getBundleExtra("headers")
        } catch (_: Exception) {
            null
        }
        fun extra(vararg keys: String): String? {
            for (key in keys) {
                val value = try {
                    intent.getStringExtra(key)
                } catch (_: Exception) {
                    null
                }
                if (!value.isNullOrBlank()) return value
            }
            return null
        }
        fun header(name: String): String? = try {
            headers?.getString(name)
        } catch (_: Exception) {
            null
        }
        val fileName = cleanFileName(extra("extra_filename", "filename"))
        val referer = cleanHeader(extra("extra_referer") ?: header("Referer"), 2048)
            ?.takeIf { it.startsWith("http://", true) || it.startsWith("https://", true) }
        val userAgent = cleanHeader(extra("extra_useragent") ?: header("User-Agent"), 512)
        return SharedLink(
            urls = urls.joinToString("\n"),
            fileName = fileName,
            referer = referer,
            userAgent = userAgent
        )
    }

    /** Strip any path components and control characters from a suggested
     * file name; DownloadEngine sanitizes again before writing. */
    private fun cleanFileName(raw: String?): String? {
        val name = raw?.substringAfterLast('/')?.substringAfterLast('\\')
            ?.filter { it.code >= 0x20 && it.code != 0x7f }
            ?.trim()?.trim('.', ' ')?.take(180)
        return name?.ifBlank { null }
    }

    /** Header values must never contain CR/LF (header injection) and are
     * length-capped; anything else is dropped. */
    private fun cleanHeader(raw: String?, maxLength: Int): String? {
        val value = raw?.filter { it.code >= 0x20 && it.code != 0x7f }
            ?.trim()?.take(maxLength)
        return value?.ifBlank { null }
    }
}
