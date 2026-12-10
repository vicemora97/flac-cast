# Flac Cast vX.Y.Z

Flac Cast is a local-first high-resolution audio player with Google Cast support. This release contains native downloads for Windows, macOS, and Linux built from tag `vX.Y.Z`.

## Downloads

| Operating system | Download | Status |
| --- | --- | --- |
| Windows x64 | `Flac-Cast-Windows-x64-Setup.exe` | Unsigned until this row explicitly states that SignPath signing was verified |
| macOS Apple silicon | `Flac-Cast-macOS-arm64.dmg` | Not Developer ID signed or notarized |
| Linux x64 | `Flac-Cast-Linux-x86_64.AppImage` | Unsigned |

Each artifact has a matching `.sha256` file. Verify the checksum before running the download.

For Windows in-app updates, attach the unmodified `RELEASES` manifest and the matching `FlacCast-X.Y.Z-full.nupkg` from the same build. Users installing manually should download Setup.exe. The in-app checker offers only stable releases.

## Code signing policy

Read the project's [Code signing policy](https://github.com/vicemora97/flac-cast/blob/main/docs/CODE_SIGNING_POLICY.md).

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

Remove the SignPath acknowledgement from an unsigned prerelease only if the policy link and unsigned status remain prominent. Never describe an artifact as signed until its Authenticode signature has been verified after downloading the final release asset.

## Privacy and source

- [Privacy policy](https://github.com/vicemora97/flac-cast/blob/main/PRIVACY.md)
- [GNU GPL v3.0 or later license](https://github.com/vicemora97/flac-cast/blob/main/LICENSE)
- [Third-party notices](https://github.com/vicemora97/flac-cast/blob/main/THIRD_PARTY_NOTICES.md)
- [Trademark policy](https://github.com/vicemora97/flac-cast/blob/main/TRADEMARKS.md)
- [Source for this release](https://github.com/vicemora97/flac-cast/tree/vX.Y.Z)
- [FFmpeg 6.1.1 source and platform-binary provenance](https://github.com/vicemora97/flac-cast/blob/main/THIRD_PARTY_NOTICES.md#ffmpeg-binary-and-source)

## Changes

Copy the matching version section from `CHANGELOG.md` here.
