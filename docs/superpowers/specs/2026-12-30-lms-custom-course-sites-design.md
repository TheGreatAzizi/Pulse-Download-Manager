# Custom course sites: user-defined LMS profiles and de-branded built-ins

## Intent

The protected course video feature (2026-12-29-protected-course-video-design.md) ships one hard-coded site profile, Classino, plus a browser capture fallback for everything else. This change adds the middle path the user asked for: a generic "add any course site" box in Settings where the person defines a site themselves (the pages it covers, the login endpoint, and which login fields carry the username and password), saves the credentials, and lets Pulse prepare the video. Sites that only need a username and password must be easy to add. At the same time the built-in Classino profile stops being presented under the "Classino" brand, while keeping its automatic resolution as one of the available options.

This deliberately expands one non-goal of the original design ("no generic web scraping engine"). The expansion is narrow: Pulse does not infer an arbitrary site's private API. The user supplies the login configuration, Pulse performs a best-effort job of locating the media once authenticated, and browser capture remains the reliable fallback when that fails.

## Goals

- Let the user define a custom course site in Settings → Accounts: display name, the page URLs it covers, the login endpoint, and which login form fields carry the username and password, plus optional extra fields.
- Persist custom site definitions and their credentials with the same safeStorage encryption, export/import exclusion, and no-plaintext rules as built-in accounts.
- Log in to a custom site with a generic form POST using the configured fields and cache the resulting session in memory, mirroring the built-in token cache.
- For a recognized custom-site lesson URL, authenticate with the saved account and best-effort locate an HLS or MP4 media URL from the authenticated page, present the found qualities, and download through the existing native LMS engine.
- Route to the existing browser capture fallback with clear guidance when media cannot be located automatically.
- De-brand the built-in Classino profile in the UI so it is presented as a supported course site rather than a Classino-branded feature, without removing its behavior.
- Keep English, Persian, Japanese and Russian consistent.

## Non-goals

- No general web scraping engine that infers an arbitrary site's private API, CSRF scheme, or player internals beyond the configured login and a best-effort media scan.
- No DRM bypass and no encrypted HLS decryption (unchanged).
- No new Add-download tab; custom sites use the same Direct link flow.
- No import or export of custom site definitions or credentials.
- No changes to the browser bridge origin checks.
- Not removing Classino functionality, only its branding.
- No headless browser or JavaScript execution for media discovery in this iteration.

## Constraints

- Custom sites are additive; existing built-in profile and capture behavior is unchanged.
- Reuse the existing native LMS engine, account store patterns, safeStorage rules, proxied fetch path, and the `lms` task kind.
- All network calls go through the app's proxied fetch path so the configured proxy and its auth apply.
- New repository docs, UI copy and chatbot text must not use em dash, en dash, or double percent signs.
- Credentials and session tokens are never written to disk, task state, diagnostics, usage data, or exports.
- Work test-first and verify with fresh npm test, npm run typecheck and npm run build.

## Approaches considered

### A. More hard-coded profiles

Add each requested site as another built-in profile module.

Trade-off: reliable per site, but requires code and API inspection per site and does not give the user the add-any-site box they asked for.

### B. User-defined profile with form login and best-effort media scan (chosen)

The user supplies a page pattern, login URL, and field mapping. Pulse logs in via form POST, caches the session, fetches the lesson page, and scans for HLS/MP4 media URLs. If found, download; otherwise the capture fallback takes over.

Trade-off: broad user-driven coverage with no per-site code, but media discovery is best-effort and fails on heavily scripted players, where capture remains the reliable path.

### C. Cookie import instead of login

The user pastes browser cookies for a site and Pulse uses them.

Trade-off: avoids form-login parsing, but cookies are brittle, expire quickly, and are effectively credential export, which conflicts with the no-credential-export rules.

## Design

### 1. Custom site model and storage

- New shared type for a custom site definition: id, name, origins (one or more), an optional page path pattern, loginUrl, a login field mapping (which key is the username, which is the password, and any extra fields), and timestamps.
- Definitions are not secrets. Store them in `<userData>/lms-custom-sites.json`. Credentials stay in the existing `lms-accounts.json`, keyed by custom site id and origin, encrypted with safeStorage exactly as built-in accounts are.
- Custom site definitions are excluded from settings export and import, task state, diagnostics, and Pulse Sync. If safeStorage is unavailable, saving credentials is refused, same as today.
- One saved account per custom site and origin; saving again replaces the encrypted fields. The account is bound to the custom site's origin (the origin of its lesson pages). When a login endpoint lives on a different origin than the lesson pages, the session is applied best-effort and may fall back to capture.
- The login field mapping supports an optional flag so extra fields (for example an email or site code) can be non-required. The flag flows through `LmsAuthField`, the account store validation and the renderer checks; built-in profiles declare no optional fields, so their behavior is unchanged.

### 2. Dynamic profile registry

- The main-process registry becomes built-ins plus the active custom sites. Each is exposed to the renderer as an `LmsAuthProfile`-shaped descriptor, so the existing Settings UI and probe flow keep working.
- The registry is live: adding, editing or removing a custom site rebuilds it and refreshes the account store's profile list and the renderer descriptors without an app restart.
- The URL recognition gate becomes registry-aware. Today `lmsPageInfo` only accepts the Classino host or the generic session/lesson path shape, so a custom site whose lesson URLs use another shape (for example `/watch/123`) would be rejected before its profile runs. `probeLms` and `validateLmsAddInput` therefore also accept a URL that matches a custom site's configured origins and path pattern, via a registry-aware check. This brings that check into the shared URL helper usage, `probeLms` and `validateLmsAddInput`.
- If a custom site is removed while an `lms` task for it is queued or paused, the task surfaces a clear message and guidance to re-add the site or use browser capture, instead of an opaque resolver error.
- A custom site is wrapped in a generic profile implementation of the existing `LmsProfile` interface (match, login, probe, resolveStream, invalidateToken).
- match() checks the URL against the site's configured origins and optional path pattern, and can also accept the generic session/lesson page shape as a secondary signal.
- login() POSTs the configured fields to loginUrl through the proxied fetch path, reads the session cookie from the response, and caches it in memory keyed by origin. A 401 or expired session clears the cache, re-logins with the stored account, and retries once, mirroring Classino.
- probe() authenticates if needed, fetches the lesson page, runs media discovery, and returns the title plus discovered quality options.
- resolveStream() returns the selected discovered media URL plus the session headers.

### 3. Best-effort media discovery

- Fetch the authenticated lesson page HTML and any inline JSON or player configuration, then extract candidate `.m3u8` and `.mp4` URLs, resolving relative URLs against the page.
- De-duplicate and rank: prefer HLS master/variant playlists and direct MP4. For an `.m3u8` candidate, probe fetches the playlist (best-effort, capped) to enumerate its variants and resolutions so the quality options are honest and the user's quality choice is respected; a candidate that cannot be fetched is listed as-is. Label each option with the detected resolution when available and with an index otherwise.
- This is explicitly best-effort. When nothing usable is found, probe returns a capture-required style result and the UI guides the user to browser capture. It never fabricates a stream or produces a corrupt download.
- No headless browser and no JavaScript execution in this iteration; script-driven players fall through to capture.

### 4. Settings → Accounts UI

- Keep the built-in section (de-branded) and add a Custom sites area listing user-defined sites with their saved-account state.
- Add custom site form: name, page URL or pattern, login URL, username field name, password field name, and optional extra fields. Includes validation and a Test login action that reports success or a safe error.
- Reuse the existing Save / Test / Remove account behavior per custom site.
- All new strings are added in English, Persian, Japanese and Russian.

### 5. De-branding the built-in profile

- Change the built-in profile's user-facing name from "Classino" to the neutral localized label "Course site" (Persian سایت دوره, Japanese コースサイト, Russian Сайт курса) so the feature is not presented as a Classino-branded product. The site origin is not shown, so the brand is not surfaced. The internal profile id stays `classino` and all behavior is unchanged.
- Decision (approved): the README, docs pages and chatbot text that name Classino are updated to the neutral wording in this same change, so the shipped docs and the UI stay consistent.

### 6. Direct link flow

- No change to the flow shape. A recognized custom-site page goes through probeLms and renders the existing ready, auth-required, or capture-required card. Custom-site tasks carry the custom site's profile id and are `kind: 'lms'`.

## Test plan

- Custom site model and storage: definitions persist, are excluded from export and import, credentials are encrypted, and safeStorage-unavailable refuses to save.
- Generic profile: match() against configured patterns and the generic page shape; login() POST payload and headers, session caching, and re-login on 401; probe() media discovery against a fixture server that serves a page containing `.m3u8` and `.mp4` URLs; resolveStream() selection; capture-required when nothing is found.
- Registry: built-ins and custom sites are exposed correctly and the renderer descriptors match.
- De-branding: the UI shows the neutral name and behavior is unchanged.
- i18n: all four languages.

Verification: npm test, npm run typecheck, npm run build. Live-site verification is manual; fixture servers cover the tests.

## Builder notes

- Keep the generic profile pure and injectable so tests do not import Electron.
- Do not put site-specific logic in the generic engine.
- Best-effort discovery must fail safe to capture, never to a corrupt download.
- Decide and document whether custom site definitions should be encrypted if field mappings could leak secret field names; the default here is plaintext definitions plus encrypted credentials.
- Reuse the existing account display-id masking so a custom site never shows the stored password.
