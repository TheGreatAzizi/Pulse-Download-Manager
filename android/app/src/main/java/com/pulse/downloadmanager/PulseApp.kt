package com.pulse.downloadmanager

import android.app.Application
import com.pulse.downloadmanager.engine.DownloadEngine
import com.pulse.downloadmanager.engine.FtpEngine
import com.pulse.downloadmanager.engine.PodcastPlayer
import com.pulse.downloadmanager.engine.TorrentEngine
import com.pulse.downloadmanager.engine.YoutubeEngine

class PulseApp : Application() {
    override fun onCreate() {
        super.onCreate()
        DownloadEngine.init(this)
        FtpEngine.init(this)
        PodcastPlayer.init(this)
        YoutubeEngine.init(this)
        TorrentEngine.init(this)
    }
}
