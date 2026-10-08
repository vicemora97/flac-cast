const MAX_NEAR_END_ERROR_SECONDS = 12;
const MIN_NEAR_END_ERROR_SECONDS = 2;
const NEAR_END_ERROR_RATIO = 0.05;

/**
 * Chromium can pause without emitting `ended` when a damaged audio frame is
 * encountered near EOF. Treat only a genuine decode error in the final,
 * tightly bounded portion of a track as its effective end.
 */
export function localMediaErrorReachedEffectiveEnd(currentTime: number, duration: number): boolean {
  if (!Number.isFinite(currentTime) || currentTime <= 0) return false;
  if (!Number.isFinite(duration) || duration <= 0) return false;
  const tolerance = Math.min(
    MAX_NEAR_END_ERROR_SECONDS,
    Math.max(MIN_NEAR_END_ERROR_SECONDS, duration * NEAR_END_ERROR_RATIO)
  );
  return currentTime >= duration - tolerance;
}
