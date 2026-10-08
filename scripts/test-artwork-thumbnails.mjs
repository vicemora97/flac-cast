import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = process.env.FLAC_CAST_TEST_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "package.json"));
const { build } = require("esbuild");
const result = await build({
  entryPoints: [join(root, "src/main/library.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  packages: "external",
  write: false
});
const module = { exports: {} };
new Function("require", "module", "exports", result.outputFiles[0].text)(require, module, module.exports);
const { fitArtworkThumbnail } = module.exports;

test("large square artwork is bounded to the UI thumbnail edge", () => {
  assert.deepEqual(fitArtworkThumbnail(3000, 3000), { width: 512, height: 512 });
});

test("thumbnail dimensions preserve landscape and portrait aspect ratios", () => {
  assert.deepEqual(fitArtworkThumbnail(2400, 1200), { width: 512, height: 256 });
  assert.deepEqual(fitArtworkThumbnail(1200, 2400), { width: 256, height: 512 });
});

test("small and invalid artwork stays on its original representation", () => {
  assert.equal(fitArtworkThumbnail(500, 500), undefined);
  assert.equal(fitArtworkThumbnail(0, 500), undefined);
  assert.equal(fitArtworkThumbnail(Number.NaN, 500), undefined);
});
