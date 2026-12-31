<!-- release-version: 1.0.85 -->
## What's Changed

- **Settings durability:** User settings now persist reliably across every app update. Auto-start, download queues, and all preferences survive updates, crashes, and system restarts.
- **Auto-start defaults to off:** New installations and corrupted state files no longer enable auto-start by accident. Users must explicitly enable it in Settings.
- **State backup and recovery:** Pulse now keeps a `pulse-state.json.bak` backup and automatically recovers from corrupt primary state files.
- **Durable save acknowledgements:** Settings updates, imports, and MCP token rotation now wait for disk persistence before returning. The UI only shows "Settings saved" after the write succeeds.
- **Retry beyond five attempts:** Failed writes now keep retrying with exponential backoff instead of giving up after five attempts.
- **NSIS update guard:** The Windows Run registry entry is preserved during in-place updates and only deleted on a real uninstall.
- **Removed built-in Classino profile:** The hard-coded Classino course site profile is removed. Users must add their own course sites in Settings, Accounts, Custom course sites.
- **Legacy account cleanup:** Existing saved accounts for the retired built-in profile id are removed during manager initialization.
- **Generic URL recognition:** Session and lesson URL shapes are recognized generically across all hosts without site-specific code.
- **Custom course sites remain:** User-defined course sites with encrypted credentials, form login, session cookie scoping, and browser capture fallback continue to work as before.
- **Testing:** Added comprehensive settings durability tests covering state backup, corrupt file recovery, retry behavior, and concurrent writes. Replaced Classino test fixtures with generic test profiles.