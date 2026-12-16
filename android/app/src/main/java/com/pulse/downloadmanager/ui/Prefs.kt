package com.pulse.downloadmanager.ui

import android.content.Context

object Prefs {
    private const val NAME = "pulse-settings"

    private fun prefs(context: Context) =
        context.getSharedPreferences(NAME, Context.MODE_PRIVATE)

    fun language(context: Context): String = prefs(context).getString("language", "") ?: ""

    fun setLanguage(context: Context, value: String) {
        prefs(context).edit().putString("language", value).apply()
    }

    fun theme(context: Context): String =
        prefs(context).getString("theme", "system") ?: "system"

    fun setTheme(context: Context, value: String) {
        prefs(context).edit().putString("theme", value).apply()
    }

    fun connections(context: Context): Int = prefs(context).getInt("connections", 8)

    fun setConnections(context: Context, value: Int) {
        prefs(context).edit().putInt("connections", value).apply()
    }

    /** Desktop default is 3; 0 means unlimited. */
    fun maxConcurrent(context: Context): Int = prefs(context).getInt("maxConcurrent", 3)

    fun setMaxConcurrent(context: Context, value: Int) {
        prefs(context).edit().putInt("maxConcurrent", value).apply()
    }

    /** Global speed limit in KB/s; 0 means unlimited. */
    fun speedLimitKBs(context: Context): Int = prefs(context).getInt("speedLimitKBs", 0)

    fun setSpeedLimitKBs(context: Context, value: Int) {
        prefs(context).edit().putInt("speedLimitKBs", value).apply()
    }

    fun proxy(context: Context): String = prefs(context).getString("proxy", "") ?: ""

    fun setProxy(context: Context, value: String) {
        prefs(context).edit().putString("proxy", value).apply()
    }

    fun notifyOnComplete(context: Context): Boolean = prefs(context).getBoolean("notifyOnComplete", true)

    fun setNotifyOnComplete(context: Context, value: Boolean) {
        prefs(context).edit().putBoolean("notifyOnComplete", value).apply()
    }

    fun focusMode(context: Context): Boolean = prefs(context).getBoolean("focusMode", false)

    fun setFocusMode(context: Context, value: Boolean) {
        prefs(context).edit().putBoolean("focusMode", value).apply()
    }

    fun autoResume(context: Context): Boolean = prefs(context).getBoolean("autoResume", true)

    fun setAutoResume(context: Context, value: Boolean) {
        prefs(context).edit().putBoolean("autoResume", value).apply()
    }

    fun autoOrganize(context: Context): Boolean = prefs(context).getBoolean("autoOrganize", true)

    fun setAutoOrganize(context: Context, value: Boolean) {
        prefs(context).edit().putBoolean("autoOrganize", value).apply()
    }

    fun clipboardWatch(context: Context): Boolean = prefs(context).getBoolean("clipboardWatch", true)

    fun setClipboardWatch(context: Context, value: Boolean) {
        prefs(context).edit().putBoolean("clipboardWatch", value).apply()
    }

    fun autoCheckUpdates(context: Context): Boolean = prefs(context).getBoolean("autoCheckUpdates", true)

    fun setAutoCheckUpdates(context: Context, value: Boolean) {
        prefs(context).edit().putBoolean("autoCheckUpdates", value).apply()
    }

    fun lastUpdateCheck(context: Context): Long = prefs(context).getLong("lastUpdateCheck", 0L)

    fun setLastUpdateCheck(context: Context, value: Long) {
        prefs(context).edit().putLong("lastUpdateCheck", value).apply()
    }

    fun torrentSeedAfterComplete(context: Context): Boolean =
        prefs(context).getBoolean("torrentSeedAfterComplete", true)

    fun setTorrentSeedAfterComplete(context: Context, value: Boolean) {
        prefs(context).edit().putBoolean("torrentSeedAfterComplete", value).apply()
    }

    /** Seed ratio in tenths; 0 means seed indefinitely. */
    fun torrentSeedRatioTenths(context: Context): Int = prefs(context).getInt("torrentSeedRatioTenths", 0)

    fun setTorrentSeedRatioTenths(context: Context, value: Int) {
        prefs(context).edit().putInt("torrentSeedRatioTenths", value).apply()
    }

    fun ytDlpAutoCheck(context: Context): Boolean = prefs(context).getBoolean("ytDlpAutoCheck", true)

    fun setYtDlpAutoCheck(context: Context, value: Boolean) {
        prefs(context).edit().putBoolean("ytDlpAutoCheck", value).apply()
    }

    fun supportPromptSeen(context: Context): Boolean =
        prefs(context).getBoolean("supportPromptSeen", false)

    fun setSupportPromptSeen(context: Context, value: Boolean) {
        prefs(context).edit().putBoolean("supportPromptSeen", value).apply()
    }
}
