import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["src/main/release-updater.ts"], bundle: true, format: "esm", platform: "node", write: false
});
const { checkLatestRelease, latestReleaseEndpoint } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`
);
const release = (tag_name, assets = []) => ({
  tag_name, draft: false, prerelease: false,
  html_url: "https://example.invalid/",
  assets: assets.map((name) => ({ name, state: "uploaded", browser_download_url: "https://example.invalid/" }))
});

test("finds only newer versions and uses a pinned Windows feed with both assets", async () => {
  const latest = release("v1.10.0", ["RELEASES", "FlacCast-1.10.0-full.nupkg"]);
  const request = async (url) => {
    assert.equal(url, latestReleaseEndpoint);
    return Response.json(latest);
  };
  assert.deepEqual(await checkLatestRelease("1.9.9", request), {
    kind: "available", version: "1.10.0",
    page: "https://github.com/vicemora97/flac-cast/releases/tag/v1.10.0",
    windowsFeed: "https://github.com/vicemora97/flac-cast/releases/download/v1.10.0"
  });
  for (const installed of ["1.10.0", "2.0.0"]) {
    assert.deepEqual(await checkLatestRelease(installed, request), { kind: "current" });
  }
});

test("offers manual download when the full package or RELEASES manifest is missing", async () => {
  for (const assets of [["RELEASES"], ["FlacCast-1.2.0-full.nupkg"], ["RELEASES", "FlacCast-1.2.1-full.nupkg"]]) {
    const result = await checkLatestRelease("1.1.1", async () => Response.json(release("v1.2.0", assets)));
    assert.equal(result.kind, "available");
    assert.equal(result.windowsFeed, undefined);
  }
});

test("rejects draft, prerelease and malformed version metadata", async () => {
  for (const data of [
    { ...release("v1.2.0"), draft: true },
    { ...release("v1.2.0"), prerelease: true },
    release("v1.2.0-beta.1"), release("v1.2.0/../other"), release("v1.02.0")
  ]) {
    await assert.rejects(checkLatestRelease("1.1.1", async () => Response.json(data)), /Unexpected GitHub release/);
  }
});

test("HTTP discovery handles GitHub failures without following redirects or sending credentials", async (t) => {
  const server = createServer((req, res) => {
    const status = Number(new URL(req.url, "http://localhost").searchParams.get("status"));
    if (req.url.split("?")[0] !== "/repos/vicemora97/flac-cast/releases/latest"
      || req.headers.accept !== "application/vnd.github+json" || req.headers.authorization) {
      res.writeHead(400).end();
      return;
    }
    if (status === 302) res.setHeader("Location", "/must-not-follow");
    res.writeHead(status).end(status === 200 ? JSON.stringify(release("v1.2.0")) : "");
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const atStatus = (status) => (url, options) => {
    assert.ok(options.signal instanceof AbortSignal);
    return fetch(`http://127.0.0.1:${server.address().port}${new URL(url).pathname}?status=${status}`, options);
  };
  assert.equal((await checkLatestRelease("1.1.1", atStatus(200))).kind, "available");
  assert.deepEqual(await checkLatestRelease("1.1.1", atStatus(404)), { kind: "current" });
  for (const status of [403, 429, 503]) {
    await assert.rejects(checkLatestRelease("1.1.1", atStatus(status)), new RegExp(`HTTP ${status}`));
  }
  await assert.rejects(checkLatestRelease("1.1.1", atStatus(302)), /fetch failed/);
});
