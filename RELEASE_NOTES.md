<!-- release-version: 1.0.80 -->
## ✨ What's Changed

- **Operating systems:** removed the bootable USB writer and kept OS image downloads.
- **Desktop:** fixed the [#42](https://github.com/TheGreatAzizi/Pulse-Download-Manager/issues/42) audit findings across HTTP, FTP, YouTube, torrent, scheduling, proxy, checksum, updater, Share, manga, podcast, Nyaa and storage code.
- **Renderer UI:** fixed diagnostics copy, settings import and RSS drafts, schedule reset, podcast and torrent states, sidebar counts, incoming Share dialogs, disabled controls, missing styles and startup theme/language handling.
- **Browser extension:** fixed offline connect and retry, newest-media selection, YouTube cookies, link collection, filename sanitization, handshake and menu initialization.
- **Android:** fixed FileProvider updates, progress normalization, `content://` deletion, FTP queue/resume/throttling, seeding-safe torrent cleanup, manhwa resume, Compose keys, notifications and shared-link handling.
- **CI and security:** pinned appimagetool 1.9.1 with SHA-256 verification, switched debug builds to `npm ci`, added version and tag checks, and scoped the Gitleaks allowlist.
- **Downloads:** added badge-style download tables and file-selection guidance to every README.
