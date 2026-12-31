<!-- release-version: 1.0.84 -->
## What's Changed

- **Custom course sites:** Add your own course site in Settings, Accounts, Custom course sites with a display name, lesson URL or `*` pattern, login URL, username and password field names, and optional extra fields. Pulse signs in with a form POST, reuses the session, scans the lesson page for HLS or MP4 media, and falls back to browser capture when discovery finds no usable stream.
- **Scoped sessions and accounts:** Custom site credentials use the encrypted account store and stay out of exports, task state, diagnostics, and Pulse Sync. Session cookies are sent only to configured site origins, including login redirects, HLS playlists, variants, and segments, and never to third party media hosts.
- **Clearer course site experience:** The built-in course profile is now labeled Course site in English, Persian, Japanese, and Russian and hides the site address. Course site labels, messages, and documentation are updated across all four languages.
- **Chrome Web Store:** Added Chrome Web Store links and badges to all READMEs, the download table and the localized website pages, so the browser extension can be installed with one click from the Chrome Web Store or from the release ZIP, with updated browser extension install instructions.
- **Testing:** Add coverage for custom site definitions, form login, session cookie scoping across HLS variants and segments, account storage, and the neutral course site labels.
