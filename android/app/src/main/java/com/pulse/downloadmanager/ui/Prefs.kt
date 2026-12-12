package com.pulse.downloadmanager.ui

import android.content.Context

object Prefs {
    private const val NAME = "pulse-settings"

    fun language(context: Context): String =
        context.getSharedPreferences(NAME, Context.MODE_PRIVATE).getString("language", "") ?: ""

    fun setLanguage(context: Context, value: String) {
        context.getSharedPreferences(NAME, Context.MODE_PRIVATE).edit().putString("language", value).apply()
    }

    fun theme(context: Context): String =
        context.getSharedPreferences(NAME, Context.MODE_PRIVATE).getString("theme", "system") ?: "system"

    fun setTheme(context: Context, value: String) {
        context.getSharedPreferences(NAME, Context.MODE_PRIVATE).edit().putString("theme", value).apply()
    }

    fun connections(context: Context): Int =
        context.getSharedPreferences(NAME, Context.MODE_PRIVATE).getInt("connections", 8)

    fun setConnections(context: Context, value: Int) {
        context.getSharedPreferences(NAME, Context.MODE_PRIVATE).edit().putInt("connections", value).apply()
    }
}
