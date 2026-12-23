<p align="center">
  <img src="resources/icon.png" width="88" height="88" alt="Pulse Download Manager icon">
</p>

<h1 align="center">Pulse Download Manager</h1>

<p align="center">
  <a href="README.md"><strong>English</strong></a> ·
  <a href="README.fa.md">فارسی</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ru.md">Русский</a>
</p>

<p align="center">
  <strong>One desktop app for downloads, streams, torrents and more.</strong><br>
  Fast, local-first and open source. Available for Windows, macOS, Linux and Android.
</p>

<p align="center">
  Direct links · YouTube &amp; 1000+ sites · HLS/DASH · BitTorrent · FTP/FTPS · Nyaa RSS · Manhwa · Podcasts
</p>

<p align="center">
  <a href="https://github.com/TheGreatAzizi/Pulse-Download-Manager/releases"><img src="https://img.shields.io/github/v/release/TheGreatAzizi/Pulse-Download-Manager?style=for-the-badge&amp;label=release&amp;color=2563eb" alt="Latest release"></a>
  <a href="https://github.com/TheGreatAzizi/Pulse-Download-Manager/releases"><img src="https://img.shields.io/github/downloads/TheGreatAzizi/Pulse-Download-Manager/total?style=for-the-badge&amp;label=downloads&amp;color=2563eb" alt="Total downloads"></a>
  <a href="https://github.com/TheGreatAzizi/Pulse-Download-Manager/stargazers"><img src="https://img.shields.io/github/stars/TheGreatAzizi/Pulse-Download-Manager?style=for-the-badge&amp;label=stars&amp;color=2563eb" alt="Stars"></a>
  <a href="https://github.com/TheGreatAzizi/Pulse-Download-Manager/forks"><img src="https://img.shields.io/github/forks/TheGreatAzizi/Pulse-Download-Manager?style=for-the-badge&amp;label=forks&amp;color=2563eb" alt="Forks"></a>
  <a href="https://github.com/TheGreatAzizi/Pulse-Download-Manager"><img src="https://api.visitorbadge.io/api/visitors?path=https%3A%2F%2Fgithub.com%2FTheGreatAzizi%2FPulse-Download-Manager&amp;label=repo%20views&amp;countColor=%232563eb&amp;style=for-the-badge" alt="Repo views"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-2563eb?style=for-the-badge" alt="License: GPL-3.0-or-later"></a>
</p>

<p align="center">
  <a href="#features">Features</a> |
  <a href="#screenshots">Screenshots</a> |
  <a href="#getting-started">Getting started</a> |
  <a href="#download">Download</a> |
  <a href="#operating-systems-and-bootable-usb">OS &amp; USB</a> |
  <a href="#browser-extension">Browser extension</a> |
  <a href="#multi-network-downloads">Multi-network</a> |
  <a href="#hls-and-dash-streams">HLS/DASH</a> |
  <a href="#proxy-support">Proxy</a> |
  <a href="#shutdown-after-download">Shutdown</a> |
  <a href="#support-the-project">Support</a> |
  <a href="#development">Development</a> |
  <a href="#troubleshooting">Troubleshooting</a>
</p>

## A better way to manage downloads

Pulse is a desktop download manager built with Electron, React and TypeScript. It combines a multi-connection HTTP engine, yt-dlp for video and audio, HLS/DASH manifest downloads, FTP and FTPS transfers, and a BitTorrent client in one clean interface.

Pulse brings everyday downloads and specialist workflows together in one desktop app. Queue direct links, capture browser downloads, fetch video or audio, manage torrents, move files over FTP/FTPS, browse Nyaa or Manhwa, and listen to podcasts with Podcast 2.0 chapters and transcripts, all from a consistent interface.

**Your downloads stay yours.** Pulse is local-first: settings, task history and files stay on your device, with no account required. It supports Windows, macOS, Linux and Android, English, Persian (RTL), Japanese and Russian, plus light, dark and system themes.

<p align="center">
  <a href="https://github.com/TheGreatAzizi/Pulse-Download-Manager/releases"><strong>Get Pulse →</strong></a> &nbsp; · &nbsp;
  <a href="#screenshots">Explore screenshots</a> &nbsp; · &nbsp;
  <a href="https://github.com/TheGreatAzizi/Pulse-Download-Manager/issues">Report a problem</a>
</p>

## Support the project

Pulse is free and open source, and development continues in the maintainer's spare time. If Pulse saves you time, you can support the project through Daramet:

<p align="center">
  <a href="https://daramet.com/AziziWarmCorner"><img src="https://img.shields.io/badge/Support%20Pulse-Daramet-e11d48?style=for-the-badge" alt="Support Pulse on Daramet"></a>
</p>

### Crypto donations

| Coin | Network | Address |
| --- | --- | --- |
| USDT | BEP20 (BNB Chain) | `0x026aa48a8464424949e6AcAe52DE78DFb83203E4` |
| USDT | Polygon PoS | `0x026aa48a8464424949e6AcAe52DE78DFb83203E4` |
| TON | TON | `UQD_LJ0950yxxtmbnRyktCIIspWJOHvXvTU9VPX4EwAm03qa` |
| TRX | Tron | `TXFe5kA7k4nAzf5FPUhZsDsdarJx639Rj2` |

Send only the listed coin on the listed network. For Iranian rial, use the Daramet link above.

Donations are optional. Starring the repository, reporting bugs and sharing Pulse with others also help the project grow.

## Features

| Area | Highlights |
| --- | --- |
| HTTP downloads | Multi-connection engine, resume, named queues with schedules, global speed limit, expired link recovery, batch links |
| Multi-network | Optional round-robin distribution of direct HTTP connections across selected Wi-Fi, Ethernet and other adapters |
| Video and audio | yt-dlp integration, 1000+ supported sites, automatic update checks, quality selection, audio extraction, subtitles, thumbnails, playlists |
| HLS and DASH | Manifest detection, stream analysis, quality selection, Referer and cookie forwarding, browser-captured streams |
| BitTorrent | Magnet links and `.torrent` files, file selection, secure resume, peer and seeder stats, upload ratio |
| FTP and FTPS | Two-pane local and remote file browser, folder navigation, download and upload, explicit TLS, resume for downloads |
| Browser integration | Chrome, Edge and Firefox extension, download takeover, history-safe startup, context menus, multi-link selection, stream capture, popup, `Alt+Shift+P` |
| GitHub | Repository search, source ZIPs, release assets, optional personal access token |
| Nyaa RSS | Browse and search the official Nyaa RSS feed, check torrent seeders and leechers, add torrents directly to Pulse, watch searches with optional auto-download |
| Manhwa | Browse Asura Scans titles and download chapters into organized series/chapter folders |
| Podcasts | Castbox-powered discovery, public RSS feeds, built-in player, Podcast 2.0 chapters, transcripts, people and funding links, episode downloads, new episode notifications |
| Pulse Share | Send and receive files between Pulse on desktop and Android over the local network, no internet or account needed. Uses the LocalSend v2 protocol (multicast discovery on port 53317), so Pulse devices also show up in LocalSend and vice versa. Received files ask for approval first and land in a PulseShared folder |
| Network | HTTP, HTTPS, SOCKS5 and SOCKS5H proxy support with optional authentication |
| Automation | Per-download scheduling, Torrent RSS and Nyaa watch rules with optional auto-download, settings export and import |
| Automatic retry and folders | Retries failed network downloads up to 5 times with growing delays; organizes completed files into video, audio, image, archive, document, app and other folders |
| Usage tracking | Shows what your internet data was spent on, by hour, day, category, source and host, with 12 months of local history |
| Desktop experience | Four languages, Persian RTL, Vazirmatn, light, dark and system themes, notifications, tray, start minimized, pause all, bulk actions, in-app updates |
| Operating systems and USB | Curated OS catalog with live official release links, Parch Linux recommended (Arch-based), ISO downloads with automatic official Windows 11/10 link lookup, checksum verification and a bootable USB writer on Windows (Automatic, DD, Windows install, Copy ISO with optional ext4 persistence, Windows To Go and Format only modes with MBR/GPT, FAT32/NTFS/exFAT, UEFI:NTFS boot partition, cluster size, label, bad-block check and autorun extras) |
| Shutdown after download | Optional one-shot shutdown after all active downloads finish, with a 60 second cancellable countdown and automatic cancel when a new download is added |
| Android app | Native Kotlin app for direct downloads, video and audio, torrents, FTP/FTPS, Manhwa, podcasts, Nyaa RSS and Pulse Share; detects and adds multiple links from shared text or the clipboard |
| Privacy | Local WebSocket bridge on `127.0.0.1`, pinned extension origin, no account required |

### Browse Nyaa and send torrents to your queue

Search the live Nyaa RSS feed, review torrent size, category and seeder/leecher counts, then add a result straight to Pulse's built-in BitTorrent client.

### Find Manhwa and download chapters

Search Asura Scans, open a title to browse its chapters, choose one or select several, and download pages into organized `Manhwa/series/chapter` folders.

<sub>These two feature previews are illustrations, not captured application screenshots; sample titles and artwork are illustrative.</sub>

## Screenshots

| Main window | Dark theme |
| --- | --- |
| ![Pulse main window][main-light] | ![Pulse dark theme][main-dark] |

| Persian interface (RTL) | Add download |
| --- | --- |
| ![Persian interface][main-fa] | ![Add download dialog][add-download] |

| HLS/DASH download | GitHub browser |
| --- | --- |
| ![HLS and DASH download][add-download-vod] | ![GitHub browser][github-browser] |

| Podcast browser | Podcast 2.0 episode details |
| --- | --- |
| ![Podcast browser with search, episode list and built-in player][podcast-browser] | ![Podcast 2.0 chapters, transcripts, people and support links][podcast-details] |

| FTP and FTPS browser |
| --- |
| ![FTP two-pane browser showing local and remote sites, connection settings and upload controls][ftp-browser] |

| Settings | Multi-network adapters |
| --- | --- |
| ![Settings][settings-general] | ![Multi-network adapters][settings-multinetwork] |

| Nyaa RSS | Manhwa browser |
| --- | --- |
| ![Nyaa RSS browser with search, torrent details and add buttons][nyaa-browser] | ![Manhwa browser with Asura Scans results and chapter controls][manhwa-browser] |

| Pulse Share on desktop | Pulse Share on Android |
| --- | --- |
| ![Pulse Share on desktop with this device card, file picker, a nearby phone and transfer history][share-desktop] | ![Pulse Share on Android with this device, file picker and a nearby desktop][android-share] |

### Browser extension

| Extension popup | Extension options |
| --- | --- |
| ![Browser extension popup][ext-popup] | ![Browser extension options][ext-options] |

<details>
<summary>More screenshots</summary>

| Proxy | Appearance |
| --- | --- |
| ![Proxy settings][settings-proxy] | ![Appearance settings][settings-appearance] |

| Browser integration | About |
| --- | --- |
| ![Browser integration][settings-browser] | ![About Pulse][settings-about] |

| Podcast transcript viewer |
| --- |
| ![Podcast 2.0 transcript viewer][podcast-transcript] |

</details>

### Android app

| Downloads | Video |
| --- | --- |
| ![Android downloads library with glass filter pills, empty state and floating bottom navigation][android-library] | ![Android video screen with link field, YouTube sign-in, cookies import and quality download][android-video] |

| Torrents | FTP |
| --- | --- |
| ![Android torrent screen with magnet link field and torrent file picker][android-torrents] | ![Android FTP screen with host, port, username, password and FTPS options][android-ftp] |

| Browse | Settings |
| --- | --- |
| ![Android browse hub with Manhwa, Podcasts and Nyaa RSS cards][android-browse] | ![Android settings with save location, toggles and speed sliders][android-settings] |

| Dark theme |
| --- |
| ![Android downloads library in the dark theme][android-library-dark] |

## Download

Direct downloads for release v1.0.77. Newer releases and all files are on the [Releases page](https://github.com/TheGreatAzizi/Pulse-Download-Manager/releases).

| Platform | File | Description |
| --- | --- | --- |
| Windows (x64) | [Pulse-Setup-1.0.77-x64.exe](https://github.com/TheGreatAzizi/Pulse-Download-Manager/releases/download/v1.0.77/Pulse-Setup-1.0.77-x64.exe) | Installer with Start Menu and desktop shortcuts, optional auto-start |
| Windows (Arm64) | [Pulse-Setup-1.0.77-arm64.exe](https://github.com/TheGreatAzizi/Pulse-Download-Manager/releases/download/v1.0.77/Pulse-Setup-1.0.77-arm64.exe) | Installer for Windows on Arm with the same features |
| Windows (x64 + Arm64) | [Pulse-Setup-1.0.77.exe](https://github.com/TheGreatAzizi/Pulse-Download-Manager/releases/download/v1.0.77/Pulse-Setup-1.0.77.exe) | Universal installer for both architectures |
| Windows (x64) | [Pulse-Portable-1.0.77-x64.exe](https://github.com/TheGreatAzizi/Pulse-Download-Manager/releases/download/v1.0.77/Pulse-Portable-1.0.77-x64.exe) | Portable build, no installation required |
| Windows (Arm64) | [Pulse-Portable-1.0.77-arm64.exe](https://github.com/TheGreatAzizi/Pulse-Download-Manager/releases/download/v1.0.77/Pulse-Portable-1.0.77-arm64.exe) | Portable build for Windows on Arm, no installation required |
| Windows (x64 + Arm64) | [Pulse-Portable-1.0.77.exe](https://github.com/TheGreatAzizi/Pulse-Download-Manager/releases/download/v1.0.77/Pulse-Portable-1.0.77.exe) | Universal portable build for both architectures |
| Linux (x86_64) | [Pulse-1.0.77-x86_64.AppImage](https://github.com/TheGreatAzizi/Pulse-Download-Manager/releases/download/v1.0.77/Pulse-1.0.77-x86_64.AppImage) | AppImage for most distributions, including Arch |
| Linux (x86_64) | [Pulse-1.0.77-x86_64.AppImage.zsync](https://github.com/TheGreatAzizi/Pulse-Download-Manager/releases/download/v1.0.77/Pulse-1.0.77-x86_64.AppImage.zsync) | Update metadata for AppImageUpdate and AppManager |
| Linux (x86_64) | [Pulse-1.0.77-amd64.deb](https://github.com/TheGreatAzizi/Pulse-Download-Manager/releases/download/v1.0.77/Pulse-1.0.77-amd64.deb) | Debian and Ubuntu package |
| macOS (Universal) | [Pulse-1.0.77-macos-universal.dmg](https://github.com/TheGreatAzizi/Pulse-Download-Manager/releases/download/v1.0.77/Pulse-1.0.77-macos-universal.dmg) | Universal build for Apple Silicon and Intel, drag Pulse to Applications |
| macOS (Universal) | [Pulse-1.0.77-macos-universal.zip](https://github.com/TheGreatAzizi/Pulse-Download-Manager/releases/download/v1.0.77/Pulse-1.0.77-macos-universal.zip) | Universal app archive without the DMG installer |
| Android | [Pulse-1.0.77-android.apk](https://github.com/TheGreatAzizi/Pulse-Download-Manager/releases/download/v1.0.77/Pulse-1.0.77-android.apk) | Native Android app for direct downloads, sideload to install |
| Chrome / Edge | [Pulse-Chrome-Extension-1.0.77.zip](https://github.com/TheGreatAzizi/Pulse-Download-Manager/releases/download/v1.0.77/Pulse-Chrome-Extension-1.0.77.zip) | Browser extension, load unpacked after extracting |
| Firefox | [Pulse-Firefox-Extension-1.0.77.zip](https://github.com/TheGreatAzizi/Pulse-Download-Manager/releases/download/v1.0.77/Pulse-Firefox-Extension-1.0.77.zip) | Browser extension, load temporarily from `about:debugging` |

**Notes**

- Windows builds are currently unsigned. SmartScreen may show a warning; choose **More info → Run anyway**.
- macOS builds are currently unsigned and not notarized, so Gatekeeper may block the first launch with an "Apple could not verify Pulse is free of malware" warning, or tell you the app is from an unidentified developer. Do not delete the app; it is not damaged. Approve it like this:
  1. Drag Pulse into **Applications** and try to open it once so macOS registers the block.
  2. Open **System Settings > Privacy & Security**, scroll down to the Security section, and under the message that Pulse was blocked from opening, click **Open Anyway**. Confirm with your password or Touch ID.
  3. Open Pulse again from Applications; it launches normally from now on.
  - On older macOS versions without that button, right-click (or Control-click) Pulse in Applications and choose **Open**, then confirm **Open** in the dialog.
  - Terminal alternative: remove the quarantine flag with `xattr -dr com.apple.quarantine /Applications/Pulse.app`, then open Pulse.
- On Linux, make the AppImage executable with `chmod +x Pulse-*.AppImage`.
- Arch and similar distributions: install `fuse2` for AppImage support (`sudo pacman -S fuse2`). If FUSE is unavailable, run `./Pulse-*.AppImage --appimage-extract-and-run`.
- `.deb` packages can be converted with `debtap`.
- `.blockmap` files are internal update metadata and are not needed for installation.

### Installation and auto-start

The Windows installer lets you choose the install directory, creates desktop and Start Menu shortcuts, and registers Pulse in Programs and Features. Pulse launches at system start by default. You can change this in **Settings → General → Launch Pulse when the system starts**. Portable builds do not enable auto-start.

## Getting started

1. Install Pulse for your platform and open it.
2. Choose a download folder in **Settings → General**.
3. Add your first download:
   - **Direct link:** choose **New download** or press `Ctrl+N`, paste the URL, then start.
   - **Video or audio:** paste a YouTube or supported site URL, then choose the quality or audio-only mode.
   - **HLS or DASH:** open the **HLS/DASH** tab and paste a `.m3u8` playlist or `.mpd` manifest.
   - **BitTorrent:** open a magnet link or a `.torrent` file.
   - **Nyaa:** open **Nyaa RSS** in the sidebar to browse or search the official Nyaa feed, then add a result to the built-in BitTorrent client.
   - **Manhwa:** open **Manhwa**, search Asura Scans, choose a title and add individual or selected chapters.
   - **Podcasts:** open **Podcasts**, search for a show, expand its episode list and play or download an episode. The details button opens chapters, transcripts, people and support links when the publisher provides them.
   - **FTP or FTPS:** open the **FTP** tab, connect to the server, browse its folders and select a file to download or upload.
   - **Browser:** enable browser integration and install the extension, then let Pulse take over downloads.
   - **Operating system:** open **Operating systems**, pick a distribution such as the recommended Parch Linux, download the official ISO, then write it to a USB drive.
4. Use the sidebar to filter by status, source or category. Pause, resume, retry, open the folder, copy the link or remove tasks from the task row.

## Operating systems and bootable USB

Open **Operating systems** in the sidebar to download an installation image and turn a removable USB drive into bootable installation media. The page resolves current release links from official sources and lists each distribution with its desktop editions:

- **Parch Linux (recommended):** an Arch-based Linux distribution with ready-to-use official desktop editions: KDE Plasma (recommended), GNOME, XFCE and Hyprland.
- **Ubuntu:** Ubuntu LTS (recommended) and the latest release, GNOME desktop.
- **Fedora Workstation:** GNOME workstation image.
- **Linux Mint:** Cinnamon (recommended), MATE and XFCE editions.
- **Debian:** GNOME (recommended), KDE Plasma and XFCE live images with the installer included.
- **Arch Linux:** rolling release with a minimal live environment and installer.
- **Kali Linux:** installer image.
- **Windows 11:** automatic official link lookup through the bundled Fido helper, or manual download from Microsoft. The Windows card lets you pick Windows 11 or Windows 10, an edition (Home/Pro/Edu or the China editions Microsoft lists), a language and an architecture. Pulse retrieves the current official Microsoft ISO link, retries up to three times when Microsoft temporarily blocks the request, and adds the ISO to the download queue. Microsoft does not publish fixed ISO links, and Pulse does not bundle Windows.

Use **Download** on an edition to queue the ISO in Pulse's normal download queue. Downloaded images appear under **Downloaded ISOs** on the same page, and **Choose image file** accepts `.iso`, `.img`, `.raw`, `.dd` and `.bin` files already on disk. Pulse inspects ISO 9660, El Torito, hybrid MBR and raw boot signatures, labels name-based detections as such, and flags images with no boot records. For Windows ISOs, Windows To Go mode also lists the editions inside `sources/install.wim` or `sources/install.esd` with the bundled wimlib reader, without requiring administrator rights. You can also calculate a SHA-256, SHA-1, SHA-512 or MD5 checksum in the image card and compare it with the published value.

To create a bootable USB:

1. Choose an image under **Step 1 · Choose the image**.
2. Connect a USB drive and refresh the list under **Step 2 · Choose the USB drive**. Internal and system disks are never listed. USB hard drives and SSDs are hidden until you enable **Show USB hard drives**; check the model and capacity carefully before selecting one. The drive must have enough capacity for the image and layout.
3. Pick the mode and options under **Step 3 · Write options**.
4. Type `ERASE` under **Step 4 · Confirm** and choose **Create bootable USB** or **Format drive**. Everything on the selected drive will be erased, so back up anything you need first.
5. On Windows, approve the administrator permission prompt and keep the drive plugged in until writing or formatting finishes. Do not unplug the drive while the job runs.

Write modes:

- **Automatic** uses Windows install mode for Windows ISOs and DD image mode for everything else.
- **DD image mode** writes the image sector by sector, like Rufus in DD mode. Layout options and autorun files do not apply in DD mode.
- **Windows install mode** clears the drive, creates one partition, formats it and copies the ISO files. On FAT32 it splits `install.wim` with DISM when it is larger than 4 GB. On NTFS or exFAT it copies `install.wim` whole, uses the BIOS target and switches the partition scheme to MBR. A Windows image with an `install.esd` of 4 GB or more is blocked on FAT32; choose NTFS or exFAT for it.
- **Windows To Go** applies the selected Windows edition from an ISO that contains `sources/install.wim` or `sources/install.esd` to an NTFS drive as a portable system using DISM, then makes it bootable with `bcdboot`; ISO files are not copied. Choosing this mode switches the file system to NTFS, and GPT uses the UEFI target. GPT with UEFI creates an EFI System Partition and a Microsoft Reserved Partition ahead of the main partition; other layouts use one main partition plus the UEFI:NTFS boot partition when UEFI boot needs it.
- **Copy ISO files** extracts the ISO contents to the selected file system without installing a boot loader. Use DD mode for bootable Linux images unless you know the image boots from copied files. On supported Linux live ISOs (casper or Debian live layouts), **Persistent storage (MB)** adds a separate ext4 persistence partition labeled `casper-rw` or `persistence` (64 MB to 1 TB) so changes survive reboots; persistence is available only in Copy ISO mode.
- **Format only** formats the drive without writing an image or boot files.

Layout and format options:

- **Partition scheme and target:** MBR or GPT, and BIOS (legacy) or UEFI. GPT requires UEFI, and BIOS requires MBR. Windows install and Copy ISO modes on UEFI require FAT32 unless the UEFI:NTFS boot partition is included.
- **File system:** FAT32, NTFS or exFAT. FAT32 volumes are limited to 32 GB and cannot store a single file larger than 4 GB. In Windows install, Copy ISO and Windows To Go modes with an NTFS or exFAT main partition, **Add UEFI:NTFS boot partition** writes the bundled 1 MB UEFI:NTFS bootloader to a separate partition so UEFI systems can boot from NTFS or exFAT. It is required for a UEFI target, optional for Copy ISO and Windows To Go with a BIOS target, and not offered for FAT32, Windows install with a BIOS target, DD or Format only. Windows To Go on GPT with UEFI already has a FAT32 EFI System Partition and does not use UEFI:NTFS.
- **Cluster size and volume label:** Windows default or a supported cluster size, with a label up to 11 characters on FAT32 and exFAT or 32 on NTFS.
- **Quick format** skips the full surface format. Turn it off for a full format.
- **Bad-block check** can run one or two read passes before formatting or writing. Any unreadable area stops the job.
- **Autorun extras** writes an `autorun.inf` label and copies `pulse.ico` when available, in Windows install, Copy ISO and Format only modes.

**Platform support:** USB writing, automatic Windows link lookup and Windows edition listing from ISOs are currently available on Windows only. On macOS and Linux, the **Operating systems** page still loads the catalog and can download ISO images with Pulse, but the bootable USB section shows that USB writing is not available there. Use a Windows PC to create the USB for now.

A job can be canceled, but the drive may be left partially written or formatted. When the job finishes, keep the drive plugged in until the firmware boot menu appears, then boot from it. For options Pulse does not provide, such as extra post-write customization or USB writing on macOS and Linux, use Rufus or the distribution's installer.

## FTP and FTPS

Open **New download → FTP** to use the two-pane file browser for FTP or FTPS transfers.

![Pulse FTP browser with local and remote panels, connection controls and upload destination][ftp-browser]

1. Enter the server address and port. Add a username and password if required, enable **Use FTPS (TLS)** for explicit TLS, then select **Connect**.
2. Browse the local and remote panels independently. Use the path field, **Up one level** and refresh controls to navigate folders. Single-click a file to select it; double-click a folder to open it.
3. For a **download**, select a remote file, choose its local destination folder and filename, then start the transfer or save it for later.
4. For an **upload**, select a local file and set the destination remote folder. Pulse uploads using the selected local filename.

Downloads can resume when the server supports it. Anonymous access is available by leaving the username blank. Credentials are kept in the local task state so Pulse can retry a transfer. Removing an upload task does not delete the original file on your computer.

FTP links can also be pasted into the **Direct link** tab. Pulse detects `ftp://` and `ftps://` URLs and moves them to the FTP tab.

## Browser extension

Pulse ships a Manifest V3 extension for Chrome, Edge and Firefox. It works like a classic download manager extension: it hands downloads to Pulse, adds right-click actions, captures media streams, and shows live progress from the popup. The popup and options page use the same light palette as the desktop app.

### What it does

- **Download takeover:** new browser downloads are cancelled in the browser and queued in Pulse with cookies, referrer and user agent. Takeover ignores completed or stale history entries when the browser restarts.
- **Context menus:** send a link, image, video or audio file, the current page, a text selection, or every link on a page.
- **Multi-link selection:** highlight one or more links or any text that contains links, right-click, and choose **Send selected links to Pulse**. The selection is collected from the page, so link text works without copying the destination URL.
- **Stream capture:** Pulse watches for `.m3u8` and `.mpd` requests and lists them in the popup. Choose a stream and send it to Pulse as an HLS/DASH download.
- **YouTube cookies:** when you send a YouTube link or page from the extension, the browser YouTube and Google cookies travel with that task and Pulse passes them to yt-dlp as a cookie file, so videos behind a sign-in check download with your existing browser session and no extra setup.
- **Popup:** connection status, current page, an **Add a link** field, captured streams, active downloads, and a takeover switch.
- **Shortcut:** `Alt+Shift+P` sends the current page.
- **Domain exclusions:** disable takeover for specific sites in the extension options.
- **Languages:** English, Persian, Japanese and Russian.

### Install

You can load the extension from the copy bundled with Pulse or from the release ZIP. First open **Settings → Tools → Browser extension** in Pulse and turn on **Enable browser integration**. Pulse listens on `127.0.0.1` ports `19527` to `19530`.

#### Chrome and Edge

1. Get the extension files:
   - **Bundled:** click **Open extension folder** or **Copy path** in Pulse.
   - **Release ZIP:** download `Pulse-Chrome-Extension-*.zip` from the [Releases page](https://github.com/TheGreatAzizi/Pulse-Download-Manager/releases) and extract it.
2. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge.
3. Turn on **Developer mode**, choose **Load unpacked**, and select the `extension` folder, or the extracted folder that contains `manifest.json`.
4. Pin the Pulse extension to the toolbar if you want quick access.
5. Open the popup and confirm that the status shows **Connected**.

The extension ID is fixed by the key in `extension/manifest.json`, so unpacked installs keep the same ID. After an app update, click **Reload** on `chrome://extensions` to pick up the new extension files.

#### Firefox

Firefox uses a background page instead of a Chrome service worker, so Pulse prepares a separate copy with the Firefox manifest in place. Firefox 140 or later is required.

1. Get the Firefox extension files:
   - **Bundled:** click **Open Firefox folder** or **Copy Firefox path** in Pulse. Pulse writes the files to its data folder with the Firefox manifest already applied.
   - **Release ZIP:** download `Pulse-Firefox-Extension-*.zip` from the [Releases page](https://github.com/TheGreatAzizi/Pulse-Download-Manager/releases) and extract it.
2. Open `about:debugging#/runtime/this-firefox` in Firefox.
3. Choose **This Firefox**, click **Load Temporary Add-on**, and select `manifest.json` in the folder.
4. Open the Pulse popup and confirm that the status shows **Connected**.

Firefox removes temporary add-ons when the browser restarts. Load the add-on again from `about:debugging` to reconnect. The release ZIP is not signed by Mozilla yet, so it cannot be installed permanently from `about:addons`.

### How it works

- Pulse runs a local WebSocket bridge on `127.0.0.1`, using the first free port from `19527` to `19530`.
- The bridge accepts the fixed Chrome extension origin derived from the public key in the Chrome manifest. Firefox assigns a random `moz-extension://` origin per profile, so the bridge accepts that scheme as well. Web pages cannot use either scheme, and the bridge also checks the local Host header.
- Cookies, referrer and user agent are forwarded only for the download you send to Pulse. For YouTube links the extension sends the structured cookies for `youtube.com` and `google.com` instead of a header; Pulse stores them with the task in its local state (like the Cookie header on normal tasks), writes a temporary cookie file for yt-dlp during that task, and deletes the file when the run ends. A cookies.txt file or browser profile chosen in Settings still applies to tasks added inside Pulse.
- Captured streams are stored per tab and cleared when the tab navigates or closes.
- Takeover can be paused from the popup or disabled per domain in the extension options.
- If Pulse is not running, the browser keeps the download.

## Android app

Pulse also ships a native Android app written in Kotlin (Jetpack Compose UI, OkHttp engine) in the `android/` folder. Electron does not run on Android, so this is a separate native build rather than the desktop app wrapped in a web view.

What it does:

- **Direct downloads:** multi-connection HTTP(S) downloads with per-segment progress, pause and resume (Range requests), speed display, and merging of parts when a download completes.
- **Video and audio:** paste a YouTube (or other yt-dlp supported) link to fetch its info and download the best video or MP3 audio. The yt-dlp and FFmpeg engines are embedded in the APK.
- **Torrents:** add magnet links or `.torrent` files, watch progress, peer and seed counts, and pause or resume downloads with the built-in libtorrent engine.
- **FTP and FTPS:** browse a server, download files with resume, and upload files picked from the device. FTP tasks appear in the main download list like other tasks.
- **Manhwa:** search Asura Scans, open a series, and download chapters page by page into organized folders.
- **Podcasts:** search Apple Podcasts, browse episodes, stream an episode in the app, or download it.
- **Nyaa RSS:** browse and search the official Nyaa feed, then add a result to the built-in torrent client, copy its magnet link, or open its page.
- **Automatic folders:** completed files are sorted into video, audio, image, archive, document, app and other folders by default. Turn off **Settings → General → Organize downloads into type folders** if you prefer one flat folder.
- **Runs in the background:** a foreground service with a live progress notification keeps downloads going while you use other apps.
- **Share to Pulse:** send a link from any app with the Android share sheet and Pulse offers to add it.
- **Multi-link detection:** paste or share text containing several HTTP(S) links and Pulse extracts up to 50 unique links, shows how many it found and adds them to the queue together. The clipboard watcher also offers to add newly copied links while the Add download dialog is open.
- **Languages:** English, Persian (RTL), Japanese and Russian, with light, dark and system themes.

Finished files are published to the public Downloads/Pulse folder on the device (via MediaStore), or to a folder you pick yourself in Settings → Save location (the choice is remembered across restarts; downloads stage in app-private storage and are moved there when they complete). With **Settings → General → Organize downloads into type folders** on (the default), completed files go into video, audio, image, archive, document, app or other subfolders; the built-in Audio and Video folders already match their type, while Podcasts, Torrents, FTP and Shared sit inside the matching type folder. For YouTube sign-in checks, open the Video tab and use **Sign in to YouTube** to log in inside the app, or import a cookies.txt file; the cookies are stored on the device and passed to yt-dlp for that download. Torrent files can be picked before downloading starts, and podcast episodes expose their chapters and transcripts when the feed provides them. The APK is comparatively large (about 160 MB) because it embeds yt-dlp, FFmpeg and libtorrent for arm64 and x86_64.

The release APK is built by GitHub Actions and signed with a stable release key stored in GitHub Secrets, so updates install over previous Pulse versions. Android still asks you to allow installs from this source the first time (Settings → Apps → Special app access → Install unknown apps). Builds before 1.0.64 were signed with per-run debug keys, so uninstall the old app once before installing 1.0.64 or newer. To build it yourself, install JDK 17 and Android SDK 35, then run `./gradlew assembleDebug` for a sideloadable debug APK (`android/app/build/outputs/apk/debug/`), or place a signing keystore at `android/app/pulse-release.keystore` with the `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_PASSWORD` and `ANDROID_KEY_ALIAS` environment variables set and run `./gradlew assembleRelease`.

## Multi-network downloads

On machines with more than one active network adapter, Pulse can spread direct HTTP connections across the adapters you choose.

1. Open **Settings → General**.
2. Turn on **Use multiple network adapters**.
3. Select two or more adapters and save.

The option requires at least two active adapters. It applies to direct HTTP downloads, not to BitTorrent or proxy traffic, and turns off automatically while a proxy is configured.

## HLS and DASH streams

Pulse can download HTTP Live Streaming (HLS) and MPEG-DASH video directly from a manifest.

- Paste a `.m3u8` playlist or `.mpd` manifest in **New download → HLS/DASH**.
- Pulse analyzes available streams with yt-dlp, then downloads the selected quality through yt-dlp and ffmpeg.
- Add a **Referer**, **User-Agent** or **Cookie** when a site requires them.
- Captured streams from the browser extension appear in the popup and can be sent to Pulse with one click.

HLS/DASH downloads require `yt-dlp` and `ffmpeg`. Pulse can install yt-dlp from **Settings → Tools** and detects ffmpeg from system paths or user data.

## Startup and bulk actions

- **Start minimized to tray:** enable **Settings → General → Start minimized to the tray at login** to keep Pulse out of the way when Windows or Linux starts it automatically. The tray icon still opens the main window.
- **Pause all:** use the **Pause all** button above the download list to stop every queued and active download at once. Paused downloads can be resumed individually.
- **Select multiple:** choose **Select** above the download list, tick any downloads, then pause, resume, move them to another queue or delete them together.
- **Download queues:** open **Manage queues** in the sidebar to add named queues, set daily time windows with overnight support, limit each queue's simultaneous downloads, and choose the queue used for new downloads. Quick presets cover nightly, work hours and weekend schedules, while each queue shows its local clock state, next transition and a live countdown. Boundaries are applied at the exact minute, with a one second fallback after sleep or clock changes.
- **Scheduled downloads:** pick a future local time in **New download** or in a download's details panel. Pulse keeps the transfer paused until that moment, then releases it automatically. Use **Clear schedule** to cancel the timer.
- **Backup and restore:** **Settings → Tools → Export settings** saves a JSON copy of preferences, rules, feeds, watches and subscriptions. **Import settings** restores that file. Cookies, passwords and GitHub tokens are intentionally excluded.

## Automatic retry and folder organization

Pulse can recover from short network outages without your attention and keep finished downloads tidy.

- **Automatic retry:** turn on **Settings → General → Retry failed downloads automatically** (on by default). When a download fails because of a network error, Pulse retries it up to 5 times with growing waits: 15 seconds, 45 seconds, 2 minutes, 5 minutes and 10 minutes. The failure notification is held while a retry is pending. Pausing, canceling or removing the task, or quitting Pulse, cancels the pending retry. Expired links and FTP uploads are not retried.
- **Category folders:** turn on **Settings → General → Organize completed files** (on by default for new installs) to move finished files into `video`, `audio`, `image`, `archive`, `document`, `app` or `other` folders inside your download folder. A matching organize rule uses its own folder first, and `other` catches extensions outside the lists.

## Usage tracking

Open **Usage** in the sidebar to see what your internet data was actually spent on, and at what hours.

- **Ranges:** switch between **Today**, **7 days**, **30 days** and **12 months**. The summary shows downloaded, uploaded and total data plus your busiest hour.
- **Timeline:** the bar chart groups usage by hour for today, by day for the 7 and 30 day ranges, and by month for 12 months. Click any bar to inspect that period: the downloads that moved the most data and the categories it was spent on.
- **Breakdowns:** **By category**, **By source** and **By host** show where the data went. Torrent traffic counts under BitTorrent, YouTube downloads under YouTube, and direct or podcast downloads under the server hostname.
- **Top downloads:** rank the largest transfers in the selected range with download and upload totals.
- **In-app media:** podcast playback and manhwa reader pages are counted as they stream, so listening or reading inside Pulse appears in the same totals.
- **Local history:** hourly totals and per-download usage are saved in `pulse-usage.json` inside Electron's `userData` folder, kept for 12 months and never uploaded anywhere. **Clear history** removes all recorded usage; active downloads keep counting from zero.

## GitHub integration

Open **GitHub** in the sidebar to search public repositories, download a repository ZIP for the default branch or a tag, and fetch release assets directly into the download queue. Add a personal access token in **Settings → Tools → GitHub token** to raise the GitHub API limit from 60 to 5,000 requests per hour.

## Nyaa RSS

Open **Nyaa RSS** in the sidebar to load the live feed from [`https://nyaa.si/?page=rss`](https://nyaa.si/?page=rss). Search terms are passed to Nyaa's official RSS query, and each entry shows its category, size, seeders and leechers. Select **Add torrent** to send the `.torrent` URL to Pulse's built-in BitTorrent client, or open the entry on Nyaa to view its details.

Save a search as a watch to check it on an interval. Watches notify you about new results, and **Auto-download new results** can add them to the queue automatically. Keep it off to review results yourself first. Availability of Nyaa may depend on your network or region; a VPN can help when the feed does not load.

## Manhwa

Open **Manhwa** in the sidebar to search Asura Scans and explore a series' chapter list. Download one chapter or select multiple chapters; page images are added to the download queue and organized under `Manhwa/<series>/<chapter>/`. Source availability can vary by network or region. Only download content you have the right to access.

## Podcasts and Podcast 2.0

Open **Podcasts** in the sidebar to search shows through Castbox and load their public RSS feed. Each show has a built-in player and a download action, so episodes can be listened to directly or saved to `Podcasts/<show>/` in your download folder. Downloads only use the public RSS enclosure URL, and DRM-protected or private feeds are not supported.

Subscribe to a show with the bell button to get a toast and system notification when new episodes appear. Subscriptions never download automatically; open the show and stream or download the episodes you want.

Pulse reads the [Podcast 2.0](https://podcastindex.org/podcast-standards) namespace when a publisher provides it:

- **Episode numbering:** season and episode numbers, plus trailer and bonus badges.
- **Chapters:** chapter lists load on demand and can be clicked to jump to that point in the episode.
- **Transcripts:** WebVTT, SRT, JSON, HTML and plain text transcripts open in the details panel. Each cue can be clicked to seek, and the active cue is highlighted during playback.
- **People and funding:** hosts, guests and other credited people, together with support or donation links from the show or the episode.
- **Feed identity:** the channel-level `podcast:guid`, funding, people and podcast metadata are kept with the loaded feed.

Transcript and chapter files are fetched only when you open them, limited in size, and cached for a short time. Feed URLs, artwork and these extra files go through the same proxy settings as other network traffic.

## Proxy support

Pulse can send its network traffic through an HTTP, HTTPS or SOCKS5 proxy. Open **Settings → Proxy**, enter the proxy address, and save. Leave the field empty for a direct connection.

| Scheme | Example | Notes |
| --- | --- | --- |
| HTTP | `http://127.0.0.1:8080` | Used when the address has no scheme |
| HTTPS | `https://proxy.example.com:8443` | Encrypted connection to the proxy itself |
| SOCKS5 | `socks5://127.0.0.1:1080` | Resolves host names locally |
| SOCKS5H | `socks5h://127.0.0.1:1080` | Resolves host names through the proxy |

Authentication is optional and can be embedded in the address:

```text
socks5://user:password@127.0.0.1:1080
```

Percent-encode special characters in the username or password, for example `@` becomes `%40`. `socks://` is accepted as an alias for `socks5://`. SOCKS4 is not supported.

The proxy applies to:

- Direct HTTP and HTTPS downloads, including segmented transfers and resume.
- YouTube, HLS/DASH and other yt-dlp downloads, plus the yt-dlp installer.
- GitHub API requests, repository downloads and release assets.
- Podcast RSS feeds, artwork, audio previews, chapters and transcripts.
- Update checks and update downloads.

BitTorrent traffic, including peer connections and trackers, stays direct. Pulse does not change the system proxy or the Chromium session proxy.

## Notifications

Pulse can show a system notification when a download completes or fails. Turn on **Settings → General → Show a notification when a download finishes or fails**. Failed downloads include the task name and the error detail. When **Retry failed downloads automatically** is on, the failure notification is held while a retry is pending. Notifications are best effort and depend on support in the operating system.

## Shutdown after download

Pulse can shut down the computer once your downloads have finished. Turn on **Settings → General → Shut down the computer when downloads finish**, or use the power button in the title bar. The toggle is armed one-shot: Pulse shows a toast when it is armed and turns it off as soon as the countdown starts, so a later launch cannot shut down unexpectedly.

When every active download has completed and no queued, scheduled or retrying tasks remain, Pulse shows a 60 second countdown banner with a **Cancel shutdown** button and a system notification. Choose **Cancel shutdown**, turn the setting off or add a new download to stop the countdown. If a completed download fails its checksum check, the countdown is canceled. When the timer ends, Pulse asks the operating system to shut down: `shutdown /s /t 0` on Windows, System Events on macOS, or `systemctl poweroff` with a `shutdown -h now` fallback on Linux.

## Development

### Requirements

- Node.js 20 or newer
- npm
- Windows or Linux
- Optional: `yt-dlp` and `ffmpeg` for video, audio and HLS/DASH downloads. Pulse can install yt-dlp from **Settings → Tools** and detects ffmpeg from system paths or user data.

### Commands

| Command | Purpose |
| --- | --- |
| `npm install` | Install dependencies |
| `npm run dev` | Start the app in development mode |
| `npm run typecheck` | Run TypeScript checks |
| `npm run build` | Build the production app |
| `npm start` | Run the built app |
| `npm run dist:win` | Build the Windows NSIS installer and portable build |
| `npm run dist:linux` | Build the Linux AppImage and `.deb` package |
| `npm run dist:mac` | Build the macOS universal DMG and ZIP (run on macOS) |
| `./gradlew assembleDebug` (in `android/`) | Build the Android APK (needs JDK 17 and Android SDK 35) |

Build output is written to `dist/`.

### Project structure

```text
src/
  main/       Electron main process: HTTP, YouTube, torrent engines, queue, persistence
  preload/    Secure window.pulse bridge
  renderer/   React and Tailwind UI
  shared/     Types and IPC contracts
extension/    Chrome, Edge and Firefox extension (Manifest V3)
resources/    App icons and optional bundled binaries
docs/         Screenshots and documentation assets
.github/      CI and release workflows
```

### Local data

- Settings and task state are stored in Electron's `userData` directory as `pulse-state.json`.
- Hourly usage history is stored in the same folder as `pulse-usage.json` and kept for 12 months. Clear it from **Usage → Clear history**.
- Unfinished HTTP downloads use `.pulse-part` and `.pulse-meta` sidecars.
- Proxy settings are stored in the same file. Embedded proxy credentials are saved as plain text.
- The global speed limit is available in **Settings → Bandwidth** or from the status bar.
- Optional binaries can be placed in `resources/bin/` (`yt-dlp` and `ffmpeg`) to bundle them with the app. Otherwise Pulse discovers them from system paths or user data.

## Troubleshooting

### YouTube bot detection

If YouTube asks you to confirm that you are not a bot:

1. Update `yt-dlp` in **Settings → Tools**.
2. Provide authentication:
   - **Browser cookies:** choose a logged-in browser.
   - **Cookies file:** load a `cookies.txt` exported with an extension such as "Get cookies.txt LOCALLY".
3. Re-analyze the link.

Keep `yt-dlp` newer than 2025.11 for JavaScript runtime support.

### Common issues

| Problem | Fix |
| --- | --- |
| Browser extension shows Offline | Start Pulse, enable browser integration, reload the extension, and check the port in **Settings → Tools**. |
| Chrome re-downloads old history | Reload the extension from `chrome://extensions` or `edge://extensions`. Takeover now ignores completed downloads and stale history entries. |
| Downloads stay in the browser | Turn on takeover in the popup, remove the site from domain exclusions, and make sure Pulse is running. |
| HLS/DASH analysis fails | Update yt-dlp, install ffmpeg, and add the required Referer, User-Agent or Cookie. |
| Multi-network is unavailable | Connect at least two active adapters, or disable the proxy, which takes priority over multi-network transfers. |
| AppImage does not start | Install `fuse2`, or run `./Pulse-*.AppImage --appimage-extract-and-run`. |
| SmartScreen warning on Windows | Builds are unsigned; choose **More info → Run anyway**. |
| Cookie database is locked | Close the browser before reading cookies, or use an exported `cookies.txt`. |
| Proxy downloads fail | Check the address, port and credentials in **Settings → Proxy**. Percent-encode special characters. SOCKS4 is not supported; use SOCKS5 or SOCKS5H. |
| Speed is lower than expected | Raise the connection count or remove the speed limit in **Settings → Bandwidth**. |

## Contributing

Contributions are welcome. Open an issue for bugs and feature requests, or submit a pull request.

Before opening a pull request:

- Run `npm run typecheck` and `npm run build`.
- Keep changes focused and describe the behavior you changed.
- When you add or change UI text, update all four locales in `src/renderer/src/i18n.ts` and `src/renderer/src/queueI18n.ts`, and the extension locales in `extension/_locales/`.

For security-sensitive reports, contact the maintainer privately instead of opening a public issue.

## Credits

Batch download support was inspired by [@mamfan](https://github.com/mamfan) and the original [pull request #8](https://github.com/TheGreatAzizi/Pulse-Download-Manager/pull/8). Thank you for the idea and the groundwork.

Pulse is built with [Electron](https://www.electronjs.org/), [React](https://react.dev/), [TypeScript](https://www.typescriptlang.org/), [Vite](https://vite.dev/), [Tailwind CSS](https://tailwindcss.com/), [yt-dlp](https://github.com/yt-dlp/yt-dlp), [WebTorrent](https://webtorrent.io/) and [ws](https://github.com/websockets/ws).

## License

GNU General Public License v3.0 or later.

Copyright (C) 2026 TheGreatAzizi.

See [LICENSE](LICENSE) for the full text. Pulse is free software; you can redistribute it and modify it under the terms of the GPL-3.0.

The bundled [Vazirmatn](https://github.com/rastikerdar/vazirmatn) Persian font is copyright 2015 The Vazirmatn Project Authors and is licensed under the SIL Open Font License 1.1. Its license text is included at [src/renderer/src/assets/fonts/OFL.txt](src/renderer/src/assets/fonts/OFL.txt) and in packaged builds at `resources/licenses/Vazirmatn-OFL.txt`.

<p align="center">
  <sub>If Pulse saves you time, consider starring the repository or supporting development.</sub>
</p>

[main-light]: docs/screenshots/final/main-light.png
[main-dark]: docs/screenshots/final/main-dark.png
[main-fa]: docs/screenshots/final/main-fa.png
[add-download]: docs/screenshots/final/add-download-en.png
[add-download-vod]: docs/screenshots/final/add-download-vod.png
[github-browser]: docs/screenshots/final/github-browser.png
[settings-general]: docs/screenshots/final/settings-general-light.png
[settings-multinetwork]: docs/screenshots/final/settings-multinetwork.png
[settings-proxy]: docs/screenshots/final/settings-proxy-light.png
[settings-appearance]: docs/screenshots/final/settings-appearance-light.png
[settings-browser]: docs/screenshots/final/settings-browser-light.png
[settings-about]: docs/screenshots/final/settings-about-light.png
[ext-popup]: docs/screenshots/final/extension-popup.png
[ext-options]: docs/screenshots/final/extension-options.png
[ftp-browser]: docs/screenshots/final/ftp-browser-upload.png
[podcast-browser]: docs/screenshots/final/podcast-browser.png
[podcast-details]: docs/screenshots/final/podcast-details.png
[podcast-transcript]: docs/screenshots/final/podcast-transcript.png
[nyaa-browser]: docs/screenshots/final/nyaa-browser.png
[manhwa-browser]: docs/screenshots/final/manhwa-browser.png
[share-desktop]: docs/screenshots/final/share-desktop.png
[android-library]: docs/screenshots/final/android-library.jpg
[android-library-dark]: docs/screenshots/final/android-library-dark.jpg
[android-video]: docs/screenshots/final/android-video.jpg
[android-torrents]: docs/screenshots/final/android-torrents.jpg
[android-ftp]: docs/screenshots/final/android-ftp.jpg
[android-browse]: docs/screenshots/final/android-browse.jpg
[android-settings]: docs/screenshots/final/android-settings.jpg
[android-share]: docs/screenshots/final/android-share.jpg
