# Bundled binaries and files

Place optional executables here before packaging:

- `yt-dlp.exe` (Windows) / `yt-dlp` (Linux)
- `ffmpeg.exe` (Windows) / `ffmpeg` (Linux)

Pulse looks for them at runtime in this order:

1. The path configured in **Settings → Tools**
2. This folder (bundled with the app as `resources/bin`)
3. The system `PATH`
4. `python -m yt_dlp` (yt-dlp only)

You can also install `yt-dlp` automatically from **Settings → Tools**; it is saved to
the app's user-data folder and does not require this directory.

## Bootable USB helpers

These files are bundled for the bootable USB writer and are used without a network
connection during a write:

- `uefi-ntfs/uefi-ntfs.img` from the Rufus project (GPL-3.0-or-later, see `uefi-ntfs/LICENSE.txt`).
  It is the 1 MiB UEFI:NTFS bootloader image written to the small UEFI:NTFS partition so
  UEFI firmware can boot from NTFS and exFAT drives. SHA-256:
  `72683fa1250eeea772d3399277b434d4e55ba8dd0dc926e52d817e701fc2eb9e`.
- `fido/Fido.ps1` from the Rufus Fido project (GPL-3.0-or-later, see `fido/LICENSE.txt`).
  Pulse runs it locally to look up the current official Microsoft Windows ISO download
  link that the selected edition and language provide. Pulse does not bundle or
  redistribute Windows.
- `e2fs/e2fsprogs.exe` from unpins/e2fsprogs (MIT wrapper, e2fsprogs tools under GPL-2.0;
  see `e2fs/LICENSE.txt` and `e2fs/GPL-2.0.txt`). Pulse uses its bundled `mke2fs` to create
  the ext4 persistence image (`casper-rw` or `persistence`). SHA-256:
  `254e9260e9b1170e34fb27cff893d1294cadacaf42257e2dd145d8e786c558b2`.
- `wimlib/wimlib-imagex.exe` and `wimlib/libwim-15.dll` from wimlib 1.14.5 for Windows
  (GPL-3.0-or-later or LGPL-2.1-or-later for the library; see `wimlib/COPYING.txt`,
  `wimlib/COPYING.GPLv3.txt`, `wimlib/COPYING.LGPL.txt` and
  `wimlib/COPYING.libdivsufsort-lite.txt`). Pulse runs `wimlib-imagex info --xml` to read
  the edition list from `sources/install.wim` or `sources/install.esd` on a mounted Windows
  ISO without requiring administrator rights. SHA-256: `wimlib-imagex.exe`
  `34c0c4165591ad1f592837ed99d08273c58d6ed3fe0ed6360cf34e7b0739b353`,
  `libwim-15.dll` `ba853ee1e3fc5f5798581f02e8e066ba07a0a2375f0bf444fe981431fd508495`.
