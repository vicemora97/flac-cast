import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";

const root = process.env.FLAC_CAST_TEST_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "package.json"));
const { build } = require("esbuild");

async function load(relativePath) {
  const result = await build({ entryPoints: [join(root, relativePath)], bundle: true,
    platform: "node", format: "cjs", packages: "external", write: false });
  const module = { exports: {} };
  new Function("require", "module", "exports", result.outputFiles[0].text)(require, module, module.exports);
  return module.exports;
}

const { createConcurrencyLimiter, mapWithConcurrency } = await load("src/main/async-pool.ts");
const { findAudioFiles } = await load("src/main/audio-file-scanner.ts");

test("bounded mapping preserves order and never exceeds its concurrency", async () => {
  const input = Array.from({ length: 20 }, (_, index) => index);
  let active = 0;
  let maximumActive = 0;
  const output = await mapWithConcurrency(input, 4, async (value) => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return value * 2;
  });
  assert.deepEqual(output, input.map((value) => value * 2));
  assert.equal(maximumActive, 4);
});

test("shared IO limiter transfers permits without exceeding its cap", async () => {
  const runLimited = createConcurrencyLimiter(3);
  let active = 0;
  let maximumActive = 0;
  await Promise.all(Array.from({ length: 30 }, () => runLimited(async () => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise((resolve) => setTimeout(resolve, 3));
    active -= 1;
  })));
  assert.equal(maximumActive, 3);
});

test("audio scan traverses nested folders and ignores unsupported files", async () => {
  const folder = await mkdtemp(join(tmpdir(), "flac-cast-library-scan-"));
  try {
    const albumA = join(folder, "A");
    const albumB = join(folder, "B", "Disc 2");
    await mkdir(albumA, { recursive: true });
    await mkdir(albumB, { recursive: true });
    await Promise.all([
      writeFile(join(albumA, "one.flac"), Buffer.from("one")),
      writeFile(join(albumA, "notes.txt"), Buffer.from("ignore")),
      writeFile(join(albumB, "two.MP3"), Buffer.from("two")),
      writeFile(join(albumB, "three.opus"), Buffer.from("three"))
    ]);
    const files = await findAudioFiles(folder, 2);
    assert.deepEqual(files.map((file) => file.filePath).sort(), [
      join(albumA, "one.flac"),
      join(albumB, "three.opus"),
      join(albumB, "two.MP3")
    ].sort());
    assert.ok(files.every((file) => file.fileSize > 0 && file.modifiedMs > 0 && file.filesystemCreatedMs > 0));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
