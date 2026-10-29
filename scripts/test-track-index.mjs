import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = process.env.FLAC_CAST_TEST_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "package.json"));
const { build } = require("esbuild");
const result = await build({
  entryPoints: [join(root, "src/renderer/track-index.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  packages: "external",
  write: false
});
const module = { exports: {} };
new Function("require", "module", "exports", result.outputFiles[0].text)(require, module, module.exports);
const { buildTrackIndex } = module.exports;

const track = (id, title, artist, album, extra = {}) => ({ id, title, artist, album, ...extra });

test("builds a complete alphabet rail and points at the first track in each group", () => {
  const tracks = [
    track("a1", "Another", "Álvaro", "First"),
    track("a2", "Again", "Aurora", "Second"),
    track("b1", "Blue", "Bowie", "Third")
  ];
  const entries = buildTrackIndex(tracks, "artist", "asc", "es");
  assert.equal(entries.length, 26);
  assert.equal(entries[0].label, "A");
  assert.equal(entries[0].trackId, "a1");
  assert.equal(entries[1].trackId, "b1");
  assert.equal(entries[2].trackId, undefined);
});

test("reverses the alphabet rail with descending alphabetical order", () => {
  const entries = buildTrackIndex([track("z1", "Last", "Zulu", "Album")], "artist", "desc", "en");
  assert.equal(entries[0].label, "Z");
  assert.equal(entries[0].trackId, "z1");
  assert.equal(entries.at(-1).label, "A");
});

test("uses the available quality groups in their current sorted order", () => {
  const tracks = [
    track("hi1", "High", "Artist", "Album", { bitsPerSample: 24, sampleRate: 192000, bitrate: 9234000 }),
    track("hi2", "High two", "Artist", "Album", { bitsPerSample: 24, sampleRate: 192000, bitrate: 8712000 }),
    track("cd", "CD", "Artist", "Album", { bitsPerSample: 16, sampleRate: 44100 })
  ];
  assert.deepEqual(buildTrackIndex(tracks, "quality", "desc", "en").map(({ label, trackId }) => ({ label, trackId })), [
    { label: "24/192", trackId: "hi1" },
    { label: "16/44.1", trackId: "cd" }
  ]);
});

test("groups recently added tracks into years with unique months", () => {
  const tracks = [
    track("oct1", "One", "Artist", "Album", { addedAtMs: new Date(2026, 9, 20, 12).getTime() }),
    track("oct2", "Two", "Artist", "Album", { addedAtMs: new Date(2026, 9, 1, 12).getTime() }),
    track("sep", "Three", "Artist", "Album", { addedAtMs: new Date(2026, 8, 15, 12).getTime() }),
    track("dec25", "Four", "Artist", "Album", { addedAtMs: new Date(2025, 11, 10, 12).getTime() })
  ];
  const entries = buildTrackIndex(tracks, "added", "desc", "en-US");
  assert.deepEqual(entries.map((entry) => entry.label), ["2026", "2025"]);
  assert.deepEqual(entries[0].children.map(({ label, trackId }) => ({ label, trackId })), [
    { label: "10/26", trackId: "oct1" },
    { label: "09/26", trackId: "sep" }
  ]);
  assert.deepEqual(entries[1].children.map(({ label, trackId }) => ({ label, trackId })), [
    { label: "12/25", trackId: "dec25" }
  ]);
});
