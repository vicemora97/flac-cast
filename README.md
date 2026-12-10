# Flac Cast

[![License: GPL v3 or later](https://img.shields.io/badge/License-GPL_v3_or_later-blue.svg)](LICENSE)
[![CI](https://github.com/vicemora97/flac-cast/actions/workflows/ci.yml/badge.svg)](https://github.com/vicemora97/flac-cast/actions/workflows/ci.yml)

Flac Cast is a desktop music player for local and network-hosted audio libraries. It plays music locally, browses metadata and artwork, manages playlists and queues, and streams audio to Google Cast receivers over the local network.

The application does not upload music to a cloud service. Local playback uses a loopback HTTP endpoint, while Cast receivers read an ephemeral LAN URL served directly by the PC.

## Highlights

- Multiple local, mapped-drive, UNC, and NAS library folders.
- Recursive FLAC, WAV, MP3, M4A/ALAC, AAC, Ogg, Opus, and AIFF indexing with an incremental metadata cache.
- Embedded artwork plus `cover`, `folder`, `front`, and `album` sidecar artwork.
- Track, album, artist, playlist, and search views, with Back/Forward navigation, album/artist grid and list layouts, adjustable card sizes, and contextual actions.
- Artist, title, album, audio-quality, and recently-added track sorting, plus independent A–Z/Z–A ordering for Albums and Artists.
- Local playback with previous, next, shuffle, contextual list repeat, and track repeat.
- A FIFO manually-added queue layered above the scheduled playback queue.
- Synced lyrics through LRCLIB, with instrumental-track detection and an official LRCGET contribution path when a match is missing.
- English default interface and an English/Spanish language selector.
- Google Cast discovery, receiver queueing, playback, seeking, pause/resume, repeat, and synchronized physical-receiver volume.
- Direct source-format delivery with lossless FLAC repacking, compatible FLAC, and universal WAV PCM fallbacks learned per receiver and audio profile.
- Resilient Cast sessions with accelerated discovery, bounded automatic reconnection, and a verified end-of-track watchdog.
- A bounded Cast preparation cache that prioritizes manually queued tracks and reuses up to eight prepared files without exceeding approximately 1 GiB.
- Global media keys and a notification-area/menu-bar tray, plus Windows taskbar thumbnail controls.
- Automatic library watching with a periodic NAS-safe consistency scan.
- Persistent libraries, playlists, window placement, and playback session.
- No accounts, telemetry, or cloud music upload.

## Requirements

- Windows 10 or Windows 11, x64; macOS 12 or later on Apple silicon for the current macOS package; or a modern x64 Linux desktop for the AppImage.
- Node.js and npm for development.
- A local or network-accessible library containing supported audio files.
- Computer and Cast receiver on the same LAN for casting.
- Private-network firewall access for Electron when using Cast.

## Development

```text
npm install
npm run dev
```

On Windows PowerShell, use `npm.cmd` if script execution policy blocks `npm.ps1`.

Useful commands:

```text
npm run check
npm run build
npm run package:win   # Windows only
npm run make:win      # Windows only
npm run package:mac   # macOS only
npm run make:mac      # macOS only
npm run package:linux # Linux only
npm run make:linux    # Linux only
```

Development runs automatically use the unpublished Google Cast receiver registered for authorized test devices. Packaged applications use the production receiver. See the [Google Cast pipeline](docs/CASTING.md) before modifying or promoting receiver code.

Release artifacts are created under:

```text
out/make/squirrel.windows/x64/Flac-Cast-Windows-x64-Setup.exe
out/make/dmg/Flac-Cast-macOS-arm64.dmg
out/make/appimage/Flac-Cast-Linux-x86_64.AppImage
```

The current Windows installer is unsigned, and the macOS build is not Developer ID signed or notarized. Smart App Control, SmartScreen, or Gatekeeper may block these artifacts. Development can continue from a source checkout; public distribution should use trusted platform signing. The Linux AppImage is likewise unsigned and runs with `--no-sandbox`, since Electron's setuid sandbox helper cannot work once packaged inside an AppImage.

The Windows Setup includes Squirrel's uninstaller. Remove Flac Cast from **Windows Settings → Apps → Installed apps**, or open Flac Cast's **About** tab and choose **Uninstall Flac Cast**. Uninstalling the application never deletes music files.

## Data location

For compatibility with early builds, application state remains under:

On Windows this is `%APPDATA%\Hires Local`; on macOS it is `~/Library/Application Support/Hires Local`; on Linux it is `~/.config/Hires Local`.

This directory contains settings, the library index, deduplicated artwork, and the lyrics cache. Temporary Cast conversions use the operating-system temporary directory.

## Documentation

- [Documentation index](docs/README.md)
- [User guide](docs/USER_GUIDE.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Google Cast pipeline](docs/CASTING.md)
- [Cast receiver release process](docs/CAST_RECEIVER_RELEASE.md)
- [Development guide](docs/DEVELOPMENT.md)
- [Release guide](docs/RELEASE.md)
- [Data, cache, privacy, and security](docs/DATA_AND_SECURITY.md)
- [Privacy policy](PRIVACY.md)
- [Security policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md)
- [Code of conduct](CODE_OF_CONDUCT.md)
- [Project governance](GOVERNANCE.md)
- [Code signing policy](docs/CODE_SIGNING_POLICY.md)
- [Open-source release checklist](docs/OPEN_SOURCE_RELEASE.md)
- [Third-party notices](THIRD_PARTY_NOTICES.md)
- [Trademark policy](TRADEMARKS.md)
- [Asset provenance](ASSETS.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)
- [Changelog](CHANGELOG.md)

## License

Copyright (C) 2026 Flac Cast contributors.

Flac Cast is free software licensed under the [GNU General Public License version 3 or later](LICENSE). You may use, study, modify, and redistribute it under that license. Distributed builds are provided without warranty. Third-party components remain under their respective terms; see [third-party notices](THIRD_PARTY_NOTICES.md).

The `"private": true` package-manifest field only prevents accidental publication to the npm registry. It does not make this GPL-licensed repository proprietary.

The GPL licenses the source code, not the right to present a modified build as an official release. Forks and redistributors must follow the [trademark policy](TRADEMARKS.md) when using the Flac Cast name, icon, or release branding.

## Code signing policy

The current downloads are unsigned unless a release explicitly says otherwise. The project is preparing an application to SignPath Foundation and publishes the complete [code signing policy](docs/CODE_SIGNING_POLICY.md), including roles, release controls, and privacy links.

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

## Current audio limitations

Local playback uses Chromium's normal operating-system audio path, so it is not currently exclusive-mode or guaranteed bit-perfect. On Windows, it does not use WASAPI exclusive mode. Cast prefers the original source format; FLAC can be sanitized without re-encoding, then converted to compatible FLAC at up to 24-bit/48 kHz when required. Dithered WAV PCM at up to 16-bit/48 kHz is the final compatibility fallback. Lossy inputs remain lossy even when wrapped in WAV.

## Project status

Flac Cast is under active development. **Help → Check for updates** queries GitHub on demand. Windows x64 installations can prepare a newer stable release in place when its Squirrel update assets are published; portable Windows, macOS, and Linux builds open the official download page instead. The first build that includes this menu must be installed manually. See the [release guide](docs/RELEASE.md) for packaging and signing details.
