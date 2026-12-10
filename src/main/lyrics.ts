import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { LyricsLine, LyricsLookupResult, LyricsTrack, SyncedLyrics } from "../shared/contracts.js";

const FOUND_TTL = 180 * 24 * 60 * 60 * 1000;
const MISSING_TTL = 24 * 60 * 60 * 1000;
const INSTRUMENTAL_TTL = 30 * 24 * 60 * 60 * 1000;
const REQUEST_SPACING = 350;
const REQUEST_TIMEOUT = 12_000;
const MAXIMUM_REQUEST_ATTEMPTS = 4;
const MAXIMUM_RETRY_DELAY = 8_000;
const TRANSIENT_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
const MINIMUM_CANDIDATE_SCORE = 140;

type FoundEntry = { status: "found"; fetchedAt: number; lyrics: SyncedLyrics; lrc?: string };
type MissingEntry = { status: "missing"; fetchedAt: number };
type InstrumentalEntry = { status: "instrumental"; fetchedAt: number };
type CacheEntry = FoundEntry | MissingEntry | InstrumentalEntry;
type LyricsCache = { version: 5; entries: Record<string, CacheEntry> };
type LrclibResponse = {
  trackName?: unknown;
  artistName?: unknown;
  albumName?: unknown;
  duration?: unknown;
  instrumental?: unknown;
  plainLyrics?: unknown;
  syncedLyrics?: unknown;
};

export class LyricsService {
  private readonly cachePath: string;
  private readonly temporaryCachePath: string;
  private readonly lyricsFolder: string;
  private readonly userAgent: string;
  private cache?: LyricsCache;
  private requestQueue: Promise<void> = Promise.resolve();
  private writeQueue: Promise<void> = Promise.resolve();
  private lyricsWriteQueue: Promise<void> = Promise.resolve();
  private lastRequestAt = 0;
  private blockedUntil = 0;
  private saveLyricsLocally = true;

  constructor(userDataFolder: string, appVersion: string) {
    this.cachePath = join(userDataFolder, "lyrics-cache.json");
    this.temporaryCachePath = join(userDataFolder, "lyrics-cache.tmp.json");
    this.lyricsFolder = join(userDataFolder, "lyrics");
    this.userAgent = `Flac Cast/${appVersion} (https://github.com/vicemora97/flac-cast)`;
  }

  setSaveLyricsLocally(enabled: boolean): void {
    this.saveLyricsLocally = enabled;
  }

  async ensureLyricsFolder(): Promise<string> {
    await mkdir(this.lyricsFolder, { recursive: true });
    return this.lyricsFolder;
  }

  async getSyncedLyrics(track: LyricsTrack): Promise<LyricsLookupResult> {
    const duration = Math.round(track.durationSeconds ?? 0);
    if (!track.title.trim() || !track.artist.trim()) return { status: "missing" };
    const key = createTrackKey(track, duration);
    const local = await this.getLocalLyrics(key, track);
    if (local) return { status: "found", lyrics: local };
    const cached = await this.getCached(key, track);
    if (cached !== "expired") return cached;

    let result: LyricsLookupResult = { status: "missing" };
    const operation = this.requestQueue.catch(() => undefined).then(async () => {
      const secondLook = await this.getCached(key, track);
      if (secondLook !== "expired") {
        result = secondLook;
        return;
      }
      result = await this.fetchLyrics(track, duration, key);
    });
    this.requestQueue = operation.then(() => undefined, () => undefined);
    await operation;
    return result;
  }

  private async fetchLyrics(track: LyricsTrack, duration: number, key: string): Promise<LyricsLookupResult> {
    let exact: LrclibResponse | undefined;
    if (track.album.trim() && duration > 0) {
      const url = new URL("https://lrclib.net/api/get");
      url.searchParams.set("track_name", track.title);
      url.searchParams.set("artist_name", track.artist);
      url.searchParams.set("album_name", track.album);
      url.searchParams.set("duration", String(duration));
      const exactResponse = await this.request(url);
      if (exactResponse.status !== 404 && !exactResponse.ok) throw new Error(`LRCLIB respondió HTTP ${exactResponse.status}`);
      exact = exactResponse.ok ? await exactResponse.json() as LrclibResponse : undefined;
    }
    const exactLines = parseResponseLines(exact);
    if (exact && exactLines.length > 0) {
      const result = await this.rememberFound(key, track, exact, exactLines);
      return result;
    }

    const candidates: LrclibResponse[] = [];
    const artistTerms = artistSearchTerms(track.artist);
    let synchronized: ReturnType<typeof selectBestSynchronizedCandidate> = undefined;
    for (const artistName of artistTerms.slice(0, 2)) {
      const searchUrl = new URL("https://lrclib.net/api/search");
      searchUrl.searchParams.set("track_name", track.title);
      searchUrl.searchParams.set("artist_name", artistName);
      const searchResponse = await this.request(searchUrl);
      if (!searchResponse.ok) throw new Error(`LRCLIB respondió HTTP ${searchResponse.status}`);
      const rawCandidates = await searchResponse.json() as unknown;
      if (Array.isArray(rawCandidates)) candidates.push(...rawCandidates as LrclibResponse[]);
      synchronized = selectBestSynchronizedCandidate(candidates, track, duration);
      if (synchronized) break;
    }
    if (!synchronized) {
      const broadSearchUrl = new URL("https://lrclib.net/api/search");
      broadSearchUrl.searchParams.set("q", `${track.title} ${artistTerms[0] ?? track.artist}`);
      const broadSearchResponse = await this.request(broadSearchUrl);
      if (!broadSearchResponse.ok) throw new Error(`LRCLIB respondió HTTP ${broadSearchResponse.status}`);
      const rawBroadCandidates = await broadSearchResponse.json() as unknown;
      if (Array.isArray(rawBroadCandidates)) candidates.push(...rawBroadCandidates as LrclibResponse[]);
      synchronized = selectBestSynchronizedCandidate(candidates, track, duration);
    }
    if (synchronized) {
      const result = await this.rememberFound(key, track, synchronized.payload, synchronized.lines);
      return result;
    }

    const vocalEvidence = candidates.some((candidate) =>
      isStrongCandidate(candidate, track, duration)
      && candidate.instrumental !== true
      && hasLyricsText(candidate)
    );
    const instrumentalEvidence = exact?.instrumental === true
      || candidates.some((candidate) => isStrongCandidate(candidate, track, duration) && candidate.instrumental === true);
    if (instrumentalEvidence && !vocalEvidence) {
      await this.remember(key, { status: "instrumental", fetchedAt: Date.now() });
      return { status: "instrumental" };
    }

    await this.remember(key, { status: "missing", fetchedAt: Date.now() });
    return { status: "missing" };
  }

  private async rememberFound(key: string, track: LyricsTrack, payload: LrclibResponse, lines: LyricsLine[]): Promise<LyricsLookupResult> {
    const lyrics: SyncedLyrics = {
      source: "LRCLIB",
      trackName: typeof payload.trackName === "string" ? payload.trackName : track.title,
      artistName: typeof payload.artistName === "string" ? payload.artistName : track.artist,
      lines
    };
    const lrc = typeof payload.syncedLyrics === "string" ? normalizeLyricsFile(payload.syncedLyrics) : undefined;
    await this.remember(key, { status: "found", fetchedAt: Date.now(), lyrics, lrc });
    await this.persistLyricsFile(key, track, lyrics, lrc);
    return { status: "found", lyrics };
  }

  private async request(url: URL): Promise<Response> {
    let lastError: unknown;
    for (let attempt = 0; attempt < MAXIMUM_REQUEST_ATTEMPTS; attempt += 1) {
      const waitUntil = Math.max(this.blockedUntil, this.lastRequestAt + REQUEST_SPACING);
      if (waitUntil > Date.now()) await wait(waitUntil - Date.now());
      this.lastRequestAt = Date.now();

      try {
        const response = await fetch(url, {
          headers: { "User-Agent": this.userAgent, Accept: "application/json" },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT)
        });
        if (!TRANSIENT_HTTP_STATUSES.has(response.status)) return response;

        const retryDelay = retryDelayMilliseconds(response.headers.get("retry-after"), attempt);
        this.blockedUntil = Math.max(this.blockedUntil, Date.now() + retryDelay);
        await response.body?.cancel();
        if (attempt === MAXIMUM_REQUEST_ATTEMPTS - 1) {
          if (response.status === 429) {
            throw new Error("LRCLIB limitó temporalmente las consultas. Reintenta en unos segundos.");
          }
          throw new Error(`LRCLIB no estuvo disponible después de ${MAXIMUM_REQUEST_ATTEMPTS} intentos (HTTP ${response.status}).`);
        }
      } catch (error) {
        lastError = error;
        if (!isRetryableRequestError(error) || attempt === MAXIMUM_REQUEST_ATTEMPTS - 1) throw error;
        const retryDelay = retryDelayMilliseconds(undefined, attempt);
        this.blockedUntil = Math.max(this.blockedUntil, Date.now() + retryDelay);
      }
    }
    throw lastError instanceof Error ? lastError : new Error("No se pudo consultar LRCLIB.");
  }

  private async getCached(key: string, track: LyricsTrack): Promise<LyricsLookupResult | "expired"> {
    const cache = await this.readCache();
    const entry = cache.entries[key];
    if (!entry) return "expired";
    const ttl = entry.status === "found"
      ? FOUND_TTL
      : entry.status === "instrumental"
        ? INSTRUMENTAL_TTL
        : MISSING_TTL;
    if (Date.now() - entry.fetchedAt > ttl) return "expired";
    if (entry.status === "found") {
      await this.persistLyricsFile(key, track, {
        ...entry.lyrics,
        trackName: entry.lyrics.trackName || track.title,
        artistName: entry.lyrics.artistName || track.artist
      }, entry.lrc);
      return { status: "found", lyrics: entry.lyrics };
    }
    return { status: entry.status };
  }

  private async getLocalLyrics(key: string, track: LyricsTrack): Promise<SyncedLyrics | undefined> {
    const filePath = join(this.lyricsFolder, createLyricsFileName(key, track.artist, track.title));
    try {
      const lines = parseLrc(await readFile(filePath, "utf8"));
      if (lines.length === 0) return undefined;
      return { source: "LRCLIB", trackName: track.title, artistName: track.artist, lines };
    } catch {
      return undefined;
    }
  }

  private async persistLyricsFile(key: string, track: LyricsTrack, lyrics: SyncedLyrics, originalLrc?: string): Promise<void> {
    if (!this.saveLyricsLocally) return;
    const contents = normalizeLyricsFile(originalLrc ?? formatLyricsFile(lyrics));
    const fileName = createLyricsFileName(key, track.artist, track.title);
    this.lyricsWriteQueue = this.lyricsWriteQueue.catch(() => undefined).then(async () => {
      if (!this.saveLyricsLocally) return;
      await mkdir(this.lyricsFolder, { recursive: true });
      const filePath = join(this.lyricsFolder, fileName);
      const current = await readFile(filePath, "utf8").catch(() => undefined);
      if (current === contents) return;
      const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
      await writeFile(temporaryPath, contents, "utf8");
      await rename(temporaryPath, filePath);
    });
    try {
      await this.lyricsWriteQueue;
    } catch (error) {
      console.warn("No se pudo guardar la letra sincronizada localmente", error);
    }
  }

  private async remember(key: string, entry: CacheEntry): Promise<void> {
    const cache = await this.readCache();
    cache.entries[key] = entry;
    const snapshot = `${JSON.stringify(cache)}\n`;
    this.writeQueue = this.writeQueue.catch(() => undefined).then(async () => {
      await mkdir(dirname(this.cachePath), { recursive: true });
      const temporaryPath = `${this.temporaryCachePath}.${randomUUID()}`;
      await writeFile(temporaryPath, snapshot, "utf8");
      await rename(temporaryPath, this.cachePath);
    });
    await this.writeQueue;
  }

  private async readCache(): Promise<LyricsCache> {
    if (this.cache) return this.cache;
    try {
      const parsed = JSON.parse(await readFile(this.cachePath, "utf8")) as {
        version?: unknown;
        entries?: Record<string, CacheEntry>;
      };
      if (parsed.version === 5 && parsed.entries && typeof parsed.entries === "object") {
        this.cache = { version: 5, entries: parsed.entries as Record<string, CacheEntry> };
        return this.cache;
      }
      if ((parsed.version === 1 || parsed.version === 2 || parsed.version === 3 || parsed.version === 4)
        && parsed.entries && typeof parsed.entries === "object") {
        const entries = Object.fromEntries(
          Object.entries(parsed.entries).filter(([, entry]) => entry.status === "found" || entry.status === "instrumental")
        ) as Record<string, CacheEntry>;
        this.cache = { version: 5, entries };
        return this.cache;
      }
    } catch { /* La primera consulta comienza con un caché vacío. */ }
    this.cache = { version: 5, entries: {} };
    return this.cache;
  }
}

function createLyricsFileName(key: string, artist: string, title: string): string {
  const readable = `${artist} - ${title}`
    .normalize("NFKC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .trim()
    .slice(0, 140) || "Lyrics";
  return `${readable} [${key.slice(0, 8)}].lrc`;
}

function formatLyricsFile(lyrics: SyncedLyrics): string {
  const header = [`[ar:${lyrics.artistName}]`, `[ti:${lyrics.trackName}]`, "[re:Flac Cast / LRCLIB]", ""];
  const lines = lyrics.lines.map((line) => {
    const totalCentiseconds = Math.max(0, Math.round(line.startTime * 100));
    const minutes = Math.floor(totalCentiseconds / 6000);
    const seconds = Math.floor((totalCentiseconds % 6000) / 100);
    const centiseconds = totalCentiseconds % 100;
    return `[${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(centiseconds).padStart(2, "0")}]${line.text}`;
  });
  return [...header, ...lines].join("\n");
}

function normalizeLyricsFile(value: string): string {
  return `${value.replace(/\r\n?/g, "\n").trimEnd()}\n`;
}

function parseResponseLines(payload: LrclibResponse | undefined): LyricsLine[] {
  return typeof payload?.syncedLyrics === "string" ? parseLrc(payload.syncedLyrics) : [];
}

function hasLyricsText(payload: LrclibResponse): boolean {
  return (typeof payload.plainLyrics === "string" && payload.plainLyrics.trim().length > 0)
    || (typeof payload.syncedLyrics === "string" && payload.syncedLyrics.trim().length > 0);
}

function selectBestSynchronizedCandidate(
  candidates: LrclibResponse[],
  track: LyricsTrack,
  duration: number
): { payload: LrclibResponse; lines: LyricsLine[] } | undefined {
  return candidates
    .map((payload) => ({ payload, lines: parseResponseLines(payload), score: scoreCandidate(payload, track, duration) }))
    .filter((candidate) => candidate.lines.length > 0 && candidate.score >= MINIMUM_CANDIDATE_SCORE)
    .sort((a, b) => b.score - a.score)[0];
}

function isStrongCandidate(candidate: LrclibResponse, track: LyricsTrack, duration: number): boolean {
  return scoreCandidate(candidate, track, duration) >= MINIMUM_CANDIDATE_SCORE;
}

export function scoreCandidate(candidate: LrclibResponse, track: LyricsTrack, duration: number): number {
  const candidateTitle = normalizeLookupText(candidate.trackName);
  const candidateArtist = normalizeLookupText(candidate.artistName);
  const title = normalizeLookupText(track.title);
  const artist = normalizeLookupText(track.artist);
  if (!candidateTitle || !candidateArtist || !artist) return 0;
  const titleScore = candidateTitle === title
    ? 100
    : candidateTitle.includes(title) || title.includes(candidateTitle)
      ? 72
      : 0;
  if (titleScore === 0) return 0;

  const candidateArtists = artistSearchTerms(String(candidate.artistName ?? ""));
  const requestedArtists = artistSearchTerms(track.artist);
  const artistScore = candidateArtist === artist
    ? 55
    : requestedArtists.some((value) => candidateArtists.includes(value))
      ? 45
      : candidateArtist.length >= 4 && artist.length >= 4
        && (candidateArtist.includes(artist) || artist.includes(candidateArtist))
        ? 38
        : 0;
  if (artistScore === 0) return 0;

  const candidateDuration = typeof candidate.duration === "number" ? candidate.duration : Number(candidate.duration);
  const durationDifference = duration > 0 && Number.isFinite(candidateDuration)
    ? Math.abs(candidateDuration - duration)
    : Number.POSITIVE_INFINITY;
  const albumMatches = normalizeLookupText(candidate.albumName) === normalizeLookupText(track.album);
  if (durationDifference > 25 && !albumMatches && duration > 0) return 0;
  const durationScore = Number.isFinite(durationDifference) ? Math.max(0, 40 - durationDifference * 2) : 0;
  return titleScore + artistScore + (albumMatches ? 20 : 0) + durationScore;
}

export function artistSearchTerms(value: string): string[] {
  const terms = [value, ...value.split(/\b(?:feat(?:uring)?|ft)\.?\b|[;&,/]|\s+x\s+/iu)]
    .map(normalizeLookupText)
    .filter((term) => term.length >= 2);
  return [...new Set(terms)];
}

function normalizeLookupText(value: unknown): string {
  return typeof value === "string"
    ? value.normalize("NFKD").replace(/\p{M}+/gu, "").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()
    : "";
}

export function createTrackKey(track: LyricsTrack, duration: number): string {
  const signature = [track.title, track.artist, track.album]
    .map((value) => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase())
    .concat(String(duration))
    .join("\0");
  return createHash("sha256").update(signature).digest("hex");
}

function parseLrc(source: string): LyricsLine[] {
  const offsetMatch = /^\[offset:([+-]?\d+)\]$/im.exec(source);
  const offsetSeconds = offsetMatch ? Number(offsetMatch[1]) / 1000 : 0;
  const lines: LyricsLine[] = [];
  for (const rawLine of source.split(/\r?\n/)) {
    const timestamps = [...rawLine.matchAll(/\[(\d{1,3}):(\d{2}(?:\.\d{1,3})?)\]/g)];
    if (timestamps.length === 0) continue;
    const text = rawLine.replace(/\[(\d{1,3}):(\d{2}(?:\.\d{1,3})?)\]/g, "").trim();
    if (!text) continue;
    for (const timestamp of timestamps) {
      const startTime = Math.max(0, Number(timestamp[1]) * 60 + Number(timestamp[2]) + offsetSeconds);
      if (Number.isFinite(startTime)) lines.push({ startTime, text });
    }
  }
  return lines.sort((a, b) => a.startTime - b.startTime);
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function retryDelayMilliseconds(retryAfter: string | null | undefined, attempt: number): number {
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(MAXIMUM_RETRY_DELAY, seconds * 1000);
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) return Math.min(MAXIMUM_RETRY_DELAY, Math.max(0, date - Date.now()));
  }
  return Math.min(MAXIMUM_RETRY_DELAY, 750 * (2 ** attempt));
}

function isRetryableRequestError(error: unknown): boolean {
  return error instanceof TypeError
    || (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError"));
}
