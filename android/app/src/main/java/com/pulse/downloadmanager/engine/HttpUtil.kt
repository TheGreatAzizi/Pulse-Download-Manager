package com.pulse.downloadmanager.engine

import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException
import java.util.concurrent.TimeUnit

/** Small shared HTTP helper for the text APIs (podcasts, manhwa, Nyaa). */
object HttpUtil {
    val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build()

    fun getString(url: String, headers: Map<String, String> = emptyMap()): String {
        val builder = Request.Builder().url(url)
        for ((name, value) in headers) builder.header(name, value)
        client.newCall(builder.build()).execute().use { resp ->
            if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}")
            return resp.body?.string() ?: ""
        }
    }
}
