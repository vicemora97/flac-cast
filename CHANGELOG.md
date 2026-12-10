# Changelog

All notable changes to Flac Cast are documented in this file.

## [Unreleased]

## [1.1.2] - 2026-12-10

### Added

- Added **Help → Check for updates**. Installed Windows x64 builds can prepare newer stable updates from GitHub and let you choose when to restart. macOS, Linux, and portable Windows builds offer the official download page. The first public version with this menu must be installed manually.
- Added native menus, animated playback controls, a badge for manually queued tracks, and a track index that follows the active sort, with collapsible years for date sorting.
- Added an option, enabled by default, to save synchronized lyrics as local `.lrc` files for offline reuse.

### Changed

- Flac Cast prepares up to five upcoming Cast tracks in the background, including manually queued tracks. It can reuse compatible versions without reloading the current song. Supported originals are preserved; selecting an unprepared file can still take time.
- Sped up library refreshes with bounded scanning concurrency and avoided rebuilding the view when nothing changed.

### Fixed

- Cast now verifies that the receiver actually started the selected track. Unknown AIFF profiles are tried separately so a rejection cannot start another song. Successful compatibility formats are remembered per receiver for the session. Thanks to [@hellquist413](https://github.com/hellquist413) for reporting [#13](https://github.com/vicemora97/flac-cast/issues/13) and contributing the preventive approach in [#14](https://github.com/vicemora97/flac-cast/pull/14).
- Prevented stale Cast status from immediately resetting shuffle and repeat.
- Improved synchronized-lyrics matching and retry behavior for transient LRCLIB failures.
- Adjusted the library toolbar so controls fit better in narrower windows.

## [1.1.1] - 2026-10-08

### Added

- Added A–Z/Z–A ordering, persistent large/medium/small grid sizing, and an information-rich list layout for Albums and Artists.
- Added album and artist context menus for playback, album file location and metadata, and safe Google searches for albums and each participating artist.
- Added prominent Play Album and Play Artist actions in collection cards and detail views.
- Added a packaged-Windows uninstall action under About, backed by Squirrel's registered Windows uninstaller and a native confirmation dialog.

### Changed

- Reduced idle renderer memory pressure by generating bounded local artwork thumbnails and releasing off-screen artwork resources after a grace period.
- Documented the Windows uninstall paths while keeping music files outside the uninstall operation.

### Fixed

- Restored the active track identity before retrying Cast playback after a session recovery, preventing compact status frames from losing end-of-track context.
- Treated a local decoder error within the verified final playback window as a completed track so valid files with malformed trailing data still advance.

### Tests

- Added regression coverage for artwork sizing, collection sorting and summaries, Cast recovery identity, and local near-end decoder failures.

## [1.1.0] - 2026-09-24

### Fixed

- Updated the XML dependency used by native packaging to a patched release before producing the 1.1.0 artifacts.
- Kept local shuffle and repeat controls selected while the Cast receiver acknowledges the latest queue-mode intent, without blocking later Google Home changes.
- Prevented stale compact Cast status frames from moving already-played tracks back into the upcoming queue.
- Kept playback history, the current item, and future Cast items disjoint so duplicate track identities cannot confuse queue reconciliation.
- Reordered only the future portion of a scheduled queue, preserving the played prefix across receiver-side track transitions.
- Added regression coverage for delayed queue-mode acknowledgements, compact next-track status frames, duplicate history items, and remote future-order reconciliation.

## [1.0.12] - 2026-09-23

### Fixed

- Prevented a disconnected Cast session from replacing the local now-playing track with stale receiver metadata.
- Preserved an explicit pause when a delayed Cast reconnect or queue load completes, while still honoring remote Google Home play and pause commands.
- Hardened Cast play, pause, and seek acknowledgements against callbacks from replaced sessions and added correlated command diagnostics.
- Recognized receivers buffering at the final timestamp as terminal and verified the receiver state before advancing a queue that remains stuck at the end.
- Preserved the requested timestamp when a receiver rejects a late-track FLAC seek, with bounded media and transport recovery instead of restarting at zero or entering a reconnect loop.
- Added regression coverage for local/Cast track adoption, terminal playback states, delayed commands, and seek recovery state.

## [1.0.11] - 2026-09-15

### Changed

- Ordered the Albums grid alphabetically by album title, using album artist only to break ties.

### Fixed

- Grouped album views by album artist instead of individual track artist, preventing featured performers from splitting one release into multiple cards.

## [1.0.10] - 2026-09-08

### Fixed

- Prevented volume commands from dereferencing a closed Cast receiver controller, and ignored acknowledgements belonging to a replaced session.
- Exposed the exact Custom Receiver launch failure when playback falls back to Google's Default Media Receiver.
- Invalidated evicted prepared-track entries and verified cached files before reuse; protected active, upcoming, and in-flight cache files during serialized cleanup.
- Opened HTTP media files before sending successful response headers, avoiding false partial-content responses for missing cache files.
- Reconciled failed Cast queue mutations against receiver status, with longer acknowledgement deadlines and bounded retries that wait for outstanding commands before recalculating the queue.
- Discarded obsolete queue updates after playback/session changes and preserved the receiver's current item during automatic transitions.
- Served valid multi-range HTTP requests as full responses instead of rejecting them solely for containing multiple ranges, and cleaned up audio file streams when clients disconnect.

### Added

- Added persistent player color settings: neutral, static artwork, and smooth three-color cycling with adjustable intensity and cycle duration.
- Added opt-in RMS-based music reaction for local and Cast playback, with bounded background analysis, reduced-motion support, and cancellation while hidden or disabled.
- Added on-demand FLAC metadata sanitization with unchanged encoded audio and byte-range support, avoiding a full cold-start NAS copy for supported containers.
- Added local HTTP transfer completion/interruption diagnostics and regression tests for delayed queue acknowledgements, stale updates, automatic transitions, and byte-range transfers.
- Added startup stage timings, explicit FLAC cache outcomes, and correlated Cast dispatch/HTTP identifiers to diagnose slow cold starts without changing playback behavior.

## [1.0.9] - 2026-08-30

### Fixed

- Retried macOS DMG creation after a transient `hdiutil: Resource busy` failure, removing partial output before each bounded retry.

## [1.0.8] - 2026-08-30

### Added

- Added a registered, branded Flac Cast Custom Web Receiver with native Cast queue, Previous/Next, repeat, shuffle, seek, and media-status integration.
- Added an optional HDR-enhanced display mode with automatic, SDR, and HDR selections while preserving the existing SDR appearance by default.
- Added a dedicated unpublished Google Cast development receiver and documented the validation, promotion, and rollback workflow for receiver releases.
- Added a 512×512 official application icon suitable for Google Cast and other distribution surfaces.

### Changed

- Google Cast playback now prefers the published Flac Cast receiver and retains Google's Default Media Receiver as a compatibility fallback.
- Desktop and remote Cast controllers now exchange queue order, repeat, and shuffle state without rebuilding the playing item.
- Source development runs now select the development Cast application automatically, while packaged builds continue to use the published production receiver.
- GitHub Pages deployment now watches both the production and development receiver directories.

### Fixed

- Prevented shuffle and repeat updates from briefly stopping or reloading the current Cast track.
- Stabilized Cast queue transitions, manual FIFO insertion, and status adoption so remote and desktop controls do not skip or double-start tracks.
- Treated a remote Google Home Stop as intentional instead of automatically reconnecting and resuming playback.

## [1.0.7] - 2026-08-25

### Added

- Added recently-added sorting based on the first time Flac Cast discovers each file, with newest-first and oldest-first order options.

### Changed

- Audio-quality groups now use track title A–Z as their stable secondary order.

### Fixed

- Retried Cast queue synchronization after a track transition so FIFO tracks added while the receiver was loading cannot be skipped by the scheduled queue.
- Inserted new Cast FIFO entries directly before the scheduled queue, kept a valid next item during receiver updates, and prevented concurrent advances from consuming a queued track without starting it.

## [1.0.6] - 2026-08-21

### Added

- Added a trademark policy that distinguishes the GPL-licensed source from the official Flac Cast name, icon, and release identity.

### Fixed

- Corrected the Windows installer product metadata so `ProductName` is consistently reported as `Flac Cast`, as required by the published code-signing policy.

## [1.0.5] - 2026-08-21

### Added

- Added track context-menu shortcuts for opening the corresponding artist or album.
- Added browser-style Back and Forward library navigation with search and scroll restoration.
- Added a delayed, state-verified Cast queue watchdog that advances only when the receiver remains stuck on the same completed track.

### Changed

- Active Cast queues now update in place when shuffle, repeat, or upcoming tracks change, avoiding a reload of the song currently playing.
- List repeat is now contextual and loops the playlist, album, artist, or track list that started playback.
- Clean uncached FLAC files start directly while the bounded upcoming window is prepared in the background, reducing first-play latency for NAS libraries.
- Prepared files are routed into the receiver queue, and only changed future items are replaced instead of rebuilding the complete queue.
- Successful delivery profiles are learned per receiver and technical FLAC profile so future prewarming can prepare the proven compatible variant.
- Immutable prepared media is reused through HTTP keep-alive, cache validators, and asynchronous file metadata reads with response timing for diagnostics.
- Receiver volume polling is less frequent without delaying playback-state updates.
- Cast discovery performs a short bounded mDNS refresh burst when its panel opens.
- Local builds inside OneDrive folders can overwrite generated artifacts when OneDrive temporarily denies deleting the `dist` directory.

### Fixed

- Preserved the repeat selection across Cast track changes instead of allowing a transient receiver `REPEAT_OFF` loading status to clear it.
- Preserved the active track and position when the Cast control socket closes unexpectedly, with one bounded automatic session reconstruction.
- Isolated reconstructed Cast sessions from stale queue synchronization, prewarming, and end-of-track watchdog callbacks.
- Kept physical receiver volume separate from Cast media-session volume so queue and playback changes no longer make the soundbar slider flash an incorrect value.

## [1.0.4] - 2026-08-20

### Added

- Added WAV, MP3, M4A/ALAC, AAC, Ogg Vorbis, Opus, AIFF, and AIF library indexing and playback alongside FLAC.
- Added album sorting and an independent ascending/descending order selector for text and quality sorts.
- Added a real bounded Google Cast queue so compatible Google Home surfaces can expose receiver-side Previous, Next, and repeat controls.
- Added automatic local WAV preparation when Chromium cannot decode a supported source container directly.

### Changed

- Long now-playing track titles scroll independently using the same slow marquee behavior as long artist lists.
- Cast queues preserve the manual FIFO priority layer and include recent history for receiver-side Previous.
- Search-index sorting now follows both the selected criterion and direction.
- Cast compatibility fallback now tries FLAC at up to 24-bit/48 kHz before universal dithered WAV PCM at up to 16-bit/48 kHz, and reports the effective output rate.

### Fixed

- Added one-shot Cast session recovery and cache-busted direct-audio retry before WAV fallback when a stale receiver session rejects an otherwise valid file.
- Added one-shot receiver-session recovery and a cache-busted `QUEUE_LOAD` retry before disabling remote queue controls for the connection.
- Prevented delayed events from an abandoned Cast socket from disconnecting its replacement session, limited each track change to one soft receiver reconnection, and verified WAV stability before reporting playback.
- Prevented the desktop auto-advance timer from reloading a track that an active receiver-side queue had already started.
- Added automatic recovery when a queued item fails after a receiver-side transition, while preventing retry loops.
- Restored verified single-track playback when a receiver rejects `QUEUE_LOAD`, preventing optional remote queue support from breaking Cast startup.
- Removed the successful `LOAD` followed by `QUEUE_LOAD` sequence that audibly restarted every Cast track after roughly one second.

## [1.0.3] - 2026-08-18

### Added

- Added a manual library refresh button that immediately runs an incremental scan across every configured local or NAS folder.

## [1.0.2] - 2026-08-18

### Added

- Licensed the project under GNU GPL v3.0 or later and added privacy, security, contribution, governance, conduct, code-signing, and third-party policies.
- Added dependency-license validation to CI and public GitHub issue/pull-request templates.
- Added Linux x64 AppImage packaging and documented a unified Windows, macOS, and Linux release.
- Added a green active-track state and an animated three-bar playback indicator to track lists.

### Changed

- LRCLIB is queried only after an explicit Lyrics action instead of automatically on every track start.
- The About view now exposes the license, privacy policy, and code signing policy.
- Replaced remaining personal-name package metadata with project handles or contributor attribution.

### Fixed

- Refined the auto-hiding library toolbar and queue panel state.
- Improved synchronized-lyrics matching, instrumental detection, and timestamp seeking.

## [1.0.1] - 2026-08-14

### Changed

- Added a localized About view with creator and macOS packaging credits, the running app version, and a repository shortcut.
- Standardized Windows and macOS release artifact names for a shared GitHub release.
- Updated Electron from 37.4.0 to 43.4.0 to include current security fixes.
- Made Windows and macOS packagers infer the Electron version from the locked project dependency.
- Synchronized the package manifest and lockfile version.
- Added reproducible GitHub Actions validation for pushes and pull requests.
- Expanded release and cross-platform documentation.

### Fixed

- Selected the LAN address that shares a subnet with the connected Cast receiver, preventing WSL, Hyper-V, Docker, VPN, and other virtual adapters from publishing unreachable media URLs.
- Prevented multiple Flac Cast instances from starting competing Cast sessions and media servers.
- Added complete Cast music metadata for album artist, track number, and disc number.
- Moved library searching and sorting to a background index and bounded visible result rendering for large libraries.
- Prioritized manually queued tracks within the bounded Cast preparation cache.

## [1.0.0] - 2026-08-14

### Added

- Local and NAS-hosted FLAC library indexing with persistent metadata and artwork caches.
- Track, album, artist, playlist, queue, search, sorting, and synchronized lyrics views.
- Local playback, shuffle, repeat, session restoration, media keys, tray controls, and Windows taskbar controls.
- Google Cast discovery, lossless FLAC delivery, WAV PCM fallback, seeking, volume synchronization, and queue prewarming.
- English and Spanish interfaces.
- Windows x64 packaging and an unsigned Squirrel installer.
- macOS Apple silicon packaging and an unsigned DMG installer.

[Unreleased]: https://github.com/vicemora97/flac-cast/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/vicemora97/flac-cast/compare/v1.0.12...v1.1.0
[1.0.12]: https://github.com/vicemora97/flac-cast/compare/v1.0.11...v1.0.12
[1.0.11]: https://github.com/vicemora97/flac-cast/compare/v1.0.10...v1.0.11
[1.0.10]: https://github.com/vicemora97/flac-cast/compare/v1.0.9...v1.0.10
[1.0.9]: https://github.com/vicemora97/flac-cast/compare/v1.0.8...v1.0.9
[1.0.8]: https://github.com/vicemora97/flac-cast/compare/v1.0.7...v1.0.8
[1.0.7]: https://github.com/vicemora97/flac-cast/compare/v1.0.6...v1.0.7
[1.0.6]: https://github.com/vicemora97/flac-cast/compare/v1.0.5...v1.0.6
[1.0.5]: https://github.com/vicemora97/flac-cast/compare/2de1eb9...v1.0.5
[1.0.4]: https://github.com/vicemora97/flac-cast/compare/v1.0.3...2de1eb9
[1.0.3]: https://github.com/vicemora97/flac-cast/compare/v1.0.2...v1.0.3
[1.0.2]: https://github.com/vicemora97/flac-cast/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/vicemora97/flac-cast/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/vicemora97/flac-cast/releases/tag/v1.0.0
