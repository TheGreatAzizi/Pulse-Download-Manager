<!-- release-version: 1.0.87 -->
## What's Changed

- **Android download handoff:** Browsers can now hand downloads to Pulse like 1DM. ACTION_VIEW intents from browsers (e.g. Arcgon) open a confirmation dialog showing the link, resume option, referer, filename, size, and folder. Nothing downloads until the user taps Start or Add.
- **Referer and User-Agent support:** Handed-over Referer and User-Agent headers are sent on probe, segments, and resume requests, and saved with the task for consistent resume after restart.
- **Security:** Cookies and credentials are never accepted. Headers are sanitized (CR/LF removed, length capped) and referer must start with http:// or https://.
- **Confirmation dialog:** Popup-only translucent activity shows the calling app behind it. Shows file size, storage space, multi-part download option, and advanced settings. Excluded from recents.
- **Localization:** Download handoff strings added for English and Persian.
- **Network settings reorganization:** Moved "Use multiple network lanes" section from General tab to dedicated Network tab (from v1.0.86).
- **Tab renaming:** Renamed "Proxy" tab to "Network" in all languages (from v1.0.86).