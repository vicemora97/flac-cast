import type { Track } from "../shared/contracts.js";

export type CollectionSortDirection = "asc" | "desc";
export type CollectionViewMode = "grid" | "list";
export type CollectionGridSize = "large" | "medium" | "small";

export type CollectionSummary = {
  durationSeconds: number;
  artists: string[];
  formats: string[];
  bitsPerSample: number[];
  sampleRates: number[];
  discCount: number;
};

export function normalizeCollectionSortDirection(value: string | null): CollectionSortDirection {
  return value === "desc" ? "desc" : "asc";
}

export function normalizeCollectionViewMode(value: string | null): CollectionViewMode {
  return value === "list" ? "list" : "grid";
}

export function normalizeCollectionGridSize(value: string | null): CollectionGridSize {
  return value === "medium" || value === "small" ? value : "large";
}

export function sortCollectionItems<T>(
  items: readonly T[],
  getLabel: (item: T) => string,
  direction: CollectionSortDirection,
  locale?: string
): T[] {
  const collator = new Intl.Collator(locale, { sensitivity: "base", numeric: true });
  const factor = direction === "desc" ? -1 : 1;
  return [...items].sort((left, right) => factor * collator.compare(getLabel(left), getLabel(right)));
}

export function summarizeCollectionTracks(tracks: readonly Track[]): CollectionSummary {
  const artists = new Set<string>();
  const formats = new Set<string>();
  const bitsPerSample = new Set<number>();
  const sampleRates = new Set<number>();
  const discs = new Set<number>();
  let durationSeconds = 0;

  for (const track of tracks) {
    const artist = track.artist.trim();
    if (artist) artists.add(artist);
    const extension = track.fileExtension?.trim().replace(/^\./, "").toLocaleUpperCase();
    if (extension) formats.add(extension);
    if (track.bitsPerSample && track.bitsPerSample > 0) bitsPerSample.add(track.bitsPerSample);
    if (track.sampleRate && track.sampleRate > 0) sampleRates.add(track.sampleRate);
    if (track.discNumber && track.discNumber > 0) discs.add(track.discNumber);
    if (track.durationSeconds && track.durationSeconds > 0) durationSeconds += track.durationSeconds;
  }

  return {
    durationSeconds,
    artists: [...artists].sort((left, right) => left.localeCompare(right)),
    formats: [...formats].sort((left, right) => left.localeCompare(right)),
    bitsPerSample: [...bitsPerSample].sort((left, right) => left - right),
    sampleRates: [...sampleRates].sort((left, right) => left - right),
    discCount: discs.size
  };
}
