import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = process.env.FLAC_CAST_TEST_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "package.json"));
const { build } = require("esbuild");
const result = await build({
  entryPoints: [join(root, "src/main/lyrics.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  packages: "external",
  write: false
});
const module = { exports: {} };
new Function("require", "module", "exports", result.outputFiles[0].text)(require, module, module.exports);
const { LyricsService, artistSearchTerms, createTrackKey, scoreCandidate } = module.exports;

const track = {
  title: "Memories of You",
  artist: "Tetsuya Kobayashi; Persona Music Live Band",
  album: "Persona Music Live Band",
  durationSeconds: 394
};

test("artist lookup includes the full credit and individual collaborators", () => {
  assert.deepEqual(artistSearchTerms(track.artist), [
    "tetsuya kobayashi persona music live band",
    "tetsuya kobayashi",
    "persona music live band"
  ]);
});

test("a synchronized lyric credited to the primary artist is accepted", () => {
  const score = scoreCandidate({
    trackName: "Memories of You",
    artistName: "Tetsuya Kobayashi",
    albumName: "Persona Music Live Band",
    duration: 393.5
  }, track, 394);
  assert.ok(score >= 140, `expected a strong match, received ${score}`);
});

test("an unrelated artist with the same song title is rejected", () => {
  assert.equal(scoreCandidate({
    trackName: "Memories of You",
    artistName: "Unrelated Artist",
    albumName: "Other Album",
    duration: 394
  }, track, 394), 0);
});

test("version 4 negative cache entries are retried after the lookup upgrade", async () => {
  const folder = await mkdtemp(join(tmpdir(), "flac-cast-lyrics-"));
  const key = createTrackKey(track, 394);
  await writeFile(join(folder, "lyrics-cache.json"), JSON.stringify({
    version: 4,
    entries: { [key]: { status: "missing", fetchedAt: Date.now() } }
  }));

  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url) => {
    requests.push(String(url));
    if (String(url).includes("/api/get")) return new Response(null, { status: 404 });
    return Response.json([{
      trackName: "Memories of You",
      artistName: "Tetsuya Kobayashi",
      albumName: "Persona Music Live Band",
      duration: 394,
      syncedLyrics: "[00:01.00]First line\n[00:04.50]Second line"
    }]);
  };

  try {
    const service = new LyricsService(folder, "test");
    const lookup = await service.getSyncedLyrics(track);
    assert.equal(lookup.status, "found");
    assert.ok(requests.length >= 2, "the old negative cache entry should not suppress a new lookup");
  } finally {
    globalThis.fetch = originalFetch;
    await rm(folder, { recursive: true, force: true });
  }
});

test("transient LRCLIB overload responses are retried and eventually succeed", async () => {
  const folder = await mkdtemp(join(tmpdir(), "flac-cast-lyrics-retry-"));
  const originalFetch = globalThis.fetch;
  let attempts = 0;
  globalThis.fetch = async (url) => {
    attempts += 1;
    if (attempts < 3) {
      return new Response(null, { status: 503, headers: { "Retry-After": "0" } });
    }
    if (String(url).includes("/api/get")) {
      return Response.json({
        trackName: track.title,
        artistName: "Tetsuya Kobayashi",
        albumName: track.album,
        duration: 394,
        syncedLyrics: "[00:01.00]First line\n[00:04.50]Second line"
      });
    }
    return Response.json([]);
  };

  try {
    const service = new LyricsService(folder, "test");
    const lookup = await service.getSyncedLyrics(track);
    assert.equal(lookup.status, "found");
    assert.equal(attempts, 3);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(folder, { recursive: true, force: true });
  }
});

test("temporary network failures are retried instead of being cached as missing", async () => {
  const folder = await mkdtemp(join(tmpdir(), "flac-cast-lyrics-network-retry-"));
  const originalFetch = globalThis.fetch;
  let attempts = 0;
  globalThis.fetch = async () => {
    attempts += 1;
    if (attempts === 1) throw new TypeError("fetch failed");
    return Response.json({
      trackName: track.title,
      artistName: "Tetsuya Kobayashi",
      albumName: track.album,
      duration: 394,
      syncedLyrics: "[00:01.00]First line\n[00:04.50]Second line"
    });
  };

  try {
    const service = new LyricsService(folder, "test");
    const lookup = await service.getSyncedLyrics(track);
    assert.equal(lookup.status, "found");
    assert.equal(attempts, 2);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(folder, { recursive: true, force: true });
  }
});

test("found synchronized lyrics are saved as readable LRC files by default", async () => {
  const folder = await mkdtemp(join(tmpdir(), "flac-cast-lyrics-local-"));
  const originalFetch = globalThis.fetch;
  const syncedLyrics = "[00:01.00]First line\n[00:04.50]Second line";
  globalThis.fetch = async () => Response.json({
    trackName: track.title,
    artistName: "Tetsuya Kobayashi",
    albumName: track.album,
    duration: 394,
    syncedLyrics
  });
  try {
    const service = new LyricsService(folder, "test");
    const lookup = await service.getSyncedLyrics(track);
    assert.equal(lookup.status, "found");
    const files = await readdir(join(folder, "lyrics"));
    assert.equal(files.length, 1);
    assert.match(files[0], /^Tetsuya Kobayashi; Persona Music Live Band - Memories of You \[[a-f0-9]{8}\]\.lrc$/);
    assert.equal(await readFile(join(folder, "lyrics", files[0]), "utf8"), `${syncedLyrics}\n`);

    let fallbackRequests = 0;
    globalThis.fetch = async () => {
      fallbackRequests += 1;
      throw new TypeError("LRCLIB unavailable");
    };
    const restartedService = new LyricsService(folder, "test");
    const localLookup = await restartedService.getSyncedLyrics(track);
    assert.equal(localLookup.status, "found");
    assert.equal(fallbackRequests, 0, "the saved LRC should be used before the network");
  } finally {
    globalThis.fetch = originalFetch;
    await rm(folder, { recursive: true, force: true });
  }
});

test("local LRC persistence can be disabled without disabling the lyrics cache", async () => {
  const folder = await mkdtemp(join(tmpdir(), "flac-cast-lyrics-local-off-"));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({
    trackName: track.title,
    artistName: "Tetsuya Kobayashi",
    albumName: track.album,
    duration: 394,
    syncedLyrics: "[00:01.00]First line"
  });
  try {
    const service = new LyricsService(folder, "test");
    service.setSaveLyricsLocally(false);
    const lookup = await service.getSyncedLyrics(track);
    assert.equal(lookup.status, "found");
    assert.equal(await readdir(join(folder, "lyrics")).catch((error) => error.code), "ENOENT");
    const cache = JSON.parse(await readFile(join(folder, "lyrics-cache.json"), "utf8"));
    assert.equal(cache.entries[createTrackKey(track, 394)].status, "found");
  } finally {
    globalThis.fetch = originalFetch;
    await rm(folder, { recursive: true, force: true });
  }
});
