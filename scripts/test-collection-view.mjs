import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = process.env.FLAC_CAST_TEST_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "package.json"));
const { build } = require("esbuild");
const result = await build({
  entryPoints: [join(root, "src/renderer/collection-view.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  packages: "external",
  write: false
});
const module = { exports: {} };
new Function("require", "module", "exports", result.outputFiles[0].text)(require, module, module.exports);
const {
  normalizeCollectionGridSize,
  normalizeCollectionSortDirection,
  normalizeCollectionViewMode,
  sortCollectionItems,
  summarizeCollectionTracks
} = module.exports;

test("normalizes persisted collection preferences", () => {
  assert.equal(normalizeCollectionSortDirection("desc"), "desc");
  assert.equal(normalizeCollectionSortDirection("invalid"), "asc");
  assert.equal(normalizeCollectionViewMode("list"), "list");
  assert.equal(normalizeCollectionViewMode("invalid"), "grid");
  assert.equal(normalizeCollectionGridSize("medium"), "medium");
  assert.equal(normalizeCollectionGridSize("invalid"), "large");
});

test("sorts collection labels in both directions without mutating the source", () => {
  const source = [{ title: "Álbum 10" }, { title: "album 2" }, { title: "Beta" }];
  assert.deepEqual(sortCollectionItems(source, (item) => item.title, "asc", "es").map((item) => item.title), ["album 2", "Álbum 10", "Beta"]);
  assert.deepEqual(sortCollectionItems(source, (item) => item.title, "desc", "es").map((item) => item.title), ["Beta", "Álbum 10", "album 2"]);
  assert.deepEqual(source.map((item) => item.title), ["Álbum 10", "album 2", "Beta"]);
});

test("summarizes album and artist track metadata", () => {
  const summary = summarizeCollectionTracks([
    { artist: "Artist B", fileExtension: ".flac", durationSeconds: 125, bitsPerSample: 24, sampleRate: 96000, discNumber: 1 },
    { artist: "Artist A", fileExtension: "wav", durationSeconds: 65, bitsPerSample: 16, sampleRate: 44100, discNumber: 2 },
    { artist: "Artist B", fileExtension: "FLAC", durationSeconds: 10, bitsPerSample: 24, sampleRate: 96000, discNumber: 2 }
  ]);
  assert.equal(summary.durationSeconds, 200);
  assert.deepEqual(summary.artists, ["Artist A", "Artist B"]);
  assert.deepEqual(summary.formats, ["FLAC", "WAV"]);
  assert.deepEqual(summary.bitsPerSample, [16, 24]);
  assert.deepEqual(summary.sampleRates, [44100, 96000]);
  assert.equal(summary.discCount, 2);
});
