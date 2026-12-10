const repository = "vicemora97/flac-cast";
export const releasesPage = `https://github.com/${repository}/releases`;
export const latestReleaseEndpoint = `https://api.github.com/repos/${repository}/releases/latest`;

type ReleaseResult = { kind: "current" } | { kind: "available"; version: string; page: string; windowsFeed?: string };

function stableVersion(value: unknown): number[] | undefined {
  if (typeof value !== "string" || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) return undefined;
  const parts = value.split(".").map(Number);
  return parts.every(Number.isSafeInteger) ? parts : undefined;
}

// Only published, stable versions from the official release endpoint. Build
// URLs from a validated tag, never from links supplied in the response.
export async function checkLatestRelease(currentVersion: string, request = fetch): Promise<ReleaseResult> {
  const current = stableVersion(currentVersion);
  if (!current) throw new Error("Unrecognized installed version");
  const response = await request(latestReleaseEndpoint, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "Flac-Cast" },
    redirect: "error",
    signal: AbortSignal.timeout(10_000)
  });
  if (response.status === 404) return { kind: "current" };
  if (!response.ok) throw new Error(`GitHub Releases HTTP ${response.status}`);
  const release = await response.json() as {
    tag_name?: string; draft?: boolean; prerelease?: boolean;
    assets?: Array<{ state?: string; name?: string }>;
  };
  const tag = release.tag_name;
  const version = tag?.startsWith("v") ? tag.slice(1) : undefined;
  const latest = stableVersion(version);
  if (!latest || !version || release.draft !== false || release.prerelease !== false) {
    throw new Error("Unexpected GitHub release metadata");
  }
  const firstDifference = latest.findIndex((part, index) => part !== current[index]);
  if (firstDifference < 0 || latest[firstDifference]! < current[firstDifference]!) return { kind: "current" };

  const assets = new Set(release.assets?.filter((asset) => asset.state === "uploaded").map((asset) => asset.name));
  return {
    kind: "available",
    version,
    page: `${releasesPage}/tag/v${version}`,
    windowsFeed: assets.has("RELEASES") && assets.has(`FlacCast-${version}-full.nupkg`)
      ? `${releasesPage}/download/v${version}` : undefined
  };
}
