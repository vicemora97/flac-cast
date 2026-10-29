import type { Track } from "../shared/contracts.js";

export type TrackIndexSort = "artist" | "title" | "album" | "quality" | "added";
export type TrackIndexDirection = "asc" | "desc";

export type TrackIndexEntry = {
  key: string;
  label: string;
  trackId?: string;
  children?: TrackIndexEntry[];
};

const ALPHABET = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];

export function buildTrackIndex(
  tracks: Track[],
  sort: TrackIndexSort,
  direction: TrackIndexDirection,
  _language: string
): TrackIndexEntry[] {
  if (sort === "quality") return distinctEntries(tracks, qualityKey, qualityLabel);
  if (sort === "added") return buildAddedIndex(tracks);

  const firstByLetter = new Map<string, string>();
  for (const track of tracks) {
    const letter = initialLetter(sortValue(track, sort));
    if (!firstByLetter.has(letter)) firstByLetter.set(letter, track.id);
  }
  const letters = direction === "desc" ? [...ALPHABET].reverse() : ALPHABET;
  const entries = letters.map((letter) => ({ key: letter, label: letter, trackId: firstByLetter.get(letter) }));
  if (firstByLetter.has("#")) entries.push({ key: "#", label: "#", trackId: firstByLetter.get("#") });
  return entries;
}

function distinctEntries(
  tracks: Track[],
  keyFor: (track: Track) => string,
  labelFor: (track: Track) => string
): TrackIndexEntry[] {
  const seen = new Set<string>();
  const entries: TrackIndexEntry[] = [];
  for (const track of tracks) {
    const key = keyFor(track);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ key, label: labelFor(track), trackId: track.id });
  }
  return entries;
}

function sortValue(track: Track, sort: Exclude<TrackIndexSort, "quality" | "added">): string {
  if (sort === "title") return track.title;
  if (sort === "album") return track.album;
  return track.artist;
}

function initialLetter(value: string): string {
  const normalized = value.normalize("NFKD").replace(/\p{M}+/gu, "").trim().toLocaleUpperCase();
  const first = normalized[0];
  return first && /[A-Z]/u.test(first) ? first : "#";
}

function qualityKey(track: Track): string {
  if (track.bitsPerSample || track.sampleRate) return `${track.bitsPerSample ?? 0}:${track.sampleRate ?? 0}`;
  if (track.bitrate) return `bitrate:${Math.round(track.bitrate / 1000)}`;
  return "unknown";
}

function qualityLabel(track: Track): string {
  if (track.bitsPerSample || track.sampleRate) {
    const bits = track.bitsPerSample ?? "—";
    const sampleRate = track.sampleRate ? Number((track.sampleRate / 1000).toFixed(1)) : "—";
    return `${bits}/${sampleRate}`;
  }
  if (track.bitrate) return `${Math.round(track.bitrate / 1000)}k`;
  return "—";
}

function addedLabel(track: Track): string {
  if (!track.addedAtMs) return "—";
  const date = new Date(track.addedAtMs);
  if (Number.isNaN(date.getTime())) return "—";
  return `${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getFullYear()).slice(-2)}`;
}

function buildAddedIndex(tracks: Track[]): TrackIndexEntry[] {
  const entries: TrackIndexEntry[] = [];
  const years = new Map<string, TrackIndexEntry>();
  const months = new Map<string, Set<string>>();
  let unknownAdded = false;

  for (const track of tracks) {
    const date = track.addedAtMs ? new Date(track.addedAtMs) : undefined;
    if (!date || Number.isNaN(date.getTime())) {
      if (!unknownAdded) {
        entries.push({ key: "unknown", label: "—", trackId: track.id });
        unknownAdded = true;
      }
      continue;
    }

    const yearKey = String(date.getFullYear());
    let year = years.get(yearKey);
    if (!year) {
      year = { key: yearKey, label: yearKey, children: [] };
      years.set(yearKey, year);
      months.set(yearKey, new Set());
      entries.push(year);
    }

    const monthKey = `${yearKey}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    const yearMonths = months.get(yearKey)!;
    if (yearMonths.has(monthKey)) continue;
    yearMonths.add(monthKey);
    year.children!.push({ key: monthKey, label: addedLabel(track), trackId: track.id });
  }

  return entries;
}
