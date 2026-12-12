package com.pulse.downloadmanager

import android.app.Application
import com.pulse.downloadmanager.engine.DownloadEngine

class PulseApp : Application() {
    override fun onCreate() {
        super.onCreate()
        DownloadEngine.init(this)
    }
}
