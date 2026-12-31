# Custom course sites Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add user-defined course sites with encrypted form-login credentials and best-effort media discovery, and de-brand the built-in Classino profile.

**Architecture:** Shared types and glob matching define custom site definitions and registry-aware URL recognition. A pure main-process generic profile performs form login, session caching, page fetching and media discovery; a JSON store persists non-secret definitions. The manager owns the store, refreshes a live registry, and exposes IPC to the Settings Accounts tab. Classino stays the built-in profile with a neutral localized name and unchanged behavior.

**Tech Stack:** TypeScript, Electron IPC, React renderer, Node test runner with fixture HTTP servers, four locale tables.

**Spec:** `docs/superpowers/specs/2026-12-30-lms-custom-course-sites-design.md`

## Global Constraints

- Never write em dash, en dash, or double percent signs in docs, UI copy or chatbot text.
- Credentials, tokens and cookies never reach disk plaintext, task state, diagnostics, exports or docs.
- Preserve built-in Classino behavior and internal id `classino`; only the user-facing name changes.
- Keep English, Persian, Japanese and Russian complete and consistent.
- No DRM bypass, no encrypted HLS decryption, no headless browser.

## Review Focus

- A custom site page URL that does not match the generic session/lesson shape must still reach `probeLms`, `validateLmsAddInput` and `addDownload` through the live registry.
- An optional extra field left empty must save and test without failing; required fields must still fail.
- A cross-origin login response (302 with Set-Cookie followed by redirect) must capture the cookie and cache the session.
- A removed custom site with queued tasks must produce a re-add or browser capture message, not a missing-profile error.
- Media discovery must fail safe to capture-required when the page has no usable stream and must never return a fabricated URL.

---

### Task 1: Shared custom site types and registry-aware URL helpers

**Files:**
- Modify: `src/shared/types.ts`, `src/shared/urls.ts`, `src/shared/ipc.ts`
- Test: `tests/lms-custom-sites.test.ts`

**Interfaces:**
- `LmsAuthField.optional?: boolean`
- `LmsAuthProfile` gains optional `pagePattern?: string`, `isCustom?: boolean`, `hideOrigin?: boolean`
- `LmsCustomSite { id, name, origins: string[], pagePattern?: string, loginUrl, usernameField, passwordField, extraFields: Array<{ key: string; optional: boolean }>, createdAt, updatedAt }`
- `LmsCustomSiteInput { id?: string, name, pageUrl, loginUrl, usernameField, passwordField, extraFields?: Array<{ key: string; optional?: boolean }> }`
- `LmsSiteMatcher { id: string; origins: string[]; pagePattern?: string }`
- `lmsPatternMatches(pathname: string, pattern: string): boolean`
- `lmsPageInfo(raw: string, customSites?: LmsSiteMatcher[]): LmsPageInfo | null`
- `isLmsPageUrl(raw: string, customSites?: LmsSiteMatcher[]): boolean`
- IPC channels `lmsCustomSites`, `lmsSaveCustomSite`, `lmsRemoveCustomSite`; `PulseAPI` methods for the same.

Steps: add failing tests for pattern matching (`/watch/*` matches `/watch/123`, origin match is exact), then implement helper and thread optional custom matchers through existing behavior. Add custom site types and IPC constants.

### Task 2: Custom site profile with form login and media discovery

**Files:**
- Create: `src/main/lms/customSite.ts`
- Test: `tests/lms-custom-sites.test.ts`

**Interfaces:**
- `createCustomSiteProfile(site: LmsCustomSite): LmsProfile`
- `discoverMediaUrls(html: string, pageUrl: string): string[]`

Steps: write fixture-server tests for match (configured pattern, generic shape, wrong origin), login payload (urlencoded fields, extra field, optional omitted), 302 Set-Cookie capture and session cache, 401 re-login retry once, probe with master `.m3u8` variants plus direct `.mp4`, resolveStream variant selection, empty page returning zero qualities, and no secret leakage. Implement `match`, `login`, `probe`, `resolveStream`, `invalidateToken` in a closure with in-memory session map keyed by origin. Login follows redirects manually to collect `Set-Cookie`. Media discovery extracts `.m3u8`/`.mp4` absolute and relative URLs, de-duplicates, probes up to five playlists for `#EXT-X-STREAM-INF` resolutions, and falls back to listed candidates. Stream headers include Cookie, User-Agent, Referer and Origin.

### Task 3: Custom site store, live registry and account store updates

**Files:**
- Create: `src/main/lms/customSites.ts`
- Modify: `src/main/lms/registry.ts`, `src/main/lms/accounts.ts`, `src/main/lms/types.ts`, `src/main/settingsTransfer.ts`
- Test: `tests/lms-custom-sites.test.ts`, `tests/lms-accounts.test.ts`

**Interfaces:**
- `LmsCustomSiteStore(filePath)` with `list()`, `save(input): Promise<LmsCustomSite>`, `remove(id): Promise<void>`
- Registry: `refreshLmsCustomSites(sites)`, `lmsCustomMatchers(): LmsSiteMatcher[]`, existing `lmsProfiles`, `lmsAuthProfiles`, `findLmsProfile`, `findLmsProfileForUrl` become live.
- `LmsAccountStore.setProfiles(profiles)` and `removeAllForProfile(profileId)`.
- `LmsProfile` gains optional `pagePattern?: string`, `isCustom?: boolean`, `hideOrigin?: boolean`.

Steps: test store persists definitions without secrets, rejects invalid inputs, preserves id on edit; test optional field accepted empty; test registry descriptors include custom profiles and update after refresh; test removal deletes accounts. Implement validation (http/https URLs, origin extraction, path pattern from non-root pathname, unique field keys, non-empty name), atomic file write, registry refresh, account store optional sanitizer and dynamic profiles.

### Task 4: Wiring, manager and IPC

**Files:**
- Modify: `src/main/lms/wiring.ts`, `src/main/manager.ts`, `src/main/ipc.ts`, `src/preload/index.ts`
- Test: `tests/lms-manager.test.ts`, `tests/lms-custom-sites.test.ts`

Steps: make `validateLmsAddInput` accept registry-matched custom pages, return guidance when profile is missing, update resolver missing-profile message for removed custom sites. Manager constructs `LmsCustomSiteStore`, loads definitions at `init()` start, refreshes registry/account store; add `lmsCustomSites`, `lmsSaveCustomSite`, `lmsRemoveCustomSite`; `probeLms` and `addDownload` use registry-aware recognition; `lmsTestAccount` and profile names stay safe. Expose IPC/preload.

### Task 5: De-brand built-in Classino

**Files:**
- Modify: `src/main/lms/classino.ts`, `src/main/lms/registry.ts`
- Test: `tests/lms-custom-sites.test.ts` (update `lms-classino.test.ts` only if it asserts old text)

Steps: change profile name to `Course site`, `hideOrigin: true`, replace Classino wording in user-facing messages and error strings with neutral course site wording; keep origin, API paths, headers and behavior identical. Add test that built-in descriptor name is `Course site`, hides origin, and still matches/resolves.

### Task 6: Settings custom sites UI, optional fields and renderer URL gate

**Files:**
- Modify: `src/renderer/src/components/SettingsModal.tsx`, `src/renderer/src/components/AddDownloadModal.tsx`, `src/renderer/src/i18n.ts`, `src/renderer/src/locales/fa.ts`, `src/renderer/src/locales/ja.ts`, `src/renderer/src/locales/ru.ts`
- Test: typecheck/build plus existing renderer tests if present

Steps: load custom sites with profiles/accounts; render built-in cards with localized neutral name and no origin; render custom site section with add/edit form (name, page URL or pattern, login URL, username field, password field, extra field rows with optional checkbox), save/remove actions and per-site account forms using existing Save/Test/Remove; enforce optional fields only for non-optional; load profiles in AddDownloadModal and use registry-aware `isLmsPageUrl` for analyze, display and submit. Add all new strings in four languages without forbidden characters.

### Task 7: Documentation, de-branding copy and verification

**Files:**
- Modify: `README.md`, `README.fa.md`, `README.ja.md`, `README.ru.md`, `docs/docs/index.html` and fa/ja/ru docs, `docs/assets/chat-data-*.js` (surgical patches), `scripts/run-tests.mjs`

Steps: add custom course sites and neutral built-in wording to docs/chatbot; keep existing badge changes; register `tests/lms-custom-sites.test.js` in test runner; run `npm test`, `npm run typecheck`, `npm run build`; check no new em/en dash or double percent signs.
