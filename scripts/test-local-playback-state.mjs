import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = process.env.FLAC_CAST_TEST_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "package.json"));
const { build } = require("esbuild");
const result = await build({
  entryPoints: [join(root, "src/renderer/local-playback-state.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  packages: "external",
  write: false
});
const module = { exports: {} };
new Function("require", "module", "exports", result.outputFiles[0].text)(require, module, module.exports);
const { localMediaErrorReachedEffectiveEnd } = module.exports;

test("a decode error at the observed end of The King of Wishful Thinking is terminal", () => {
  assert.equal(localMediaErrorReachedEffectiveEnd(235.82, 241.76), true);
});

test("a decode error in the middle of a track is not hidden as a normal ending", () => {
  assert.equal(localMediaErrorReachedEffectiveEnd(120, 241.76), false);
});

test("the near-end window stays narrow for short and long tracks", () => {
  assert.equal(localMediaErrorReachedEffectiveEnd(27.9, 30), false);
  assert.equal(localMediaErrorReachedEffectiveEnd(28.1, 30), true);
  assert.equal(localMediaErrorReachedEffectiveEnd(987.9, 1_000), false);
  assert.equal(localMediaErrorReachedEffectiveEnd(988, 1_000), true);
});

test("invalid timing data is never considered terminal", () => {
  assert.equal(localMediaErrorReachedEffectiveEnd(Number.NaN, 241.76), false);
  assert.equal(localMediaErrorReachedEffectiveEnd(235.82, Number.POSITIVE_INFINITY), false);
  assert.equal(localMediaErrorReachedEffectiveEnd(0, 241.76), false);
});
