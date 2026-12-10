(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FlacCastStallRecovery = api;
})(typeof globalThis !== "undefined" ? globalThis : window, function () {
  "use strict";

  const DEFAULT_STALL_MS = 7000;
  const DEFAULT_TICK_MS = 1000;
  const PROGRESS_EPSILON_SECONDS = 0.05;
  const END_GUARD_SECONDS = 2;
  const RECOVERY_REWIND_SECONDS = 0.25;

  function installStallRecovery(playerManager, EventType, options) {
    options = options || {};
    const now = options.now || Date.now;
    const schedule = options.setInterval || setInterval;
    const cancel = options.clearInterval || clearInterval;
    const stallMs = options.stallMs || DEFAULT_STALL_MS;
    const tickMs = options.tickMs || DEFAULT_TICK_MS;
    const onRecovery = options.onRecovery || function () {};
    const onReset = options.onReset || function () {};

    let lastPosition = 0;
    let lastProgressAt = now();
    let hasAdvanced = false;
    let recoveryUsed = false;

    function readPosition() {
      const value = playerManager.getRawCurrentTimeSec();
      return Number.isFinite(value) ? value : 0;
    }

    function reset() {
      lastPosition = readPosition();
      lastProgressAt = now();
      hasAdvanced = false;
      recoveryUsed = false;
      onReset();
    }

    function observeProgress() {
      const position = readPosition();
      if (Math.abs(position - lastPosition) > PROGRESS_EPSILON_SECONDS) {
        lastPosition = position;
        lastProgressAt = now();
        hasAdvanced = true;
      }
    }

    playerManager.addEventListener(EventType.PLAYER_LOAD_COMPLETE, reset);
    playerManager.addEventListener(EventType.TIME_UPDATE, observeProgress);
    playerManager.addEventListener(EventType.PLAYING, function () {
      lastPosition = readPosition();
      lastProgressAt = now();
    });
    playerManager.addEventListener(EventType.PAUSE, function () {
      lastPosition = readPosition();
      lastProgressAt = now();
    });

    const timer = schedule(function () {
      const state = playerManager.getPlayerState();
      const position = readPosition();

      // Never turn a deliberate pause/stop into playback, and do not interfere
      // with a track that is still performing its initial load.
      if (state !== "PLAYING" && state !== "BUFFERING") {
        lastPosition = position;
        lastProgressAt = now();
        return;
      }
      if (!hasAdvanced || recoveryUsed) return;

      if (Math.abs(position - lastPosition) > PROGRESS_EPSILON_SECONDS) {
        lastPosition = position;
        lastProgressAt = now();
        return;
      }

      const duration = playerManager.getDurationSec();
      if (Number.isFinite(duration) && duration - position <= END_GUARD_SECONDS) return;
      if (now() - lastProgressAt < stallMs) return;
      if (!playerManager.getMediaInformation()) return;

      recoveryUsed = true;
      lastProgressAt = now();
      const recoveryPosition = Math.max(0, position - RECOVERY_REWIND_SECONDS);
      onRecovery({ position, recoveryPosition, timestamp: now() });

      // Seeking the current item preserves the native queue and play intent.
      // Do not call play(): a PAUSE arriving during recovery must always win.
      playerManager.seek(recoveryPosition);
    }, tickMs);

    return {
      reset,
      dispose: function () { cancel(timer); }
    };
  }

  return { installStallRecovery };
});
