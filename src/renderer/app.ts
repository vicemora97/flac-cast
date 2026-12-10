import type { ApplicationMenuCommand, CastDevice, CastState, CastTrack, LibraryResult, Playlist, SyncedLyrics, Track } from "../shared/contracts.js";
import { buildAlbumGroups, type Album } from "./album-grouping.js";
import { castPlaybackReachedEnd, castQueueCurrentIndex, distinctCastHistory, reconcileCastScheduledFuture, remoteTrackIdForAdoption } from "./cast-playback-state.js";
import { normalizeCollectionGridSize, normalizeCollectionSortDirection, normalizeCollectionViewMode, sortCollectionItems, summarizeCollectionTracks, type CollectionGridSize, type CollectionSortDirection, type CollectionViewMode } from "./collection-view.js";
import { getLanguage, normalizeLanguage, setLanguage, t, type AppLanguage } from "./i18n.js";
import { localMediaErrorReachedEffectiveEnd } from "./local-playback-state.js";
import type { SearchTrackRecord, SearchWorkerRequest, SearchWorkerResponse } from "./search-types.js";
import { PlayerColors } from "./player-colors.js";
import { buildTrackIndex, type TrackIndexEntry } from "./track-index.js";

type Artist = {
  name: string;
  artworkUrl?: string;
  tracks: Track[];
  albums: Album[];
};

type IconName = "play" | "pause" | "cast" | "music" | "folder" | "trash" | "playlist" | "plus" | "queue" | "more" | "edit" | "x" | "back" | "forward" | "album" | "artist" | "info" | "search";
type RepeatMode = "off" | "context" | "track";
type LibraryView = "tracks" | "albums" | "artists" | "playlists" | "about";
type TrackSort = "artist" | "title" | "album" | "quality" | "added";
type SortDirection = "asc" | "desc";
type DisplayMode = "auto" | "sdr" | "hdr";
type PlaybackSource = "scheduled" | "manual";
type PlaybackHistoryEntry = { track: Track; source: PlaybackSource; scheduledIndex: number };
type LibraryLocation =
  | { kind: "view"; view: LibraryView }
  | { kind: "search"; view: LibraryView; query: string }
  | { kind: "album"; key: string }
  | { kind: "artist"; name: string }
  | { kind: "playlist"; id: string };
type LibraryHistoryEntry = { location: LibraryLocation; scrollY: number };

const SEARCH_DEBOUNCE_MS = 90;
const SEARCH_RENDER_LIMIT = 200;
const hdrDynamicRangeQuery = window.matchMedia("(dynamic-range: high)");

const languageSelect = document.querySelector<HTMLSelectElement>("#language")!;
const displayModeSelect = document.querySelector<HTMLSelectElement>("#display-mode")!;
const chooseButton = document.querySelector<HTMLButtonElement>("#choose-folder")!;
const libraryPanel = document.querySelector<HTMLElement>("#library-panel")!;
const libraryClose = document.querySelector<HTMLButtonElement>("#library-close")!;
const libraryFoldersElement = document.querySelector<HTMLElement>("#library-folders")!;
const addLibraryButton = document.querySelector<HTMLButtonElement>("#add-library")!;
const tracksTab = document.querySelector<HTMLButtonElement>("#tracks-tab")!;
const albumsTab = document.querySelector<HTMLButtonElement>("#albums-tab")!;
const artistsTab = document.querySelector<HTMLButtonElement>("#artists-tab")!;
const playlistsTab = document.querySelector<HTMLButtonElement>("#playlists-tab")!;
const aboutTab = document.querySelector<HTMLButtonElement>("#about-tab")!;
const viewTabs = document.querySelector<HTMLElement>(".view-tabs")!;
const libraryBackButton = document.querySelector<HTMLButtonElement>("#library-back")!;
const libraryForwardButton = document.querySelector<HTMLButtonElement>("#library-forward")!;
const libraryToolbar = document.querySelector<HTMLElement>(".library-toolbar")!;
const folderLabel = document.querySelector<HTMLElement>("#folder")!;
const countLabel = document.querySelector<HTMLElement>("#count")!;
const librarySearch = document.querySelector<HTMLInputElement>("#library-search")!;
const searchIndexStatus = document.querySelector<HTMLElement>("#search-index-status")!;
const trackSortControl = document.querySelector<HTMLElement>("#track-sort-control")!;
const trackSortSelect = document.querySelector<HTMLSelectElement>("#track-sort")!;
const trackOrderControl = document.querySelector<HTMLElement>("#track-order-control")!;
const trackOrderSelect = document.querySelector<HTMLSelectElement>("#track-order")!;
const collectionViewControls = document.querySelector<HTMLElement>("#collection-view-controls")!;
const collectionOrderSelect = document.querySelector<HTMLSelectElement>("#collection-order")!;
const collectionViewSelect = document.querySelector<HTMLSelectElement>("#collection-view")!;
const collectionSizeControl = document.querySelector<HTMLElement>("#collection-size-control")!;
const collectionSizeSelect = document.querySelector<HTMLSelectElement>("#collection-size")!;
const libraryActivity = document.querySelector<HTMLElement>("#library-activity")!;
const refreshLibraryButton = document.querySelector<HTMLButtonElement>("#refresh-library")!;
const trackList = document.querySelector<HTMLElement>("#tracks")!;
const trackIndex = document.querySelector<HTMLElement>("#track-index")!;
const player = document.querySelector<HTMLAudioElement>("#player")!;
const localPlayer = document.querySelector<HTMLElement>("#local-player")!;
const localToggle = document.querySelector<HTMLButtonElement>("#local-toggle")!;
const localTime = document.querySelector<HTMLElement>("#local-time")!;
const localProgress = document.querySelector<HTMLInputElement>("#local-progress")!;
const localVolume = document.querySelector<HTMLInputElement>("#local-volume")!;
const remotePlayer = document.querySelector<HTMLElement>("#remote-player")!;
const remoteToggle = document.querySelector<HTMLButtonElement>("#remote-toggle")!;
const remoteTime = document.querySelector<HTMLElement>("#remote-time")!;
const remoteProgress = document.querySelector<HTMLInputElement>("#remote-progress")!;
const remoteVolume = document.querySelector<HTMLInputElement>("#remote-volume")!;
const previousTrackButton = document.querySelector<HTMLButtonElement>("#previous-track")!;
const nextTrackButton = document.querySelector<HTMLButtonElement>("#next-track")!;
const shuffleButton = document.querySelector<HTMLButtonElement>("#shuffle-button")!;
const repeatButton = document.querySelector<HTMLButtonElement>("#repeat-button")!;
const repeatModeLabel = document.querySelector<HTMLElement>("#repeat-mode")!;
const nowTitle = document.querySelector<HTMLElement>("#now-title")!;
const nowTitleWrap = document.querySelector<HTMLElement>("#now-title-wrap")!;
const nowDetail = document.querySelector<HTMLElement>("#now-detail")!;
const nowArtist = document.querySelector<HTMLElement>("#now-artist")!;
let nowArtwork = document.querySelector<HTMLElement>("#now-art")!;
const castButton = document.querySelector<HTMLButtonElement>("#cast-button")!;
const castButtonLabel = document.querySelector<HTMLElement>("#cast-button-label")!;
const castPanel = document.querySelector<HTMLElement>("#cast-panel")!;
const castClose = document.querySelector<HTMLButtonElement>("#cast-close")!;
const castStatus = document.querySelector<HTMLElement>("#cast-status")!;
const castDevices = document.querySelector<HTMLElement>("#cast-devices")!;
const castControls = document.querySelector<HTMLElement>("#cast-controls")!;
const castToggle = document.querySelector<HTMLButtonElement>("#cast-toggle")!;
const castDisconnect = document.querySelector<HTMLButtonElement>("#cast-disconnect")!;
const castQuality = document.querySelector<HTMLElement>("#cast-quality")!;
const nowPlaylistButton = document.querySelector<HTMLButtonElement>("#now-playlist-button")!;
const playlistPicker = document.querySelector<HTMLElement>("#playlist-picker")!;
const playlistPickerClose = document.querySelector<HTMLButtonElement>("#playlist-picker-close")!;
const playlistPickerTitle = document.querySelector<HTMLElement>("#playlist-picker-title")!;
const playlistOptions = document.querySelector<HTMLElement>("#playlist-options")!;
const playlistPickerCreate = document.querySelector<HTMLButtonElement>("#playlist-picker-create")!;
const playlistDialog = document.querySelector<HTMLDialogElement>("#playlist-dialog")!;
const playlistForm = document.querySelector<HTMLFormElement>("#playlist-form")!;
const playlistName = document.querySelector<HTMLInputElement>("#playlist-name")!;
const playlistCancel = document.querySelector<HTMLButtonElement>("#playlist-cancel")!;
const queuePanelButton = document.querySelector<HTMLButtonElement>("#queue-panel-button")!;
const queuePanel = document.querySelector<HTMLElement>("#queue-panel")!;
const queueClose = document.querySelector<HTMLButtonElement>("#queue-close")!;
const queueItems = document.querySelector<HTMLElement>("#queue-items")!;
const queueClear = document.querySelector<HTMLButtonElement>("#queue-clear")!;
const queueCount = document.querySelector<HTMLElement>("#queue-count")!;
const lyricsButton = document.querySelector<HTMLButtonElement>("#lyrics-button")!;
const lyricsPanel = document.querySelector<HTMLElement>("#lyrics-panel")!;
const lyricsClose = document.querySelector<HTMLButtonElement>("#lyrics-close")!;
const lyricsTitle = document.querySelector<HTMLElement>("#lyrics-title")!;
const lyricsArtist = document.querySelector<HTMLElement>("#lyrics-artist")!;
const lyricsLines = document.querySelector<HTMLElement>("#lyrics-lines")!;
const playbackQuality = document.querySelector<HTMLElement>("#playback-quality")!;
const contextMenu = document.querySelector<HTMLElement>("#context-menu")!;
const metadataDialog = document.querySelector<HTMLDialogElement>("#metadata-dialog")!;
const metadataTitle = document.querySelector<HTMLElement>("#metadata-title")!;
const metadataSubtitle = document.querySelector<HTMLElement>("#metadata-subtitle")!;
const metadataBody = document.querySelector<HTMLElement>("#metadata-body")!;
const metadataClose = document.querySelector<HTMLButtonElement>("#metadata-close")!;
const playlistEditDialog = document.querySelector<HTMLDialogElement>("#playlist-edit-dialog")!;
const playlistEditForm = document.querySelector<HTMLFormElement>("#playlist-edit-form")!;
const playlistEditName = document.querySelector<HTMLInputElement>("#playlist-edit-name")!;
const playlistEditArtwork = document.querySelector<HTMLElement>("#playlist-edit-artwork")!;
const playlistArtworkChoose = document.querySelector<HTMLButtonElement>("#playlist-artwork-choose")!;
const playlistArtworkRemove = document.querySelector<HTMLButtonElement>("#playlist-artwork-remove")!;
const playlistEditCancel = document.querySelector<HTMLButtonElement>("#playlist-edit-cancel")!;
let libraryTracks: Track[] = [];
let libraryFolders: string[] = [];
let playlists: Playlist[] = [];
let selectedTrack: Track | undefined;
let currentCastState: CastState = { connected: false };
let draggingRemoteProgress = false;
let draggingLocalProgress = false;
let changingRemoteVolume = false;
let remoteVolumeWheelTimer: ReturnType<typeof setTimeout> | undefined;
let playbackContext: Track[] = [];
let playbackQueue: Track[] = [];
let manualQueue: Track[] = [];
let queueIndex = -1;
let currentPlaybackSource: PlaybackSource = "scheduled";
let playbackHistory: PlaybackHistoryEntry[] = [];
let shuffleEnabled = false;
let repeatMode: RepeatMode = "off";
let autoAdvancedTrackId: string | undefined;
let localTerminalAdvanceTrackId: string | undefined;
let trackChangeInProgress = false;
let appliedUiScale = 0;
let libraryOperation = 0;
let libraryBusy = false;
let manualLibraryRefreshInFlight = false;
let addSelectedTrackAfterCreate = false;
let playlistPickerTrack: Track | undefined;
let editingPlaylistId: string | undefined;
let editingPlaylistArtwork: string | undefined;
let castPrewarmTimer: ReturnType<typeof setTimeout> | undefined;
let lastCastPrewarmSignature = "";
let castQueueSyncTimer: ReturnType<typeof setTimeout> | undefined;
let lastCastQueueSignature = "";
let castQueueModeSyncCount = 0;
let castQueueLoadsInFlight = 0;
let castQueueLoadRevision = 0;
let castRefreshTimer: ReturnType<typeof setTimeout> | undefined;
let castRefreshInFlight = false;
let castAutoRecoveryKey = "";
let castTransportRecoveryInFlight = false;
let castQueueAdvanceTimer: ReturnType<typeof setTimeout> | undefined;
let castQueueAdvanceKey = "";
let castPlaybackObservedTrackId: string | undefined;
let castSessionGeneration = 0;
let castPlaybackIntentGeneration = 0;
let castPlaybackIntent: "play" | "pause" | undefined;
let pendingCastSeek: {
  trackId: string;
  target: number;
  expiresAt: number;
  recoveryStarted: boolean;
  transportRecoveryStarted: boolean;
  stableSince?: number;
} | undefined;
let lastCastVolumeRefreshAt = 0;
let lastDeviceRefreshAt = 0;
let castDiscoveryGeneration = 0;
let castDeviceRefreshInFlight: Promise<number> | undefined;
let lastTaskbarSignature = "";
let currentLyrics: SyncedLyrics | undefined;
let lyricsViewState: "idle" | "loading" | "found" | "instrumental" | "missing" | "error" = "idle";
let lyricsRequest = 0;
let activeLyricsLine = -1;
let searchQuery = "";
let searchWorker: Worker | undefined;
let searchWorkerFailed = false;
let searchIndexReady = false;

function tracePlayback(event: string, data: Record<string, unknown> = {}): void {
  window.hires.logCastDiagnostic(event, data);
}

function markCastPlaybackIntent(intent: "play" | "pause" | undefined, origin: string): number {
  castPlaybackIntentGeneration += 1;
  castPlaybackIntent = intent;
  tracePlayback("cast-playback-intent", {
    intent: intent ?? "none",
    origin,
    generation: castPlaybackIntentGeneration,
    trackId: selectedTrack?.id
  });
  return castPlaybackIntentGeneration;
}

async function adoptCastAutoplayResult(state: CastState, generation: number, origin: string): Promise<boolean> {
  if (generation === castPlaybackIntentGeneration) {
    currentCastState = state;
    return true;
  }
  tracePlayback("cast-autoplay-superseded", {
    origin,
    operationGeneration: generation,
    currentGeneration: castPlaybackIntentGeneration,
    currentIntent: castPlaybackIntent,
    trackId: state.currentTrackId
  });
  // A pause can race with a reconnect or QUEUE_LOAD that was already in
  // flight. The Cast protocol cannot cancel that completed load, so pause the
  // current receiver once more instead of letting its autoplay win the race.
  if (castPlaybackIntent === "pause" && state.connected) {
    try {
      currentCastState = await window.hires.castCommand("pause", `${origin}:preserve-pause`);
      renderCastState();
    } catch (error) {
      console.warn("Could not preserve Cast pause after a superseded autoplay operation", error);
    }
  }
  return false;
}

function activePendingCastSeek(): typeof pendingCastSeek {
  if (!pendingCastSeek) return undefined;
  if (Date.now() > pendingCastSeek.expiresAt || pendingCastSeek.trackId !== selectedTrack?.id) {
    pendingCastSeek = undefined;
  }
  return pendingCastSeek;
}

function observePendingCastSeek(state: CastState): void {
  const pending = activePendingCastSeek();
  if (!pending) return;
  const currentTime = state.currentTime;
  const reachedTarget = currentTime != null && currentTime >= pending.target - 1 && currentTime <= pending.target + 30;
  if (state.connected && state.playerState === "PLAYING" && reachedTarget) {
    pending.stableSince ??= Date.now();
    if (Date.now() - pending.stableSince >= 5_000) {
      tracePlayback("cast-seek-stable", { trackId: pending.trackId, target: pending.target, currentTime });
      pendingCastSeek = undefined;
    }
  } else {
    pending.stableSince = undefined;
  }
}

function reservePendingCastSeekRecovery(origin: string): number | undefined {
  const pending = activePendingCastSeek();
  if (!pending || pending.recoveryStarted) return undefined;
  pending.recoveryStarted = true;
  pending.expiresAt = Date.now() + 30_000;
  tracePlayback("cast-seek-recovery", { origin, trackId: pending.trackId, target: pending.target });
  return pending.target;
}

function reservePendingCastSeekTransportRecovery(): number | undefined {
  const pending = activePendingCastSeek();
  if (!pending || pending.transportRecoveryStarted) return undefined;
  pending.transportRecoveryStarted = true;
  pending.expiresAt = Date.now() + 30_000;
  tracePlayback("cast-seek-recovery", { origin: "transport-disconnect", trackId: pending.trackId, target: pending.target });
  return pending.target;
}
let searchIndexGeneration = 0;
let searchRequestId = 0;
let searchDebounceTimer: ReturnType<typeof setTimeout> | undefined;
let searchTrackSignatures = new Map<string, string>();
let trackSort = normalizeTrackSort(localStorage.getItem("flac-cast-track-sort"));
let trackSortDirection = normalizeSortDirection(localStorage.getItem("flac-cast-track-sort-direction"), trackSort);
let expandedTrackIndexYear: string | undefined;
let collectionSortDirection: CollectionSortDirection = normalizeCollectionSortDirection(localStorage.getItem("flac-cast-collection-sort-direction"));
let collectionViewMode: CollectionViewMode = normalizeCollectionViewMode(localStorage.getItem("flac-cast-collection-view"));
let collectionGridSize: CollectionGridSize = normalizeCollectionGridSize(localStorage.getItem("flac-cast-collection-grid-size"));
let sessionRestored = false;
let nowPlayingMarqueeFrame: number | undefined;
let appVersion = "";
let toolbarScrollY = Math.max(0, window.scrollY);
let toolbarScrollDirection = 0;
let toolbarScrollDistance = 0;
let toolbarScrollFrame: number | undefined;
let toolbarRevealLockUntil = 0;
const viewScrollPositions: Partial<Record<LibraryView, number>> = {};
const artworkAccentCache = new Map<string, Promise<string>>();
const artworkReleaseTimers = new WeakMap<HTMLImageElement, number>();
const artworkVisibility = new WeakMap<HTMLImageElement, boolean>();
const artworkObserver = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    const image = entry.target as HTMLImageElement;
    artworkVisibility.set(image, entry.isIntersecting);
    const releaseTimer = artworkReleaseTimers.get(image);
    if (releaseTimer !== undefined) {
      clearTimeout(releaseTimer);
      artworkReleaseTimers.delete(image);
    }
    if (entry.isIntersecting) {
      const url = image.dataset.artworkUrl;
      if (url && image.getAttribute("src") !== url) image.src = url;
      continue;
    }
    artworkReleaseTimers.set(image, window.setTimeout(() => {
      artworkReleaseTimers.delete(image);
      if (image.isConnected && artworkVisibility.get(image) === false) image.removeAttribute("src");
    }, 5_000));
  }
}, { rootMargin: "640px 0px" });
const removedArtworkObserver = new MutationObserver((records) => {
  for (const record of records) {
    record.removedNodes.forEach((node) => {
      if (!(node instanceof HTMLElement)) return;
      if (node instanceof HTMLImageElement && node.dataset.artworkUrl) releaseManagedArtwork(node);
      node.querySelectorAll<HTMLImageElement>("img[data-artwork-url]").forEach(releaseManagedArtwork);
    });
  }
});
removedArtworkObserver.observe(document.body, { childList: true, subtree: true });
const playerColors = new PlayerColors(() => ({
  url: selectedTrack?.localUrl, artwork: selectedTrack?.artworkUrl,
  playing: currentCastState.connected ? currentCastState.playerState === "PLAYING" : !player.paused,
  time: currentCastState.connected ? Number(remoteProgress.value) : player.currentTime
}));
const libraryTrackById = new Map<string, Track>();
let currentLibraryLocation: LibraryLocation = { kind: "view", view: "tracks" };
const libraryBackHistory: LibraryHistoryEntry[] = [];
const libraryForwardHistory: LibraryHistoryEntry[] = [];

initializeUiScale();
initializeDisplayMode();
initializeLanguage();
initializeSearchWorker();
void window.hires.getAppVersion().then((version) => {
  appVersion = version;
  if (getCurrentView() === "about") showAbout();
});
trackSortSelect.value = trackSort;
trackOrderSelect.value = trackSortDirection;
renderSortDirectionOptions();
syncCollectionViewControls();
trackSortSelect.addEventListener("change", () => {
  const nextSort = normalizeTrackSort(trackSortSelect.value);
  if (nextSort === "added" && trackSort !== "added") {
    trackSortDirection = "desc";
    localStorage.setItem("flac-cast-track-sort-direction", trackSortDirection);
  }
  trackSort = nextSort;
  expandedTrackIndexYear = undefined;
  localStorage.setItem("flac-cast-track-sort", trackSort);
  renderSortDirectionOptions();
  if (searchQuery) showSearchResults();
  else renderCurrentView();
});
trackOrderSelect.addEventListener("change", () => {
  trackSortDirection = normalizeSortDirection(trackOrderSelect.value, trackSort);
  expandedTrackIndexYear = undefined;
  localStorage.setItem("flac-cast-track-sort-direction", trackSortDirection);
  renderSortDirectionOptions();
  if (searchQuery) showSearchResults();
  else renderCurrentView();
});
collectionOrderSelect.addEventListener("change", () => {
  collectionSortDirection = normalizeCollectionSortDirection(collectionOrderSelect.value);
  localStorage.setItem("flac-cast-collection-sort-direction", collectionSortDirection);
  syncCollectionViewControls();
  if (!searchQuery) renderCurrentView();
});
collectionViewSelect.addEventListener("change", () => {
  collectionViewMode = normalizeCollectionViewMode(collectionViewSelect.value);
  localStorage.setItem("flac-cast-collection-view", collectionViewMode);
  syncCollectionViewControls();
  if (!searchQuery) renderCurrentView();
});
collectionSizeSelect.addEventListener("change", () => {
  collectionGridSize = normalizeCollectionGridSize(collectionSizeSelect.value);
  localStorage.setItem("flac-cast-collection-grid-size", collectionGridSize);
  syncCollectionViewControls();
  if (!searchQuery) renderCurrentView();
});
metadataClose.addEventListener("click", () => metadataDialog.close());
metadataDialog.addEventListener("click", (event) => {
  if (event.target === metadataDialog) metadataDialog.close();
});
languageSelect.addEventListener("change", () => changeLanguage(normalizeLanguage(languageSelect.value)));
displayModeSelect.addEventListener("change", () => applyDisplayMode(normalizeDisplayMode(displayModeSelect.value)));
hdrDynamicRangeQuery.addEventListener("change", () => {
  if (normalizeDisplayMode(localStorage.getItem("flac-cast-display-mode")) === "auto") applyDisplayMode("auto", false);
});
tracksTab.addEventListener("click", () => openLibraryView("tracks"));
albumsTab.addEventListener("click", () => openLibraryView("albums"));
artistsTab.addEventListener("click", () => openLibraryView("artists"));
playlistsTab.addEventListener("click", () => openLibraryView("playlists"));
aboutTab.addEventListener("click", () => openLibraryView("about"));
libraryBackButton.addEventListener("click", () => navigateLibraryHistory("back"));
libraryForwardButton.addEventListener("click", () => navigateLibraryHistory("forward"));
librarySearch.addEventListener("input", () => {
  searchQuery = librarySearch.value.trim();
  updateSearchNavigation(searchQuery);
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  if (searchQuery) showSearchResults();
  else {
    searchRequestId += 1;
    renderLibraryLocation(currentLibraryLocation, 0);
  }
});
previousTrackButton.addEventListener("click", () => {
  animateSkipButton(previousTrackButton);
  void playPrevious();
});
nextTrackButton.addEventListener("click", () => {
  animateSkipButton(nextTrackButton);
  void playNext();
});
shuffleButton.addEventListener("click", toggleShuffle);
repeatButton.addEventListener("click", toggleRepeat);
player.addEventListener("ended", () => advanceAfterLocalTerminal("local-ended"));
player.addEventListener("error", handleLocalMediaError);
player.addEventListener("play", updateTaskbarControls);
player.addEventListener("pause", updateTaskbarControls);
player.addEventListener("play", renderTrackPlaybackState);
player.addEventListener("pause", renderTrackPlaybackState);
player.addEventListener("pause", savePlaybackSession);
player.addEventListener("play", renderLocalTransport);
player.addEventListener("pause", renderLocalTransport);
player.addEventListener("timeupdate", renderLocalTransport);
player.addEventListener("durationchange", renderLocalTransport);
player.addEventListener("loadedmetadata", renderLocalTransport);
localToggle.addEventListener("click", () => void togglePlayback("local-player"));
localProgress.addEventListener("input", () => {
  draggingLocalProgress = true;
  localTime.textContent = `${formatDuration(Number(localProgress.value))} / ${formatDuration(Number(localProgress.max))}`;
  updateRangeProgress(localProgress, Number(localProgress.value), Number(localProgress.max));
});
localProgress.addEventListener("change", () => {
  player.currentTime = Number(localProgress.value);
  draggingLocalProgress = false;
  renderLocalTransport();
});
localVolume.addEventListener("input", () => {
  player.volume = Number(localVolume.value);
  updateRangeProgress(localVolume, player.volume, 1);
});
window.hires.onTaskbarPlaybackCommand((command) => {
  if (command === "previous") {
    animateSkipButton(previousTrackButton);
    void playPrevious();
  } else if (command === "next") {
    animateSkipButton(nextTrackButton);
    void playNext();
  }
  else void togglePlayback("windows-media-control");
});
window.hires.onApplicationMenuCommand(handleApplicationMenuCommand);
window.hires.onCastConversionReady((deviceId) => {
  if (!currentCastState.connected || currentCastState.deviceId !== deviceId || currentCastState.queueActive !== true) return;
  lastCastQueueSignature = "";
  scheduleCastQueueSync();
});
updateQueueButtons();
updateRangeProgress(localVolume, 1, 1);
castButton.addEventListener("click", () => {
  libraryPanel.hidden = true;
  setQueuePanelOpen(false);
  setLyricsPanelOpen(false);
  renderQueue();
  castPanel.hidden = !castPanel.hidden;
  if (!castPanel.hidden) startCastDiscoveryBurst();
  else castDiscoveryGeneration += 1;
});
castClose.addEventListener("click", () => {
  castPanel.hidden = true;
  castDiscoveryGeneration += 1;
});
castToggle.addEventListener("click", () => void toggleCastPlayback("cast-panel"));
remoteToggle.addEventListener("click", () => void toggleCastPlayback("player-bar"));
remoteProgress.addEventListener("input", () => {
  draggingRemoteProgress = true;
  remoteTime.textContent = `${formatDuration(Number(remoteProgress.value))} / ${formatDuration(Number(remoteProgress.max))}`;
  updateRangeProgress(remoteProgress, Number(remoteProgress.value), Number(remoteProgress.max));
});
remoteProgress.addEventListener("change", async () => {
  const target = Number(remoteProgress.value);
  if (selectedTrack && Number.isFinite(target)) {
    pendingCastSeek = {
      trackId: selectedTrack.id,
      target,
      expiresAt: Date.now() + 30_000,
      recoveryStarted: false,
      transportRecoveryStarted: false
    };
    tracePlayback("cast-seek-ui", { trackId: selectedTrack.id, target });
  }
  try {
    currentCastState = await window.hires.castSeek(target);
    observePendingCastSeek(currentCastState);
    renderCastState();
  } catch (error) {
    showCastError(error);
  } finally {
    draggingRemoteProgress = false;
  }
});
remoteVolume.addEventListener("input", () => {
  changingRemoteVolume = true;
  updateRangeProgress(remoteVolume, Number(remoteVolume.value), 1);
});
remoteVolume.addEventListener("change", async () => {
  await applyRemoteVolume(Number(remoteVolume.value));
});
window.addEventListener("wheel", (event) => {
  const activeVolumeControl = currentCastState.connected ? remoteVolume : localVolume;
  if (!event.composedPath().includes(activeVolumeControl) || event.deltaY === 0) return;
  event.preventDefault();
  event.stopPropagation();
  const direction = event.deltaY < 0 ? 1 : -1;
  if (!currentCastState.connected) {
    const nextLevel = Math.max(0, Math.min(1, player.volume + direction * 0.03));
    player.volume = nextLevel;
    localVolume.value = String(nextLevel);
    updateRangeProgress(localVolume, nextLevel, 1);
    return;
  }
  const currentLevel = currentCastState.volumeLevel ?? (Number(remoteVolume.value) || 0.5);
  const nextLevel = Math.max(0, Math.min(1, currentLevel + direction * 0.03));
  changingRemoteVolume = true;
  currentCastState = { ...currentCastState, volumeLevel: nextLevel };
  remoteVolume.value = String(nextLevel);
  updateRangeProgress(remoteVolume, nextLevel, 1);
  if (remoteVolumeWheelTimer) clearTimeout(remoteVolumeWheelTimer);
  remoteVolumeWheelTimer = setTimeout(() => {
    remoteVolumeWheelTimer = undefined;
    void applyRemoteVolume(Number(remoteVolume.value));
  }, 90);
}, { passive: false, capture: true });
castDisconnect.addEventListener("click", async () => {
  try {
    pendingCastSeek = undefined;
    markCastPlaybackIntent(undefined, "disconnect");
    resetCastSessionTracking();
    currentCastState = await window.hires.disconnectCast();
    renderCastState();
    await refreshCastDevices();
  } catch (error) {
    showCastError(error);
  }
});

async function applyRemoteVolume(level: number): Promise<void> {
  try {
    currentCastState = await window.hires.castVolume(level);
    renderCastState();
  } catch (error) {
    showCastError(error);
  } finally {
    changingRemoteVolume = false;
  }
}
nowPlaylistButton.addEventListener("click", () => openPlaylistPicker(selectedTrack));
playlistPickerClose.addEventListener("click", () => { playlistPicker.hidden = true; });
playlistPickerCreate.addEventListener("click", () => openPlaylistDialog(true));
playlistCancel.addEventListener("click", closePlaylistDialog);
playlistForm.addEventListener("submit", (event) => void createPlaylist(event));
queuePanelButton.addEventListener("click", () => {
  const open = queuePanel.hidden;
  castPanel.hidden = true;
  libraryPanel.hidden = true;
  setLyricsPanelOpen(false);
  setQueuePanelOpen(open);
});
queueClose.addEventListener("click", () => setQueuePanelOpen(false));
queueClear.addEventListener("click", clearUpcomingQueue);
lyricsButton.addEventListener("click", () => void handleLyricsButton());

async function handleLyricsButton(): Promise<void> {
  if (!selectedTrack) return;
  if (!lyricsPanel.hidden) {
    setLyricsPanelOpen(false);
    return;
  }
  castPanel.hidden = true;
  libraryPanel.hidden = true;
  setQueuePanelOpen(false);
  setLyricsPanelOpen(true);
  if (lyricsViewState === "idle" || lyricsViewState === "error") await loadLyrics(selectedTrack);
}
lyricsClose.addEventListener("click", () => setLyricsPanelOpen(false));
playlistEditCancel.addEventListener("click", closePlaylistEditDialog);
playlistEditForm.addEventListener("submit", (event) => void savePlaylistEdits(event));
playlistArtworkChoose.addEventListener("click", () => void choosePlaylistArtwork());
playlistArtworkRemove.addEventListener("click", () => {
  editingPlaylistArtwork = undefined;
  renderPlaylistEditArtwork();
});
document.addEventListener("pointerdown", (event) => {
  if (!contextMenu.hidden && !contextMenu.contains(event.target as Node)) hideContextMenu();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    hideContextMenu();
    setLyricsPanelOpen(false);
    setQueuePanelOpen(false);
  }
  handleKeyboardShortcut(event);
});
window.addEventListener("resize", () => {
  positionActiveTabIndicator();
  positionTrackIndex();
  scheduleNowPlayingMarquees();
});
window.addEventListener("scroll", handleWindowScroll, { passive: true });
window.addEventListener("beforeunload", () => {
  savePlaybackSession();
  searchWorker?.terminate();
});
document.addEventListener("visibilitychange", handleVisibilityChange);
window.hires.onLibraryActivity((active) => {
  libraryBusy = active;
  libraryActivity.hidden = !active;
  updateRefreshLibraryButton();
});
scheduleCastRefresh(0);
void initializeLibrary();
void initializePlaylists();
window.hires.onLibraryUpdated((result) => {
  const detailOpen = trackList.classList.contains("album-detail") || trackList.classList.contains("artist-detail") || trackList.classList.contains("playlist-detail");
  if (detailOpen) updateLibraryState(result);
  else applyLibraryResult(result, getCurrentView());
  countLabel.textContent = result.cacheUsed
    ? `${formatTrackCount(result.tracks.length)} · ${t("nasOffline")}`
    : `${formatTrackCount(result.tracks.length)} · ${t("updated")}`;
});

chooseButton.addEventListener("click", () => {
  castPanel.hidden = true;
  setQueuePanelOpen(false);
  setLyricsPanelOpen(false);
  libraryPanel.hidden = !libraryPanel.hidden;
});
libraryClose.addEventListener("click", () => { libraryPanel.hidden = true; });
addLibraryButton.addEventListener("click", () => void addLibrary());
refreshLibraryButton.addEventListener("click", () => void refreshLibraryManually());

async function addLibrary(): Promise<void> {
  const operation = ++libraryOperation;
  addLibraryButton.disabled = true;
  const label = addLibraryButton.querySelector("span");
  if (label) label.textContent = t("readingFolder");
  try {
    const result = await window.hires.chooseLibrary();
    if (operation !== libraryOperation) return;
    applyLibraryResult(result, "tracks");
  } catch (error) {
    folderLabel.textContent = t("openFolderFailed", { error: formatErrorMessage(error) });
    countLabel.textContent = t("error");
  } finally {
    addLibraryButton.disabled = false;
    if (label) label.textContent = t("addFolder");
  }
}

async function refreshLibraryManually(): Promise<void> {
  if (manualLibraryRefreshInFlight || libraryFolders.length === 0) return;
  const operation = ++libraryOperation;
  manualLibraryRefreshInFlight = true;
  updateRefreshLibraryButton();
  countLabel.textContent = t("refreshingLibrary");
  try {
    const result = await window.hires.refreshLibrary();
    if (operation !== libraryOperation) return;
    // A full refresh still verifies the NAS, but an unchanged index does not
    // need to rebuild hundreds of DOM rows or replace the active track graph.
    if (result.changed !== false) {
      const detailOpen = trackList.classList.contains("album-detail")
        || trackList.classList.contains("artist-detail")
        || trackList.classList.contains("playlist-detail");
      if (detailOpen) updateLibraryState(result);
      else applyLibraryResult(result, getCurrentView());
    }
    if (result.cacheUsed) {
      const unavailable = result.unavailableFolders?.length ?? 0;
      countLabel.textContent = `${formatTrackCount(result.tracks.length)} · ${formatOfflineFolderCount(unavailable)}`;
      folderLabel.title = t("cachedIndex");
    } else {
      countLabel.textContent = `${formatTrackCount(result.tracks.length)} · ${t("updated")}`;
    }
  } catch (error) {
    countLabel.textContent = libraryTracks.length > 0
      ? `${formatTrackCount(libraryTracks.length)} · ${t("updateFailed")}`
      : t("error");
    folderLabel.title = t("refreshLibraryFailed", { error: formatErrorMessage(error) });
  } finally {
    manualLibraryRefreshInFlight = false;
    updateRefreshLibraryButton();
  }
}

function updateRefreshLibraryButton(): void {
  const active = libraryBusy || manualLibraryRefreshInFlight;
  refreshLibraryButton.disabled = active || libraryFolders.length === 0;
  refreshLibraryButton.classList.toggle("refreshing", active);
}

async function initializeLibrary(): Promise<void> {
  const operation = ++libraryOperation;
  try {
    const saved = await window.hires.loadSavedLibrary();
    if (operation !== libraryOperation) return;
    if (saved.folders.length === 0) {
      updateLibraryState(saved);
      return;
    }

    applyLibraryResult(saved, "tracks");
    restorePlaybackSession();
    countLabel.textContent = saved.tracks.length > 0
      ? `${formatTrackCount(saved.tracks.length)} · ${t("saved")}`
      : t("reconnectingLibrary");

    await delay(2_000);
    if (operation !== libraryOperation) return;
    const refreshed = await window.hires.refreshLibrary();
    if (operation !== libraryOperation) return;
    if (refreshed.cacheUsed) {
      const unavailable = refreshed.unavailableFolders?.length ?? 0;
      countLabel.textContent = `${formatTrackCount(refreshed.tracks.length)} · ${formatOfflineFolderCount(unavailable)}`;
      folderLabel.title = t("cachedIndex");
      return;
    }
    if (refreshed.changed === false) {
      countLabel.textContent = formatTrackCount(refreshed.tracks.length);
      return;
    }
    if (sameLibrary(libraryTracks, refreshed.tracks)) {
      updateLibraryState(refreshed);
      countLabel.textContent = formatTrackCount(refreshed.tracks.length);
      return;
    }
    applyLibraryResult(refreshed, getCurrentView());
  } catch (error) {
    if (libraryTracks.length > 0) {
      countLabel.textContent = `${formatTrackCount(libraryTracks.length)} · ${t("updateFailed")}`;
    } else {
      folderLabel.textContent = t("restoreLibraryFailed", { error: formatErrorMessage(error) });
      countLabel.textContent = t("error");
    }
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function initializeSearchWorker(): void {
  try {
    const worker = new Worker("./search-worker.js", { name: "flac-cast-search" });
    searchWorker = worker;
    worker.addEventListener("message", (event: MessageEvent<SearchWorkerResponse>) => {
      const message = event.data;
      if (message.type === "ready") {
        if (message.generation !== searchIndexGeneration) return;
        searchIndexReady = true;
        searchIndexStatus.hidden = true;
        if (searchQuery) showSearchResults(0);
        return;
      }
      if (message.requestId !== searchRequestId || !searchQuery) return;
      renderIndexedSearchResults(message.ids, message.total);
    });
    worker.addEventListener("error", () => {
      searchWorkerFailed = true;
      searchIndexReady = false;
      searchIndexStatus.hidden = true;
      worker.terminate();
      if (searchWorker === worker) searchWorker = undefined;
      if (searchQuery) renderFallbackSearchResults();
    });
  } catch {
    searchWorkerFailed = true;
    searchIndexStatus.hidden = true;
  }
}

function syncSearchIndex(tracks: Track[]): void {
  if (!searchWorker || searchWorkerFailed) return;
  const nextSignatures = new Map<string, string>();
  const upsert: SearchTrackRecord[] = [];
  tracks.forEach((track) => {
    const signature = `${track.title}\0${track.artist}\0${track.album}\0${track.bitsPerSample ?? ""}\0${track.sampleRate ?? ""}\0${track.bitrate ?? ""}\0${track.addedAtMs ?? ""}`;
    nextSignatures.set(track.id, signature);
    if (searchTrackSignatures.get(track.id) !== signature) {
      upsert.push({
        id: track.id,
        title: track.title,
        artist: track.artist,
        album: track.album,
        bitsPerSample: track.bitsPerSample,
        sampleRate: track.sampleRate,
        bitrate: track.bitrate,
        addedAtMs: track.addedAtMs
      });
    }
  });
  const remove = [...searchTrackSignatures.keys()].filter((id) => !nextSignatures.has(id));
  searchTrackSignatures = nextSignatures;
  if (upsert.length === 0 && remove.length === 0 && searchIndexReady) return;

  searchIndexReady = false;
  searchIndexStatus.hidden = false;
  searchRequestId += 1;
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  const generation = ++searchIndexGeneration;
  const request: SearchWorkerRequest = { type: "sync", generation, upsert, remove };
  try {
    searchWorker.postMessage(request);
  } catch {
    searchWorkerFailed = true;
    searchIndexReady = false;
    searchIndexStatus.hidden = true;
    searchWorker.terminate();
    searchWorker = undefined;
  }
}

function normalizeSearchText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function applyLibraryResult(result: LibraryResult, view: LibraryView): void {
  updateLibraryState(result);
  if (currentLibraryLocation.kind === "view" && currentLibraryLocation.view !== view) {
    currentLibraryLocation = { kind: "view", view };
  }
  renderLibraryLocation(currentLibraryLocation, window.scrollY);
}

function renderCurrentView(): void {
  renderLibraryLocation(currentLibraryLocation, window.scrollY);
}

function openLibraryView(view: LibraryView, replace = false): void {
  if (replace) replaceLibraryLocation({ kind: "view", view });
  else navigateLibrary({ kind: "view", view });
}

function navigateLibrary(location: LibraryLocation): void {
  if (sameLibraryLocation(currentLibraryLocation, location)) {
    renderLibraryLocation(location, 0);
    return;
  }
  libraryBackHistory.push({ location: currentLibraryLocation, scrollY: window.scrollY });
  if (libraryBackHistory.length > 50) libraryBackHistory.shift();
  libraryForwardHistory.length = 0;
  currentLibraryLocation = location;
  renderLibraryLocation(location, 0);
}

function replaceLibraryLocation(location: LibraryLocation, scrollY = 0): void {
  currentLibraryLocation = location;
  renderLibraryLocation(location, scrollY);
}

function navigateLibraryHistory(direction: "back" | "forward"): void {
  const source = direction === "back" ? libraryBackHistory : libraryForwardHistory;
  const destination = direction === "back" ? libraryForwardHistory : libraryBackHistory;
  const target = source.pop();
  if (!target) return;
  destination.push({ location: currentLibraryLocation, scrollY: window.scrollY });
  currentLibraryLocation = target.location;
  renderLibraryLocation(target.location, target.scrollY);
}

function renderLibraryLocation(location: LibraryLocation, scrollY: number): void {
  hideContextMenu();
  if (location.kind === "search") {
    searchQuery = location.query;
    librarySearch.value = location.query;
    setActiveTab(location.view);
    showSearchResults(0);
    finishLibraryNavigation(scrollY);
    return;
  }

  searchQuery = "";
  librarySearch.value = "";
  searchRequestId += 1;
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);

  if (location.kind === "album") {
    const album = groupAlbums(libraryTracks).find((item) => item.key === location.key);
    if (album) showAlbumDetail(album);
    else {
      currentLibraryLocation = { kind: "view", view: "albums" };
      showAlbums();
    }
  } else if (location.kind === "artist") {
    const artist = groupArtists(libraryTracks).find((item) => item.name === location.name);
    if (artist) showArtistDetail(artist);
    else {
      currentLibraryLocation = { kind: "view", view: "artists" };
      showArtists();
    }
  } else if (location.kind === "playlist") {
    if (playlists.some((item) => item.id === location.id)) showPlaylistDetail(location.id);
    else {
      currentLibraryLocation = { kind: "view", view: "playlists" };
      showPlaylists();
    }
  } else if (location.view === "albums") showAlbums();
  else if (location.view === "artists") showArtists();
  else if (location.view === "playlists") showPlaylists();
  else if (location.view === "about") showAbout();
  else showTracks();
  finishLibraryNavigation(scrollY);
}

function finishLibraryNavigation(scrollY: number): void {
  updateLibraryNavigationButtons();
  showLibraryToolbar();
  requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo({ top: Math.max(0, scrollY) })));
}

function updateLibraryNavigationButtons(): void {
  libraryBackButton.disabled = libraryBackHistory.length === 0;
  libraryForwardButton.disabled = libraryForwardHistory.length === 0;
}

function sameLibraryLocation(left: LibraryLocation, right: LibraryLocation): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "view" && right.kind === "view") return left.view === right.view;
  if (left.kind === "search" && right.kind === "search") return left.view === right.view && left.query === right.query;
  if (left.kind === "album" && right.kind === "album") return left.key === right.key;
  if (left.kind === "artist" && right.kind === "artist") return left.name === right.name;
  return left.kind === "playlist" && right.kind === "playlist" && left.id === right.id;
}

function updateSearchNavigation(query: string): void {
  if (!query) {
    const view = currentLibraryLocation.kind === "search" ? currentLibraryLocation.view : getCurrentView();
    navigateLibrary({ kind: "view", view });
    return;
  }
  if (currentLibraryLocation.kind === "search") {
    currentLibraryLocation = { ...currentLibraryLocation, query };
    updateLibraryNavigationButtons();
    return;
  }
  libraryBackHistory.push({ location: currentLibraryLocation, scrollY: window.scrollY });
  if (libraryBackHistory.length > 50) libraryBackHistory.shift();
  libraryForwardHistory.length = 0;
  currentLibraryLocation = { kind: "search", view: getCurrentView(), query };
  updateLibraryNavigationButtons();
}

function showSearchResults(delay = SEARCH_DEBOUNCE_MS): void {
  if (!searchQuery) return;
  hideTrackIndex();
  const requestId = ++searchRequestId;
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  if (searchWorkerFailed || !searchWorker) {
    renderFallbackSearchResults();
    return;
  }
  if (!searchIndexReady) {
    trackList.className = "tracks search-results";
    trackList.replaceChildren(createTextElement("div", "empty", t("preparingSearch")));
    countLabel.textContent = t("indexingSearch");
    return;
  }

  searchDebounceTimer = setTimeout(() => {
    searchDebounceTimer = undefined;
    if (requestId !== searchRequestId || !searchQuery || !searchWorker || !searchIndexReady) return;
    const request: SearchWorkerRequest = {
      type: "search",
      requestId,
      query: searchQuery,
      sort: trackSort,
      direction: trackSortDirection,
      language: getLanguage()
    };
    try {
      searchWorker.postMessage(request);
    } catch {
      searchWorkerFailed = true;
      searchIndexReady = false;
      searchIndexStatus.hidden = true;
      renderFallbackSearchResults();
    }
  }, delay);
}

function renderIndexedSearchResults(ids: string[], total: number): void {
  const matches = ids.flatMap((id) => libraryTrackById.get(id) ?? []);
  renderSearchMatches(matches, total);
}

function renderFallbackSearchResults(): void {
  const terms = normalizeSearchText(searchQuery).split(" ").filter(Boolean);
  if (terms.length === 0) {
    renderSearchMatches([], 0);
    return;
  }
  const matches = sortTracks(libraryTracks.filter((track) => {
    const text = normalizeSearchText(`${track.title}\n${track.artist}\n${track.album}`);
    return terms.every((term) => text.includes(term));
  }), trackSort, trackSortDirection);
  renderSearchMatches(matches, matches.length);
}

function renderSearchMatches(matches: Track[], total: number): void {
  hideTrackIndex();
  trackList.className = "tracks search-results";
  trackList.replaceChildren();
  if (matches.length === 0) {
    trackList.append(createTextElement("div", "empty", t("noMatches")));
  } else {
    matches.slice(0, SEARCH_RENDER_LIMIT).forEach((track) => trackList.append(createTrackRow(track, matches)));
  }
  countLabel.textContent = total > SEARCH_RENDER_LIMIT
    ? `${formatResultCount(total)} · ${t("showingFirstResults", { count: SEARCH_RENDER_LIMIT })}`
    : formatResultCount(total);
}

function updateLibraryState(result: LibraryResult): void {
  libraryTracks = result.tracks;
  libraryTrackById.clear();
  result.tracks.forEach((track) => libraryTrackById.set(track.id, track));
  syncSearchIndex(result.tracks);
  libraryFolders = result.folders;
  folderLabel.textContent = result.folders.length === 0
    ? t("noFolders")
    : result.folders.length === 1 ? result.folders[0]! : t("musicFolderCount", { count: result.folders.length });
  folderLabel.title = result.folders.join("\n");
  countLabel.textContent = formatTrackCount(result.tracks.length);
  renderLibraryFolders();
  updateRefreshLibraryButton();
}

function renderLibraryFolders(): void {
  libraryFoldersElement.replaceChildren();
  if (libraryFolders.length === 0) {
    libraryFoldersElement.append(createTextElement("p", "cast-empty", t("addFoldersHint")));
    return;
  }
  for (const folder of libraryFolders) {
    const row = document.createElement("div");
    row.className = "library-folder";
    const path = createTextElement("span", "library-folder-path", folder);
    path.title = folder;
    const remove = document.createElement("button");
    remove.className = "remove-library";
    remove.title = t("removeFromLibrary");
    remove.setAttribute("aria-label", t("removeFolderLabel", { folder }));
    remove.append(createIcon("trash"));
    remove.addEventListener("click", () => void removeLibrary(folder, remove));
    row.append(createIcon("folder"), path, remove);
    libraryFoldersElement.append(row);
  }
}

async function removeLibrary(folder: string, button: HTMLButtonElement): Promise<void> {
  button.disabled = true;
  try {
    const result = await window.hires.removeLibrary(folder);
    applyLibraryResult(result, getCurrentView());
  } catch (error) {
    folderLabel.textContent = t("removeFolderFailed", { error: formatErrorMessage(error) });
    button.disabled = false;
  }
}

function getCurrentView(): LibraryView {
  if (albumsTab.classList.contains("active")) return "albums";
  if (artistsTab.classList.contains("active")) return "artists";
  if (playlistsTab.classList.contains("active")) return "playlists";
  if (aboutTab.classList.contains("active")) return "about";
  return "tracks";
}

function formatTrackCount(count: number): string {
  return t(count === 1 ? "trackSingular" : "trackPlural", { count });
}

function formatResultCount(count: number): string {
  return t(count === 1 ? "resultSingular" : "resultPlural", { count });
}

function formatAlbumCount(count: number): string {
  return t(count === 1 ? "albumSingular" : "albumPlural", { count });
}

function formatOfflineFolderCount(count: number): string {
  return t(count === 1 ? "folderOfflineSingular" : "folderOfflinePlural", { count });
}

function sameLibrary(a: Track[], b: Track[]): boolean {
  return a.length === b.length && a.every((track, index) => {
    const other = b[index];
    return other != null
      && track.id === other.id
      && track.title === other.title
      && track.artist === other.artist
      && track.album === other.album
      && track.durationSeconds === other.durationSeconds
      && track.sampleRate === other.sampleRate
      && track.bitsPerSample === other.bitsPerSample
      && track.trackNumber === other.trackNumber
      && track.discNumber === other.discNumber
      && track.addedAtMs === other.addedAtMs;
  });
}

async function initializePlaylists(): Promise<void> {
  try {
    playlists = await window.hires.getPlaylists();
    if (getCurrentView() === "playlists") renderCurrentView();
  } catch (error) {
    console.warn("No se pudieron cargar las playlists", error);
  }
}

function openPlaylistDialog(addCurrentTrack = false): void {
  setQueuePanelOpen(false);
  addSelectedTrackAfterCreate = addCurrentTrack;
  playlistName.value = "";
  if (!playlistDialog.open) playlistDialog.showModal();
  requestAnimationFrame(() => playlistName.focus());
}

function closePlaylistDialog(): void {
  if (playlistDialog.open) playlistDialog.close();
}

async function createPlaylist(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  const name = playlistName.value.trim();
  if (!name) return;
  const previousIds = new Set(playlists.map((playlist) => playlist.id));
  playlists = await window.hires.createPlaylist(name);
  const created = playlists.find((playlist) => !previousIds.has(playlist.id));
  const trackToAdd = playlistPickerTrack ?? selectedTrack;
  if (addSelectedTrackAfterCreate && trackToAdd && created) {
    playlists = await window.hires.addTrackToPlaylist(created.id, trackToAdd.id);
    playlistPicker.hidden = true;
  }
  addSelectedTrackAfterCreate = false;
  closePlaylistDialog();
  if (getCurrentView() === "playlists") renderCurrentView();
  if (!playlistPicker.hidden) renderPlaylistOptions();
}

function openPlaylistPicker(track?: Track): void {
  if (!track) return;
  setQueuePanelOpen(false);
  playlistPickerTrack = track;
  playlistPickerTitle.textContent = t("playlistAddTitle", { title: track.title });
  renderPlaylistOptions();
  playlistPicker.hidden = false;
}

function renderPlaylistOptions(): void {
  playlistOptions.replaceChildren();
  if (playlists.length === 0) {
    playlistOptions.append(createTextElement("p", "cast-empty", t("noPlaylists")));
    return;
  }
  for (const playlist of playlists) {
    const button = document.createElement("button");
    button.className = "playlist-option";
    const alreadyAdded = Boolean(playlistPickerTrack && playlist.trackIds.includes(playlistPickerTrack.id));
    button.append(
      createTextElement("strong", "", playlist.name),
      createTextElement("span", "", alreadyAdded ? t("alreadyAdded") : formatTrackCount(playlist.trackIds.length))
    );
    button.disabled = alreadyAdded;
    button.addEventListener("click", () => void addSelectedTrackToPlaylist(playlist.id));
    playlistOptions.append(button);
  }
}

async function addSelectedTrackToPlaylist(playlistId: string): Promise<void> {
  if (!playlistPickerTrack) return;
  playlists = await window.hires.addTrackToPlaylist(playlistId, playlistPickerTrack.id);
  playlistPicker.hidden = true;
  if (getCurrentView() === "playlists") renderCurrentView();
}

function showPlaylists(): void {
  setActiveTab("playlists");
  trackList.className = "playlist-grid";
  trackList.replaceChildren();

  const create = document.createElement("button");
  create.className = "playlist-create-card";
  const createIconElement = document.createElement("span");
  createIconElement.className = "playlist-create-icon";
  createIconElement.append(createIcon("plus"));
  create.append(createIconElement, createTextElement("strong", "", t("newPlaylist")));
  create.addEventListener("click", () => openPlaylistDialog(false));
  trackList.append(create);

  for (const playlist of playlists) {
    const wrapper = document.createElement("div");
    wrapper.className = "playlist-card-wrapper";
    const button = document.createElement("button");
    button.className = "playlist-card";
    const icon = playlist.artworkDataUrl
      ? createArtwork(playlist.artworkDataUrl, "playlist-card-artwork")
      : document.createElement("span");
    if (!playlist.artworkDataUrl) {
      icon.className = "playlist-card-icon";
      icon.append(createIcon("playlist"));
    }
    button.append(
      icon,
      createTextElement("strong", "", playlist.name),
      createTextElement("span", "", formatTrackCount(playlist.trackIds.length))
    );
    button.addEventListener("click", () => navigateLibrary({ kind: "playlist", id: playlist.id }));
    const menuButton = createMoreButton(t("playlistOptions", { name: playlist.name }));
    menuButton.addEventListener("click", (event) => {
      event.stopPropagation();
      openPlaylistContextMenu(playlist, menuButton);
    });
    wrapper.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      openPlaylistContextMenu(playlist, { x: event.clientX, y: event.clientY });
    });
    wrapper.append(button, menuButton);
    trackList.append(wrapper);
  }
}

function showAbout(): void {
  setActiveTab("about");
  trackList.className = "about-view";
  trackList.replaceChildren();

  const hero = document.createElement("section");
  hero.className = "about-hero";
  hero.append(
    createTextElement("span", "eyebrow", t("aboutApp")),
    createTextElement("h2", "", "Flac Cast"),
    createTextElement("p", "about-lead", t("aboutDescription")),
    createTextElement("span", "about-version", t("versionLabel", { version: appVersion || "…" }))
  );

  const credits = document.createElement("section");
  credits.className = "about-card";
  credits.append(createTextElement("h3", "", t("credits")));
  const creditList = document.createElement("div");
  creditList.className = "about-credit-list";
  creditList.append(
    createAboutCredit(t("createdBy"), "@vicemora97"),
    createAboutCredit(t("macosPackaging"), "@zebbariasn")
  );
  credits.append(creditList);

  const project = document.createElement("section");
  project.className = "about-card";
  project.append(
    createTextElement("h3", "", t("project")),
    createTextElement("p", "about-copy", t("builtWith"))
  );
  const repository = createTextElement("button", "about-link", t("openRepository")) as HTMLButtonElement;
  repository.addEventListener("click", async () => {
    repository.disabled = true;
    try {
      await window.hires.openRepository();
    } finally {
      repository.disabled = false;
    }
  });
  project.append(repository);

  const legal = document.createElement("section");
  legal.className = "about-card about-legal";
  legal.append(
    createTextElement("h3", "", t("openSource")),
    createTextElement("p", "about-copy", t("licenseSummary"))
  );
  const legalLinks = document.createElement("div");
  legalLinks.className = "about-link-row";
  legalLinks.append(
    createProjectPageButton(t("viewLicense"), "license"),
    createProjectPageButton(t("privacyPolicy"), "privacy"),
    createProjectPageButton(t("codeSigningPolicy"), "code-signing")
  );
  legal.append(legalLinks);

  const installation = document.createElement("section");
  installation.className = "about-card about-installation";
  installation.hidden = true;
  installation.append(
    createTextElement("h3", "", t("installation")),
    createTextElement("p", "about-copy", t("uninstallDescription"))
  );
  const uninstall = createTextElement("button", "about-link about-uninstall", t("uninstallApp")) as HTMLButtonElement;
  uninstall.addEventListener("click", async () => {
    uninstall.disabled = true;
    try {
      const started = await window.hires.uninstallApp();
      if (!started) uninstall.disabled = false;
    } catch (error) {
      console.warn("Could not start the Flac Cast uninstaller", error);
      uninstall.disabled = false;
    }
  });
  installation.append(uninstall);
  void window.hires.canUninstallApp().then((available) => {
    installation.hidden = !available;
  }).catch((error) => console.warn("Could not detect the Flac Cast uninstaller", error));

  const grid = document.createElement("div");
  grid.className = "about-grid";
  grid.append(credits, project, legal, installation);
  trackList.append(hero, grid);
}

function createProjectPageButton(label: string, page: "license" | "privacy" | "code-signing"): HTMLButtonElement {
  const button = createTextElement("button", "about-link about-link-secondary", label) as HTMLButtonElement;
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await window.hires.openProjectPage(page);
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

function createAboutCredit(role: string, name: string): HTMLElement {
  const credit = document.createElement("div");
  credit.className = "about-credit";
  credit.append(createTextElement("span", "", role), createTextElement("strong", "", name));
  return credit;
}

function showPlaylistDetail(playlistId: string): void {
  const playlist = playlists.find((item) => item.id === playlistId);
  if (!playlist) {
    showPlaylists();
    return;
  }
  setActiveTab("playlists");
  trackList.className = "playlist-detail";
  trackList.replaceChildren();
  const tracksById = new Map(libraryTracks.map((track) => [track.id, track]));
  const playlistTracks = playlist.trackIds.flatMap((id) => tracksById.get(id) ?? []);

  const backButton = createTextElement("button", "back-button", t("allPlaylists")) as HTMLButtonElement;
  backButton.addEventListener("click", () => navigateLibrary({ kind: "view", view: "playlists" }));
  const hero = document.createElement("div");
  hero.className = "album-hero";
  const details = document.createElement("div");
  details.className = "album-hero-copy";
  const actions = document.createElement("div");
  actions.className = "playlist-detail-actions";
  const editPlaylist = createTextElement("button", "secondary-button", t("editInformation")) as HTMLButtonElement;
  editPlaylist.addEventListener("click", () => openPlaylistEditDialog(playlist.id));
  actions.append(editPlaylist);
  details.append(
    createTextElement("span", "eyebrow", "PLAYLIST"),
    createTextElement("h2", "", playlist.name),
    createTextElement("p", "album-artist", formatTrackCount(playlistTracks.length)),
    actions
  );
  hero.append(createArtwork(playlist.artworkDataUrl ?? playlistTracks.find((track) => track.artworkUrl)?.artworkUrl, "artwork-hero"), details);

  const songs = document.createElement("div");
  songs.className = "album-songs";
  if (playlistTracks.length === 0) {
    songs.append(createTextElement("div", "empty", t("emptyPlaylist")));
  } else {
    for (const track of playlistTracks) {
      songs.append(createTrackRow(track, playlistTracks, { playlistId: playlist.id }));
    }
  }
  trackList.append(backButton, hero, songs);
}

async function deletePlaylist(id: string): Promise<void> {
  playlists = await window.hires.deletePlaylist(id);
  replaceLibraryLocation({ kind: "view", view: "playlists" });
}

async function removePlaylistTrack(playlistId: string, trackId: string): Promise<void> {
  playlists = await window.hires.removeTrackFromPlaylist(playlistId, trackId);
  replaceLibraryLocation({ kind: "playlist", id: playlistId }, window.scrollY);
}

function openPlaylistEditDialog(playlistId: string): void {
  const playlist = playlists.find((item) => item.id === playlistId);
  if (!playlist) return;
  setQueuePanelOpen(false);
  hideContextMenu();
  editingPlaylistId = playlist.id;
  editingPlaylistArtwork = playlist.artworkDataUrl;
  playlistEditName.value = playlist.name;
  renderPlaylistEditArtwork();
  if (!playlistEditDialog.open) playlistEditDialog.showModal();
  requestAnimationFrame(() => playlistEditName.focus());
}

function closePlaylistEditDialog(): void {
  editingPlaylistId = undefined;
  editingPlaylistArtwork = undefined;
  if (playlistEditDialog.open) playlistEditDialog.close();
}

async function choosePlaylistArtwork(): Promise<void> {
  const chosen = await window.hires.choosePlaylistArtwork();
  if (!chosen) return;
  editingPlaylistArtwork = chosen;
  renderPlaylistEditArtwork();
}

function renderPlaylistEditArtwork(): void {
  playlistEditArtwork.replaceChildren(
    editingPlaylistArtwork
      ? createArtwork(editingPlaylistArtwork, "artwork-edit-preview")
      : createIcon("playlist", "placeholder-icon")
  );
  playlistEditArtwork.classList.toggle("artwork-placeholder", !editingPlaylistArtwork);
  playlistArtworkRemove.disabled = !editingPlaylistArtwork;
}

async function savePlaylistEdits(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  if (!editingPlaylistId) return;
  const id = editingPlaylistId;
  playlists = await window.hires.updatePlaylist(id, {
    name: playlistEditName.value,
    artworkDataUrl: editingPlaylistArtwork ?? null
  });
  closePlaylistEditDialog();
  if (currentLibraryLocation.kind === "playlist") replaceLibraryLocation({ kind: "playlist", id }, window.scrollY);
  else replaceLibraryLocation({ kind: "view", view: "playlists" }, window.scrollY);
}

function showTracks(): void {
  setActiveTab("tracks");
  trackList.className = "tracks";
  trackList.replaceChildren();
  hideTrackIndex();
  if (libraryTracks.length === 0) {
    trackList.replaceChildren(createTextElement("div", "empty", t("noFlacFiles")));
    return;
  }

  const sortedTracks = sortTracks(libraryTracks, trackSort, trackSortDirection);
  const rowsByTrackId = new Map<string, HTMLElement>();
  sortedTracks.forEach((track) => {
    const row = createTrackRow(track, sortedTracks);
    rowsByTrackId.set(track.id, row);
    trackList.append(row);
  });
  renderTrackIndex(sortedTracks, rowsByTrackId);
}

function renderTrackIndex(tracks: Track[], rowsByTrackId: Map<string, HTMLElement>): void {
  trackIndex.replaceChildren();
  trackIndex.classList.remove("track-index-spread");
  const entries = buildTrackIndex(tracks, trackSort, trackSortDirection, getLanguage());
  trackIndex.dataset.kind = trackSort;
  const yearEntries = entries.filter((entry) => entry.children?.length);
  if (trackSort === "added" && yearEntries.length > 0 && !yearEntries.some((entry) => entry.key === expandedTrackIndexYear)) {
    expandedTrackIndexYear = yearEntries[0]!.key;
  }
  for (const entry of entries) {
    if (entry.children?.length) {
      const expanded = entry.key === expandedTrackIndexYear;
      const yearButton = document.createElement("button");
      yearButton.type = "button";
      yearButton.className = `track-index-item track-index-year${expanded ? " active" : ""}`;
      yearButton.textContent = entry.label;
      yearButton.setAttribute("aria-expanded", String(expanded));
      const label = t("showTrackIndexYear", { year: entry.label });
      yearButton.title = label;
      yearButton.setAttribute("aria-label", label);
      yearButton.addEventListener("click", () => {
        if (expandedTrackIndexYear === entry.key) return;
        expandedTrackIndexYear = entry.key;
        renderTrackIndex(tracks, rowsByTrackId);
      });
      trackIndex.append(yearButton);
      if (expanded) entry.children.forEach((month) => appendTrackIndexJump(month, rowsByTrackId, "track-index-month"));
    } else {
      appendTrackIndexJump(entry, rowsByTrackId);
    }
  }
  trackIndex.hidden = entries.length === 0;
  requestAnimationFrame(positionTrackIndex);
}

function appendTrackIndexJump(entry: TrackIndexEntry, rowsByTrackId: Map<string, HTMLElement>, className = ""): void {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `track-index-item${className ? ` ${className}` : ""}`;
  button.textContent = entry.label;
  button.disabled = !entry.trackId;
  const label = t("jumpToTrackGroup", { group: entry.label });
  button.title = label;
  button.setAttribute("aria-label", label);
  if (entry.trackId) {
    button.addEventListener("click", () => {
      rowsByTrackId.get(entry.trackId!)?.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        block: "start"
      });
    });
  }
  trackIndex.append(button);
}

function hideTrackIndex(): void {
  trackIndex.hidden = true;
  trackIndex.replaceChildren();
  trackIndex.classList.remove("track-index-spread");
}

function positionTrackIndex(): void {
  if (trackIndex.hidden) return;
  const listTop = trackList.getBoundingClientRect().top;
  const toolbarBottom = libraryToolbar.classList.contains("scroll-hidden")
    ? 8
    : libraryToolbar.getBoundingClientRect().bottom + 8;
  trackIndex.style.top = `${Math.round(Math.max(8, listTop, toolbarBottom))}px`;
  trackIndex.classList.add("track-index-spread");
  if (trackIndex.scrollHeight > trackIndex.clientHeight + 1) trackIndex.classList.remove("track-index-spread");
}

function showAlbums(): void {
  setActiveTab("albums");
  trackList.className = collectionViewMode === "list"
    ? "collection-list"
    : `album-grid grid-size-${collectionGridSize}`;
  trackList.replaceChildren();

  const albums = sortCollectionItems(groupAlbums(libraryTracks), (album) => album.title, collectionSortDirection, getLanguage());
  if (albums.length === 0) {
    trackList.replaceChildren(createTextElement("div", "empty", t("selectFolderForAlbums")));
    return;
  }

  albums.forEach((album) => {
    trackList.append(createAlbumCollectionItem(album));
  });
}

function createAlbumCollectionItem(album: Album): HTMLElement {
  if (collectionViewMode === "list") {
    const card = document.createElement("article");
    card.className = "collection-list-row";
    const open = document.createElement("button");
    open.className = "collection-list-open";
    const copy = document.createElement("span");
    copy.className = "collection-list-copy";
    copy.append(
      createTextElement("strong", "", album.title),
      createTextElement("span", "", album.artist)
    );
    const summary = summarizeCollectionTracks(album.tracks);
    const information = document.createElement("span");
    information.className = "collection-list-information";
    information.append(
      createTextElement("strong", "", `${formatTrackCount(album.tracks.length)} · ${formatLongDuration(summary.durationSeconds)}`),
      createTextElement("span", "", formatCollectionQuality(summary))
    );
    open.append(createArtwork(album.artworkUrl, "artwork-collection-list"), copy, information);
    open.addEventListener("click", () => navigateLibrary({ kind: "album", key: album.key }));
    const play = createCollectionActionButton("play", `${t("playAlbum")}: ${album.title}`);
    play.addEventListener("click", () => playAlbum(album));
    const more = createMoreButton(t("albumOptions", { title: album.title }));
    more.addEventListener("click", (event) => {
      event.stopPropagation();
      openAlbumContextMenu(album, more);
    });
    card.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      openAlbumContextMenu(album, { x: event.clientX, y: event.clientY });
    });
    card.append(open, play, more);
    return card;
  }

  const card = document.createElement("article");
  card.className = "album-card";
  const cover = document.createElement("div");
  cover.className = "album-card-cover";
  const openCover = document.createElement("button");
  openCover.className = "album-card-open album-card-cover-open";
  openCover.title = album.title;
  openCover.append(createArtwork(album.artworkUrl, "artwork-album"));
  openCover.addEventListener("click", () => navigateLibrary({ kind: "album", key: album.key }));
  const play = document.createElement("button");
  play.className = "album-card-play";
  play.title = t("playAlbum");
  play.setAttribute("aria-label", `${t("playAlbum")}: ${album.title}`);
  play.append(createIcon("play"));
  play.addEventListener("click", () => playAlbum(album));
  cover.append(openCover, play);
  const openCopy = document.createElement("button");
  openCopy.className = "album-card-open album-card-copy";
  openCopy.append(
    createTextElement("strong", "album-title", album.title),
    createTextElement("span", "album-artist", album.artist)
  );
  openCopy.addEventListener("click", () => navigateLibrary({ kind: "album", key: album.key }));
  card.append(cover, openCopy);
  card.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    openAlbumContextMenu(album, { x: event.clientX, y: event.clientY });
  });
  return card;
}

function showAlbumDetail(album: Album): void {
  setActiveTab("albums");
  trackList.className = "album-detail";
  trackList.replaceChildren();

  const backButton = createTextElement("button", "back-button", t("allAlbums")) as HTMLButtonElement;
  backButton.addEventListener("click", () => navigateLibrary({ kind: "view", view: "albums" }));

  const hero = document.createElement("div");
  hero.className = "album-hero";
  const details = document.createElement("div");
  details.className = "album-hero-copy";
  const actions = document.createElement("div");
  actions.className = "album-detail-actions";
  const play = document.createElement("button");
  play.className = "primary-button album-play-action";
  play.append(createIcon("play"), document.createTextNode(t("playAlbum")));
  play.addEventListener("click", () => playAlbum(album));
  actions.append(play);
  details.append(
    createTextElement("span", "eyebrow", t("album")),
    createTextElement("h2", "", album.title),
    createTextElement("p", "album-artist", `${album.artist} · ${formatTrackCount(album.tracks.length)}`),
    actions
  );
  hero.append(createArtwork(album.artworkUrl, "artwork-hero"), details);
  hero.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    openAlbumContextMenu(album, { x: event.clientX, y: event.clientY });
  });

  const songs = document.createElement("div");
  songs.className = "album-songs";
  album.tracks.forEach((track, index) => {
    songs.append(createTrackRow(track, album.tracks, {
      albumTrack: true,
      trackNumber: track.trackNumber ?? index + 1,
      includeAlbum: false
    }));
  });

  trackList.append(backButton, hero, songs);
}

function playAlbum(album: Album): void {
  const firstTrack = album.tracks[0];
  if (!firstTrack) return;
  void playTrack(firstTrack, album.tracks);
}

function showArtists(): void {
  setActiveTab("artists");
  trackList.className = collectionViewMode === "list"
    ? "collection-list"
    : `artist-grid grid-size-${collectionGridSize}`;
  trackList.replaceChildren();

  const artists = sortCollectionItems(groupArtists(libraryTracks), (artist) => artist.name, collectionSortDirection, getLanguage());
  if (artists.length === 0) {
    trackList.replaceChildren(createTextElement("div", "empty", t("selectFolderForArtists")));
    return;
  }

  artists.forEach((artist) => {
    trackList.append(createArtistCollectionItem(artist));
  });
}

function createArtistCollectionItem(artist: Artist): HTMLElement {
  if (collectionViewMode === "list") {
    const row = document.createElement("article");
    row.className = "collection-list-row";
    const open = document.createElement("button");
    open.className = "collection-list-open";
    const copy = document.createElement("span");
    copy.className = "collection-list-copy";
    copy.append(
      createTextElement("strong", "", artist.name),
      createTextElement("span", "", `${formatAlbumCount(artist.albums.length)} · ${formatTrackCount(artist.tracks.length)}`)
    );
    const summary = summarizeCollectionTracks(artist.tracks);
    const information = document.createElement("span");
    information.className = "collection-list-information";
    information.append(
      createTextElement("strong", "", formatLongDuration(summary.durationSeconds)),
      createTextElement("span", "", formatCollectionQuality(summary))
    );
    open.append(createArtwork(artist.artworkUrl, "artwork-collection-list artwork-collection-artist"), copy, information);
    open.addEventListener("click", () => navigateLibrary({ kind: "artist", name: artist.name }));
    const play = createCollectionActionButton("play", `${t("playArtist")}: ${artist.name}`);
    play.addEventListener("click", () => playArtist(artist));
    const more = createMoreButton(t("artistOptions", { name: artist.name }));
    more.addEventListener("click", (event) => {
      event.stopPropagation();
      openArtistContextMenu(artist, more);
    });
    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      openArtistContextMenu(artist, { x: event.clientX, y: event.clientY });
    });
    row.append(open, play, more);
    return row;
  }

  const button = document.createElement("button");
  button.className = "artist-card";
  button.append(
    createArtwork(artist.artworkUrl, "artwork-artist"),
    createTextElement("strong", "artist-title", artist.name),
    createTextElement("span", "artist-summary", `${formatAlbumCount(artist.albums.length)} · ${formatTrackCount(artist.tracks.length)}`)
  );
  button.addEventListener("click", () => navigateLibrary({ kind: "artist", name: artist.name }));
  button.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    openArtistContextMenu(artist, { x: event.clientX, y: event.clientY });
  });
  return button;
}

function createCollectionActionButton(icon: IconName, label: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "collection-list-action";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.append(createIcon(icon));
  return button;
}

function playArtist(artist: Artist): void {
  const firstTrack = artist.tracks[0];
  if (!firstTrack) return;
  void playTrack(firstTrack, artist.tracks);
}

function showArtistDetail(artist: Artist): void {
  setActiveTab("artists");
  trackList.className = "artist-detail";
  trackList.replaceChildren();

  const backButton = createTextElement("button", "back-button", t("allArtists")) as HTMLButtonElement;
  backButton.addEventListener("click", () => navigateLibrary({ kind: "view", view: "artists" }));

  const hero = document.createElement("div");
  hero.className = "album-hero";
  const details = document.createElement("div");
  details.className = "album-hero-copy";
  const actions = document.createElement("div");
  actions.className = "album-detail-actions";
  const play = document.createElement("button");
  play.className = "primary-button album-play-action";
  play.append(createIcon("play"), document.createTextNode(t("playArtist")));
  play.addEventListener("click", () => playArtist(artist));
  actions.append(play);
  details.append(
    createTextElement("span", "eyebrow", t("artist")),
    createTextElement("h2", "", artist.name),
    createTextElement("p", "album-artist", `${formatAlbumCount(artist.albums.length)} · ${formatTrackCount(artist.tracks.length)}`),
    actions
  );
  hero.append(createArtwork(artist.artworkUrl, "artwork-hero artwork-artist-hero"), details);
  hero.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    openArtistContextMenu(artist, { x: event.clientX, y: event.clientY });
  });

  const albumsHeading = createTextElement("h3", "section-title", t("albums"));
  const albumGrid = document.createElement("div");
  albumGrid.className = "album-grid compact-albums";
  artist.albums.forEach((album) => {
    const button = document.createElement("button");
    button.className = "album-card";
    button.append(
      createArtwork(album.artworkUrl, "artwork-album"),
      createTextElement("strong", "album-title", album.title),
      createTextElement("span", "album-artist", formatTrackCount(album.tracks.length))
    );
    button.addEventListener("click", () => navigateLibrary({ kind: "album", key: album.key }));
    button.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      openAlbumContextMenu(album, { x: event.clientX, y: event.clientY });
    });
    albumGrid.append(button);
  });

  const tracksHeading = createTextElement("h3", "section-title", t("songs"));
  const songs = document.createElement("div");
  songs.className = "album-songs";
  artist.tracks.forEach((track) => {
    songs.append(createTrackRow(track, artist.tracks));
  });

  trackList.append(backButton, hero, albumsHeading, albumGrid, tracksHeading, songs);
}

type TrackRowOptions = {
  albumTrack?: boolean;
  trackNumber?: number;
  includeAlbum?: boolean;
  playlistId?: string;
};

type ContextMenuItem = {
  label: string;
  icon: IconName;
  action: () => void;
  danger?: boolean;
  divider?: boolean;
};

function createTrackRow(track: Track, context: Track[], options: TrackRowOptions = {}): HTMLElement {
  const row = document.createElement("div");
  row.className = "track-row";
  row.dataset.trackId = track.id;
  const play = document.createElement("button");
  play.className = options.albumTrack ? "track album-track" : "track";
  play.append(
    createPlayingEqualizer(),
    options.albumTrack
      ? createTextElement("span", "number", String(options.trackNumber ?? track.trackNumber ?? 1).padStart(2, "0"))
      : createArtwork(track.artworkUrl, "artwork-track"),
    createTrackDescription(track, options.includeAlbum ?? true),
    createTextElement("span", "quality", formatQuality(track)),
    createTextElement("span", "duration", formatDuration(track.durationSeconds))
  );
  play.addEventListener("click", () => void playTrack(track, context));

  const more = createMoreButton(t("trackOptions", { title: track.title }));
  more.addEventListener("click", (event) => {
    event.stopPropagation();
    openTrackContextMenu(track, more, options.playlistId);
  });
  row.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    openTrackContextMenu(track, { x: event.clientX, y: event.clientY }, options.playlistId);
  });
  row.append(play, more);
  applyTrackPlaybackState(row, track.id);
  return row;
}

function createPlayingEqualizer(): HTMLElement {
  const equalizer = document.createElement("span");
  equalizer.className = "playing-equalizer";
  equalizer.setAttribute("aria-hidden", "true");
  equalizer.append(document.createElement("i"), document.createElement("i"), document.createElement("i"));
  return equalizer;
}

function renderTrackPlaybackState(): void {
  document.querySelectorAll<HTMLElement>(".track-row[data-track-id]").forEach((row) => {
    applyTrackPlaybackState(row, row.dataset.trackId);
  });
}

function applyTrackPlaybackState(row: HTMLElement, trackId: string | undefined): void {
  const current = Boolean(trackId && selectedTrack?.id === trackId);
  const playing = current && (currentCastState.connected
    ? currentCastState.playerState === "PLAYING"
    : !player.paused && !player.ended);
  row.classList.toggle("current-track", current);
  row.classList.toggle("track-playing", playing);
}

function createMoreButton(label: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.className = "more-button";
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.append(createIcon("more"));
  return button;
}

function openAlbumContextMenu(album: Album, anchor: HTMLElement | { x: number; y: number }): void {
  const artists = summarizeCollectionTracks(album.tracks).artists;
  const items: ContextMenuItem[] = [
    { label: t("playAlbum"), icon: "play", action: () => playAlbum(album) },
    { label: t("openFileLocation"), icon: "folder", action: () => void revealTrackFile(album.tracks[0]!) },
    { label: t("albumMetadata"), icon: "info", action: () => openAlbumMetadata(album) },
    { label: t("searchAlbumGoogle"), icon: "search", divider: true, action: () => void openGoogleSearch(`"${album.title}" ${album.artist}`) }
  ];
  for (const artist of artists) {
    items.push({
      label: t("searchArtistGoogle", { artist }),
      icon: "artist",
      action: () => void openGoogleSearch(artist)
    });
  }
  showContextMenu(items, anchor);
}

function openArtistContextMenu(artist: Artist, anchor: HTMLElement | { x: number; y: number }): void {
  showContextMenu([
    { label: t("playArtist"), icon: "play", action: () => playArtist(artist) },
    { label: t("searchArtistGoogle", { artist: artist.name }), icon: "search", divider: true, action: () => void openGoogleSearch(artist.name) }
  ], anchor);
}

async function openGoogleSearch(query: string): Promise<void> {
  try {
    await window.hires.searchGoogle(query);
  } catch (error) {
    folderLabel.textContent = t("googleSearchFailed", { error: formatErrorMessage(error) });
  }
}

function openAlbumMetadata(album: Album): void {
  const summary = summarizeCollectionTracks(album.tracks);
  metadataTitle.textContent = album.title;
  metadataSubtitle.textContent = album.artist;
  metadataBody.replaceChildren();
  const rows: Array<[string, string]> = [
    [t("metadataAlbumArtist"), album.artist],
    [t("metadataArtists"), summary.artists.join(", ") || t("unknownArtist")],
    [t("metadataTracks"), formatTrackCount(album.tracks.length)],
    [t("metadataDuration"), formatLongDuration(summary.durationSeconds)],
    [t("metadataFormats"), summary.formats.join(", ") || "—"],
    [t("metadataBitDepths"), summary.bitsPerSample.length ? summary.bitsPerSample.map((bits) => `${bits}-bit`).join(", ") : "—"],
    [t("metadataSampleRates"), summary.sampleRates.length ? summary.sampleRates.map(formatSampleRate).join(", ") : "—"],
    [t("metadataDiscs"), String(Math.max(1, summary.discCount))]
  ];
  for (const [label, value] of rows) {
    metadataBody.append(createTextElement("dt", "", label), createTextElement("dd", "", value));
  }
  metadataDialog.showModal();
}

function openTrackContextMenu(track: Track, anchor: HTMLElement | { x: number; y: number }, playlistId?: string): void {
  const items: ContextMenuItem[] = [
    { label: t("playNow"), icon: "play", action: () => void playTrack(track, playbackContext.some((item) => item.id === track.id) ? playbackContext : libraryTracks) },
    { label: t("addToQueue"), icon: "queue", action: () => void enqueueTrack(track) },
    { label: t("addToAPlaylist"), icon: "playlist", action: () => openPlaylistPicker(track) },
    { label: t("viewArtist"), icon: "artist", divider: true, action: () => navigateToTrackArtist(track) },
    { label: t("viewAlbum"), icon: "album", action: () => navigateToTrackAlbum(track) },
    { label: t("openFileLocation"), icon: "folder", divider: true, action: () => void revealTrackFile(track) }
  ];
  if (playlistId) {
    items.push({
      label: t("removeFromPlaylist"),
      icon: "trash",
      danger: true,
      action: () => void removePlaylistTrack(playlistId, track.id)
    });
  }
  items.push({
    label: t("deleteFile"),
    icon: "trash",
    danger: true,
    divider: true,
    action: () => void deleteTrackFile(track)
  });
  showContextMenu(items, anchor);
}

function navigateToTrackArtist(track: Track): void {
  const artist = groupArtists(libraryTracks).find((item) => item.tracks.some((candidate) => candidate.id === track.id));
  if (artist) navigateLibrary({ kind: "artist", name: artist.name });
}

function navigateToTrackAlbum(track: Track): void {
  const album = groupAlbums(libraryTracks).find((item) => item.tracks.some((candidate) => candidate.id === track.id));
  if (album) navigateLibrary({ kind: "album", key: album.key });
}

async function revealTrackFile(track: Track): Promise<void> {
  try {
    await window.hires.revealTrack(track.localUrl);
  } catch (error) {
    folderLabel.textContent = t("revealFailed", { error: formatErrorMessage(error) });
  }
}

async function deleteTrackFile(track: Track): Promise<void> {
  try {
    const result = await window.hires.trashTrack(track.localUrl, track.title, track.id);
    if (!result) return;

    if (selectedTrack?.id === track.id) await playNext();
    removeTrackFromPlayback(track.id);
    if (selectedTrack?.id === track.id) await clearDeletedCurrentTrack();
    updateLibraryState(result);
    try {
      playlists = await window.hires.getPlaylists();
    } catch (error) {
      console.warn("El archivo se eliminó, pero no se pudieron recargar las playlists", error);
    }
    if (searchQuery) showSearchResults();
    else renderCurrentView();
    updateQueueButtons();
    savePlaybackSession();
  } catch (error) {
    folderLabel.textContent = t("deleteFailed", { error: formatErrorMessage(error) });
  }
}

function removeTrackFromPlayback(trackId: string): void {
  const scheduledAnchorId = playbackQueue[queueIndex]?.id;
  playbackContext = playbackContext.filter((track) => track.id !== trackId);
  playbackQueue = playbackQueue.filter((track) => track.id !== trackId);
  manualQueue = manualQueue.filter((track) => track.id !== trackId);
  playbackHistory = playbackHistory.filter((entry) => entry.track.id !== trackId);

  const selectedScheduledIndex = currentPlaybackSource === "scheduled" && selectedTrack
    ? playbackQueue.findIndex((track) => track.id === selectedTrack!.id)
    : -1;
  if (selectedScheduledIndex >= 0) queueIndex = selectedScheduledIndex;
  else if (scheduledAnchorId) {
    const anchorIndex = playbackQueue.findIndex((track) => track.id === scheduledAnchorId);
    queueIndex = anchorIndex >= 0 ? anchorIndex : Math.min(queueIndex, playbackQueue.length - 1);
  } else {
    queueIndex = Math.min(queueIndex, playbackQueue.length - 1);
  }
}

async function clearDeletedCurrentTrack(): Promise<void> {
  player.pause();
  player.removeAttribute("src");
  delete player.dataset.trackId;
  player.load();
  if (currentCastState.connected) {
    try {
      markCastPlaybackIntent("pause", "deleted-current-track");
      currentCastState = await window.hires.castCommand("pause", "deleted-current-track");
    } catch (error) {
      console.warn("No se pudo pausar Chromecast después de eliminar la pista", error);
    }
  }
  selectedTrack = undefined;
  renderTrackPlaybackState();
  lyricsRequest += 1;
  currentLyrics = undefined;
  lyricsViewState = "idle";
  activeLyricsLine = -1;
  setLyricsPanelOpen(false);
  lyricsButton.disabled = true;
  lyricsButton.title = t("noTrackSelected");
  lyricsLines.replaceChildren();
  nowTitle.textContent = t("noTrackSelected");
  setNowPlayingArtist();
  renderPlaybackQuality();
  replaceArtwork(nowArtwork);
  nowPlaylistButton.disabled = true;
  void applyPlayerAccent();
  renderLocalTransport();
  renderCastState();
  updateTaskbarControls();
}

function formatErrorMessage(error: unknown): string {
  const raw = (error instanceof Error ? error.message : String(error))
    .replace(/^Error invoking remote method '[^']+': Error: /, "");
  const knownErrors: Array<[string, string]> = [
    ["El dispositivo ya no está disponible. Actualiza la búsqueda.", "The device is no longer available. Refresh the device list."],
    ["Tiempo de conexión agotado", "Connection timed out"],
    ["Chromecast no entregó una sesión multimedia", "Chromecast did not provide a media session"],
    ["Chromecast no inició el receptor multimedia", "Chromecast did not start the media receiver"],
    ["No hay una dirección de red local disponible para esta pista", "No local network address is available for this track"],
    ["La barra rechazó tanto el FLAC preparado como el WAV PCM lossless", "The receiver rejected both the prepared FLAC and the lossless WAV PCM fallback"],
    ["El receptor rechazó tanto el audio original como el WAV PCM lossless", "The receiver rejected both the original audio and the lossless WAV fallback"],
    ["No hay una sesión Chromecast activa", "There is no active Chromecast session"],
    ["Chromecast no respondió al consultar el volumen", "Chromecast did not respond to the volume request"],
    ["La barra cerró la sesión Cast. Vuelve a conectarla para continuar.", "The receiver closed the Cast session. Reconnect it to continue."],
    ["La pista ya no pertenece a una biblioteca registrada", "The track no longer belongs to a registered library"],
    ["FFmpeg no está disponible para la conversión lossless", "FFmpeg is not available for lossless conversion"]
  ];
  const match = knownErrors.find(([spanish, english]) => raw.includes(getLanguage() === "en" ? spanish : english));
  if (!match) return raw;
  return raw.replace(getLanguage() === "en" ? match[0] : match[1], getLanguage() === "en" ? match[1] : match[0]);
}

function openPlaylistContextMenu(playlist: Playlist, anchor: HTMLElement | { x: number; y: number }): void {
  showContextMenu([
    { label: t("editPlaylistInformation"), icon: "edit", action: () => openPlaylistEditDialog(playlist.id) },
    { label: t("deletePlaylist"), icon: "trash", danger: true, divider: true, action: () => void deletePlaylist(playlist.id) }
  ], anchor);
}

function showContextMenu(items: ContextMenuItem[], anchor: HTMLElement | { x: number; y: number }): void {
  contextMenu.replaceChildren();
  for (const item of items) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `context-menu-item${item.danger ? " danger" : ""}${item.divider ? " divider" : ""}`;
    button.setAttribute("role", "menuitem");
    button.append(createIcon(item.icon), createTextElement("span", "", item.label));
    button.addEventListener("click", () => {
      hideContextMenu();
      item.action();
    });
    contextMenu.append(button);
  }
  contextMenu.hidden = false;
  const point = anchor instanceof HTMLElement
    ? (() => { const rect = anchor.getBoundingClientRect(); return { x: rect.right, y: rect.bottom + 5 }; })()
    : anchor;
  const bounds = contextMenu.getBoundingClientRect();
  const left = Math.max(8, Math.min(point.x - (anchor instanceof HTMLElement ? bounds.width : 0), window.innerWidth - bounds.width - 8));
  const top = Math.max(8, Math.min(point.y, window.innerHeight - bounds.height - 8));
  contextMenu.style.left = `${left}px`;
  contextMenu.style.top = `${top}px`;
}

function hideContextMenu(): void {
  contextMenu.hidden = true;
}

async function enqueueTrack(track: Track): Promise<void> {
  manualQueue.push(track);
  setQueuePanelOpen(true);
  updateQueueButtons();
  if (!selectedTrack) await playNext();
}

function renderQueue(): void {
  queueItems.replaceChildren();
  const scheduledStart = Math.max(0, queueIndex + 1);
  const scheduled = playbackQueue.slice(scheduledStart);
  const upcomingCount = manualQueue.length + scheduled.length;
  queueCount.textContent = String(manualQueue.length);
  queueCount.hidden = manualQueue.length === 0;
  queuePanelButton.classList.toggle("has-manual-queue", manualQueue.length > 0);
  queuePanelButton.classList.toggle("active", !queuePanel.hidden);
  queuePanelButton.setAttribute("aria-expanded", String(!queuePanel.hidden));
  queueClear.disabled = manualQueue.length === 0;

  if (selectedTrack) {
    queueItems.append(createTextElement("span", "queue-section-label", t("playing")));
    queueItems.append(createQueueItem(selectedTrack, "current", -1));
  }

  if (manualQueue.length > 0) {
    queueItems.append(createTextElement("span", "queue-section-label manual", `${t("addedQueue")} · FIFO`));
    manualQueue.forEach((track, index) => queueItems.append(createQueueItem(track, "manual", index)));
  }

  if (scheduled.length > 0) {
    queueItems.append(createTextElement("span", "queue-section-label", t("scheduledQueue")));
    scheduled.forEach((track, offset) => queueItems.append(createQueueItem(track, "scheduled", scheduledStart + offset)));
  }

  if (!selectedTrack && upcomingCount === 0) {
    queueItems.append(createTextElement("p", "cast-empty", t("noMoreQueue")));
  } else if (upcomingCount === 0) {
    queueItems.append(createTextElement("p", "cast-empty", t("nothingAfterCurrent")));
  }
}

function setQueuePanelOpen(open: boolean): void {
  queuePanel.hidden = !open;
  queuePanelButton.classList.toggle("active", open);
  queuePanelButton.setAttribute("aria-expanded", String(open));
  if (open) renderQueue();
}

function createQueueItem(track: Track, source: "current" | PlaybackSource, index: number): HTMLElement {
  const current = source === "current";
  const row = document.createElement("div");
  row.className = `queue-item${current ? " current" : ""}${source === "manual" ? " manual" : ""}`;
  const play = document.createElement("button");
  play.className = "queue-item-play";
  play.disabled = current;
  play.append(
    createArtwork(track.artworkUrl, "queue-artwork"),
    createTrackDescription(track, false)
  );
  play.addEventListener("click", () => {
    if (source === "current") return;
    playbackHistory = [];
    if (source === "manual") manualQueue.splice(index, 1);
    else queueIndex = index;
    void playTrack(track, playbackContext, true, source);
  });
  row.append(play);
  if (!current) {
    const remove = document.createElement("button");
    remove.className = "queue-item-remove";
    remove.title = t("removeFromQueue");
    remove.setAttribute("aria-label", t("removeTrackFromQueue", { title: track.title }));
    remove.append(createIcon("x"));
    remove.addEventListener("click", () => {
      if (source === "manual") manualQueue.splice(index, 1);
      else playbackQueue.splice(index, 1);
      updateQueueButtons();
    });
    row.append(remove);
  }
  return row;
}

function clearUpcomingQueue(): void {
  manualQueue = [];
  updateQueueButtons();
}

async function playTrack(track: Track, context?: Track[], preserveQueue = false, source: PlaybackSource = "scheduled"): Promise<void> {
  if (trackChangeInProgress) {
    tracePlayback("play-track-ignored", { requestedTrackId: track.id, selectedTrackId: selectedTrack?.id });
    return;
  }
  trackChangeInProgress = true;
  pendingCastSeek = undefined;
  try {
    if (!preserveQueue) {
      setPlaybackContext(track, context ?? libraryTracks);
      playbackHistory = [];
      currentPlaybackSource = "scheduled";
    } else {
      currentPlaybackSource = source;
    }
    tracePlayback("play-track", {
      previousTrackId: selectedTrack?.id,
      trackId: track.id,
      source: currentPlaybackSource,
      queueIndex,
      manualTrackIds: manualQueue.map((item) => item.id),
      scheduledNextTrackId: playbackQueue[queueIndex + 1]?.id,
      castConnected: currentCastState.connected
    });
    selectedTrack = track;
    renderTrackPlaybackState();
    prepareLyricsForTrack(track);
    autoAdvancedTrackId = undefined;
    castPlaybackObservedTrackId = undefined;
    updateQueueButtons();
    nowTitle.textContent = track.title;
    setNowPlayingArtist(displayArtist(track.artist));
    renderPlaybackQuality(track);
    replaceArtwork(nowArtwork, track.artworkUrl);
    nowPlaylistButton.disabled = false;
    void applyPlayerAccent(track.artworkUrl);
    if (currentCastState.connected) {
      player.pause();
      if (!track.castUrl) {
        showCastError(new Error(t("noLanAddress")));
        return;
      }
      try {
        const intentGeneration = markCastPlaybackIntent("play", "track-change");
        castStatus.textContent = t("sendingTrack", { title: track.title });
        const state = await castCurrentQueue(0);
        if (!await adoptCastAutoplayResult(state, intentGeneration, "track-change")) return;
        renderDeliveryQuality(track);
        renderCastState();
      } catch (error) {
        showCastError(error);
      }
      return;
    }

    markCastPlaybackIntent(undefined, "local-track");
    await playLocalTrack(track);
  } finally {
    trackChangeInProgress = false;
    // Queue edits made while Cast was loading the current track are rendered
    // immediately, but their receiver sync is deliberately deferred above.
    // Re-run the queue update once the transition is stable so manually added
    // FIFO items cannot be skipped in favor of the old scheduled Cast queue.
    updateQueueButtons();
  }
}

function buildCastQueuePlan(): { tracks: CastTrack[]; currentIndex: number } {
  if (!selectedTrack) return { tracks: [], currentIndex: 0 };
  let scheduled = playbackQueue.slice(Math.max(0, queueIndex + 1));
  if (repeatMode === "context") {
    const anchor = currentPlaybackSource === "manual" ? playbackQueue[queueIndex] : selectedTrack;
    if (anchor) {
      const anchorIndex = Math.max(0, playbackQueue.findIndex((track) => track.id === anchor.id));
      scheduled = [
        ...playbackQueue.slice(anchorIndex + 1),
        ...playbackQueue.slice(0, anchorIndex + (currentPlaybackSource === "manual" ? 1 : 0))
      ];
    }
  }
  // History exists only to support Previous on the receiver. Never send an
  // historical copy of the current or a future item: duplicate track IDs make
  // a later status frame ambiguous and can move an already-played song back
  // into the upcoming queue.
  const previous = repeatMode === "context"
    ? []
    : distinctCastHistory(
      playbackHistory.map((entry) => entry.track),
      [selectedTrack, ...manualQueue, ...scheduled]
    );
  const contextOrder = new Map(playbackContext.map((track, index) => [track.id, index]));
  const annotate = (track: Track, group: NonNullable<CastTrack["castQueueGroup"]>, fallbackOrder: number): CastTrack => ({
    ...track,
    castQueueGroup: group,
    castQueueOrder: contextOrder.get(track.id) ?? fallbackOrder
  });
  const annotatedPrevious = previous.map((track, index) => annotate(track, "history", -previous.length + index));
  const annotatedCurrent = annotate(selectedTrack, "current", contextOrder.get(selectedTrack.id) ?? 0);
  const upcoming: CastTrack[] = [
    ...manualQueue.map((track, index) => annotate(track, "manual", index)),
    ...scheduled.map((track, index) => annotate(track, "scheduled", contextOrder.get(track.id) ?? playbackContext.length + index))
  ];
  const available = Math.max(0, 40 - previous.length - 1);
  return {
    tracks: [...annotatedPrevious, annotatedCurrent, ...upcoming.slice(0, available)],
    currentIndex: previous.length
  };
}

function castQueueSignature(): string {
  const plan = buildCastQueuePlan();
  return `${currentCastState.deviceId ?? "cast"}:${repeatMode}:${shuffleEnabled}:${plan.currentIndex}:${plan.tracks.map((track) => track.id).join("|")}`;
}

async function castCurrentQueue(startTimeSeconds = 0): Promise<CastState> {
  const plan = buildCastQueuePlan();
  if (plan.tracks.length === 0) throw new Error("The playback queue is empty");
  tracePlayback("cast-current-queue", {
    selectedTrackId: selectedTrack?.id,
    currentIndex: plan.currentIndex,
    trackIds: plan.tracks.map((track) => track.id),
    startTimeSeconds
  });
  const signature = castQueueSignature();
  lastCastQueueSignature = signature;
  castQueueLoadsInFlight += 1;
  castQueueLoadRevision += 1;
  try {
    return await window.hires.castQueue({
      tracks: plan.tracks,
      currentIndex: plan.currentIndex,
      startTimeSeconds,
      repeatMode: repeatMode === "track" ? "single" : repeatMode === "context" ? "all" : "off",
      shuffle: shuffleEnabled
    });
  } catch (error) {
    if (lastCastQueueSignature === signature) lastCastQueueSignature = "";
    throw error;
  } finally {
    castQueueLoadsInFlight -= 1;
    castQueueLoadRevision += 1;
  }
}

function scheduleCastQueueSync(): void {
  if (castQueueSyncTimer) clearTimeout(castQueueSyncTimer);
  castQueueSyncTimer = undefined;
  if (trackChangeInProgress || !currentCastState.connected || !selectedTrack || currentCastState.deliveryPhase !== "playing"
    || currentCastState.queueActive === false
    || (currentCastState.playerState !== "PLAYING" && currentCastState.playerState !== "PAUSED")) return;
  const signature = castQueueSignature();
  if (signature === lastCastQueueSignature) return;
  const generation = castSessionGeneration;
  castQueueSyncTimer = setTimeout(() => {
    castQueueSyncTimer = undefined;
    if (generation !== castSessionGeneration) return;
    const plan = buildCastQueuePlan();
    lastCastQueueSignature = signature;
    void window.hires.updateCastQueue({
      tracks: plan.tracks,
      currentIndex: plan.currentIndex,
      repeatMode: repeatMode === "track" ? "single" : repeatMode === "context" ? "all" : "off",
      shuffle: shuffleEnabled
    }).then((state) => {
      if (generation !== castSessionGeneration) return;
      currentCastState = state;
      renderCastState();
    }).catch((error) => {
      if (lastCastQueueSignature === signature) lastCastQueueSignature = "";
      console.warn("Could not synchronize the Cast queue", error);
    });
  }, 250);
}

function adoptRemoteCastTrack(trackId: string | undefined): void {
  if (!trackId || selectedTrack?.id === trackId) return;
  cancelCastQueueAdvanceWatchdog();
  const track = libraryTrackById.get(trackId);
  if (!track) return;
  tracePlayback("adopt-remote-track", {
    previousTrackId: selectedTrack?.id,
    trackId,
    queueIndex,
    manualTrackIds: manualQueue.map((item) => item.id)
  });
  if (selectedTrack) rememberCurrentForPrevious();
  const manualIndex = manualQueue.findIndex((item) => item.id === trackId);
  if (manualIndex >= 0) {
    manualQueue.splice(0, manualIndex + 1);
    currentPlaybackSource = "manual";
  } else {
    const scheduledIndex = playbackQueue.findIndex((item) => item.id === trackId);
    if (scheduledIndex >= 0) {
      queueIndex = scheduledIndex;
      currentPlaybackSource = "scheduled";
    }
  }
  selectedTrack = track;
  autoAdvancedTrackId = undefined;
  // A MEDIA_STATUS frame can contain the new queue item's ID while still
  // carrying terminal timing from the previous item. Require a fresh PLAYING
  // observation before this track is ever allowed to trigger auto-advance.
  castPlaybackObservedTrackId = undefined;
  nowTitle.textContent = track.title;
  setNowPlayingArtist(displayArtist(track.artist));
  replaceArtwork(nowArtwork, track.artworkUrl);
  nowPlaylistButton.disabled = false;
  prepareLyricsForTrack(track);
  renderPlaybackQuality(track);
  renderTrackPlaybackState();
  void applyPlayerAccent(track.artworkUrl);
  // Receiver-side transitions change the rolling window. Rebuild only the
  // future items in place so long contexts keep advancing and temporary
  // manual entries do not become part of a repeated list.
  lastCastQueueSignature = "";
  updateQueueButtons();
}

function adoptRemoteCastQueueModes(state: CastState): void {
  if (!state.connected || !state.customReceiver || castQueueModeSyncCount > 0 || trackChangeInProgress) return;
  if (state.playerState !== "PLAYING" && state.playerState !== "PAUSED" && state.playerState !== "BUFFERING") return;

  const remoteRepeat: RepeatMode | undefined = state.repeatMode === "single"
    ? "track"
    : state.repeatMode === "all"
      ? "context"
      : state.repeatMode === "off"
        ? "off"
        : undefined;
  let changed = false;
  if (typeof state.shuffle === "boolean" && shuffleEnabled !== state.shuffle) {
    shuffleEnabled = state.shuffle;
    changed = true;
  }
  if (remoteRepeat && repeatMode !== remoteRepeat) {
    repeatMode = remoteRepeat;
    changed = true;
  }
  if (adoptRemoteCastQueueOrder(state.queueItems)) changed = true;
  if (!changed) return;

  lastCastQueueSignature = castQueueSignature();
  renderShuffleAndRepeatLabels();
  updateQueueButtons();
  savePlaybackSession();
}

function adoptRemoteCastQueueOrder(items: CastState["queueItems"]): boolean {
  if (!selectedTrack || !items || items.length === 0) return false;
  const currentPosition = castQueueCurrentIndex(items, selectedTrack.id);
  // The stored queue can belong to a previous rolling window when a compact
  // status frame omits items. Do not reorder from an unrelated stale window.
  if (currentPosition < 0) return false;
  const afterCurrent = items.slice(currentPosition + 1);
  const remoteScheduledIds = afterCurrent
    .filter((item) => item.group === "scheduled")
    .map((item) => item.trackId);
  if (remoteScheduledIds.length === 0) return false;

  const takeInRemoteOrder = (pool: Track[]): { ordered: Track[]; remaining: Track[] } => {
    const remaining = [...pool];
    const ordered: Track[] = [];
    for (const trackId of remoteScheduledIds) {
      const index = remaining.findIndex((track) => track.id === trackId);
      if (index >= 0) ordered.push(...remaining.splice(index, 1));
    }
    return { ordered, remaining };
  };

  if (currentPlaybackSource === "scheduled") {
    const nextQueue = reconcileCastScheduledFuture(playbackQueue, queueIndex, remoteScheduledIds);
    const changed = nextQueue.some((track, index) => playbackQueue[index]?.id !== track.id)
      || nextQueue.length !== playbackQueue.length;
    if (changed) playbackQueue = nextQueue;
    return changed;
  }

  const futureStart = Math.max(0, queueIndex + 1);
  const prefix = playbackQueue.slice(0, futureStart);
  const { ordered, remaining } = takeInRemoteOrder(playbackQueue.slice(futureStart));
  const nextQueue = [...prefix, ...ordered, ...remaining];
  const changed = nextQueue.some((track, index) => playbackQueue[index]?.id !== track.id)
    || nextQueue.length !== playbackQueue.length;
  if (changed) playbackQueue = nextQueue;
  return changed;
}

async function refreshCastDevices(): Promise<number> {
  castDeviceRefreshInFlight ??= window.hires.getCastDevices()
    .then((devices) => {
      renderCastDevices(devices);
      return devices.length;
    })
    .catch((error) => {
      showCastError(error);
      return 0;
    })
    .finally(() => { castDeviceRefreshInFlight = undefined; });
  return castDeviceRefreshInFlight;
}

function startCastDiscoveryBurst(): void {
  const generation = ++castDiscoveryGeneration;
  void (async () => {
    const delays = [0, 350, 750, 1_400];
    for (const delay of delays) {
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
      if (generation !== castDiscoveryGeneration || castPanel.hidden || currentCastState.connected) return;
      lastDeviceRefreshAt = Date.now();
      if (await refreshCastDevices() > 0) return;
    }
  })();
}

async function refreshCastState(render = true): Promise<void> {
  try {
    const refreshVolume = render && Date.now() - lastCastVolumeRefreshAt >= 5_000;
    const previousCastState = currentCastState;
    const loadRevision = castQueueLoadRevision;
    const state = await window.hires.getCastState(refreshVolume);
    if (refreshVolume) lastCastVolumeRefreshAt = Date.now();
    if (loadRevision !== castQueueLoadRevision) return;
    if (castQueueLoadsInFlight > 0) {
      // The load may still fall back to the requested track. Don't adopt a
      // skipped item or start parallel recovery using a transient status.
      if (render && state.connected && state.playerState === "BUFFERING"
        && state.currentTrackId === selectedTrack?.id) {
        currentCastState = state;
        renderCastState();
      }
      return;
    }
    currentCastState = state;
    observePendingCastSeek(currentCastState);
    if (currentCastState.connected && currentCastState.playerState === "PAUSED"
      && previousCastState.playerState !== "PAUSED" && castPlaybackIntent !== "pause") {
      markCastPlaybackIntent("pause", "receiver-status");
    } else if (currentCastState.connected && currentCastState.playerState === "PLAYING"
      && previousCastState.playerState === "PAUSED" && castPlaybackIntent !== "play") {
      // A deliberate Play from Google Home must remain authoritative; unlike a
      // stale local autoplay operation, it is a new receiver-side intent.
      markCastPlaybackIntent("play", "receiver-status");
    }
    adoptRemoteCastTrack(remoteTrackIdForAdoption(currentCastState));
    adoptRemoteCastQueueModes(currentCastState);
    const duration = currentCastState.duration ?? selectedTrack?.durationSeconds;
    const currentTime = currentCastState.currentTime ?? 0;
    if (
      currentCastState.connected
      && selectedTrack
      && currentCastState.currentTrackId === selectedTrack.id
      && currentCastState.playerState === "PLAYING"
      && currentCastState.idleReason !== "FINISHED"
      && (duration == null || currentTime < duration - 0.5)
    ) {
      castPlaybackObservedTrackId = selectedTrack.id;
    }
    // Repeat is a Flac Cast session preference. Receivers can briefly report
    // REPEAT_OFF while loading a new queue item; treating that transient value
    // as user intent made the repeat button turn itself off after track changes.
    if (currentCastState.playerState === "PLAYING" && currentCastState.connected) castAutoRecoveryKey = "";
    if (
      previousCastState.connected
      && !currentCastState.connected
      && Boolean(currentCastState.error)
      && previousCastState.playerState !== "PAUSED"
      && currentCastState.deviceId
      && selectedTrack
      && !trackChangeInProgress
      && !castTransportRecoveryInFlight
      && activePendingCastSeek()?.transportRecoveryStarted !== true
    ) {
      const recoveryKey = `transport:${currentCastState.deviceId}:${selectedTrack.id}`;
      if (castAutoRecoveryKey !== recoveryKey) {
        castAutoRecoveryKey = recoveryKey;
        const deviceId = currentCastState.deviceId;
        const seekResumeAt = reservePendingCastSeekTransportRecovery();
        const resumeAt = seekResumeAt ?? currentCastState.currentTime ?? previousCastState.currentTime ?? 0;
        void recoverInterruptedCastSession(deviceId, resumeAt);
      }
    }
    if (currentCastState.connected && currentCastState.playerState === "IDLE" && currentCastState.idleReason === "ERROR"
      && selectedTrack && !trackChangeInProgress && activePendingCastSeek()?.recoveryStarted !== true) {
      const seekResumeAt = reservePendingCastSeekRecovery("media-error");
      const recoveryKey = seekResumeAt == null
        ? `${currentCastState.deviceId ?? "cast"}:${selectedTrack.id}`
        : `seek:${currentCastState.deviceId ?? "cast"}:${selectedTrack.id}:${seekResumeAt}`;
      if (castAutoRecoveryKey !== recoveryKey) {
        castAutoRecoveryKey = recoveryKey;
        const resumeAt = seekResumeAt ?? currentCastState.currentTime ?? 0;
        const intentGeneration = castPlaybackIntentGeneration;
        void castCurrentQueue(resumeAt).then(async (state) => {
          if (!await adoptCastAutoplayResult(state, intentGeneration, "media-error-recovery")) return;
          renderCastState();
        }).catch((error) => console.warn("Automatic Cast recovery did not succeed", error));
      }
    }
    if (render) renderCastState();
    const reachedEnd = castPlaybackReachedEnd(currentCastState, duration);
    const finished = currentCastState.idleReason === "FINISHED"
      || (currentCastState.playerState !== "BUFFERING" && reachedEnd);
    const bufferingAtEnd = currentCastState.playerState === "BUFFERING" && reachedEnd;
    const terminalStateBelongsToSelectedTrack = Boolean(
      selectedTrack
      && currentCastState.currentTrackId === selectedTrack.id
      && castPlaybackObservedTrackId === selectedTrack.id
    );
    // A receiver-side queue advances by itself and reports the new track through
    // currentTrackId. Sending our own replacement QUEUE_LOAD at the same boundary
    // starts that item twice: once from the receiver and once from the renderer.
    // Only the single-item compatibility pipeline needs desktop auto-advance.
    const receiverOwnsAutoAdvance = currentCastState.queueActive === true;
    const stoppedAtPreparationBoundary = currentCastState.queuePreparationBlocked === true
      && currentCastState.playerState === "IDLE" && currentCastState.idleReason === "FINISHED"
      && castQueueCurrentIndex(currentCastState.queueItems ?? [], selectedTrack?.id ?? "") === (currentCastState.queueItems?.length ?? 0) - 1;
    if (receiverOwnsAutoAdvance && !stoppedAtPreparationBoundary && (finished || bufferingAtEnd) && terminalStateBelongsToSelectedTrack && selectedTrack && !trackChangeInProgress && autoAdvancedTrackId !== selectedTrack.id) {
      scheduleCastQueueAdvanceWatchdog(selectedTrack.id);
    } else if ((!receiverOwnsAutoAdvance || stoppedAtPreparationBoundary) && finished && terminalStateBelongsToSelectedTrack && selectedTrack && !trackChangeInProgress && autoAdvancedTrackId !== selectedTrack.id) {
      cancelCastQueueAdvanceWatchdog();
      autoAdvancedTrackId = selectedTrack.id;
      void playNext(true, "cast-terminal");
    } else if (!finished || !terminalStateBelongsToSelectedTrack || !currentCastState.connected) {
      cancelCastQueueAdvanceWatchdog();
    }
    if (currentCastState.playerState === "BUFFERING") {
      const access = await window.hires.getMediaAccess();
      if (access && Date.now() - access.timestamp < 15_000) {
        castQuality.textContent = access.status === 206
          ? t("receiverGettingFlac", { bytes: formatBytes(access.bytes) })
          : t("receiverRequest", { status: access.status });
      }
    }
  } catch {
    // La ventana puede estar cerrándose.
  }
}

function scheduleCastQueueAdvanceWatchdog(trackId: string): void {
  const generation = castSessionGeneration;
  const key = `${generation}:${currentCastState.deviceId ?? "cast"}:${trackId}`;
  if (castQueueAdvanceTimer && castQueueAdvanceKey === key) return;
  cancelCastQueueAdvanceWatchdog();
  castQueueAdvanceKey = key;
  tracePlayback("cast-queue-watchdog-scheduled", {
    trackId,
    playerState: currentCastState.playerState,
    currentTime: currentCastState.currentTime,
    duration: currentCastState.duration ?? selectedTrack?.durationSeconds
  });
  castQueueAdvanceTimer = setTimeout(async () => {
    castQueueAdvanceTimer = undefined;
    try {
      if (generation !== castSessionGeneration || !currentCastState.connected || !selectedTrack || selectedTrack.id !== trackId || trackChangeInProgress) return;
      const latest = await window.hires.getCastState(false);
      if (generation !== castSessionGeneration) return;
      currentCastState = latest;
      adoptRemoteCastTrack(remoteTrackIdForAdoption(latest));
      if (!latest.connected || latest.queueActive !== true || selectedTrack?.id !== trackId) return;
      if (latest.currentTrackId && latest.currentTrackId !== trackId) return;
      if (castPlaybackObservedTrackId !== trackId) return;
      const duration = latest.duration ?? selectedTrack.durationSeconds;
      const stillAtEnd = castPlaybackReachedEnd(latest, duration);
      if (!stillAtEnd) return;
      tracePlayback("cast-queue-watchdog-advance", {
        trackId,
        playerState: latest.playerState,
        currentTime: latest.currentTime,
        duration
      });
      autoAdvancedTrackId = trackId;
      await playNext(true, "cast-watchdog");
    } catch (error) {
      console.warn("Cast queue advance watchdog did not succeed", error);
    } finally {
      if (castQueueAdvanceKey === key) castQueueAdvanceKey = "";
    }
  }, 4_000);
}

function cancelCastQueueAdvanceWatchdog(): void {
  if (castQueueAdvanceTimer) clearTimeout(castQueueAdvanceTimer);
  castQueueAdvanceTimer = undefined;
  castQueueAdvanceKey = "";
}

async function recoverInterruptedCastSession(deviceId: string, resumeAt: number): Promise<void> {
  if (castTransportRecoveryInFlight || !selectedTrack) return;
  castTransportRecoveryInFlight = true;
  const intentGeneration = castPlaybackIntentGeneration;
  resetCastSessionTracking();
  try {
    const connectedState = await window.hires.connectCast(deviceId);
    if (!await adoptCastAutoplayResult(connectedState, intentGeneration, "transport-recovery-connect")) return;
    const playbackState = await castCurrentQueue(resumeAt);
    if (!await adoptCastAutoplayResult(playbackState, intentGeneration, "transport-recovery-load")) return;
    autoAdvancedTrackId = undefined;
    renderCastState();
  } catch (error) {
    console.warn("Automatic Cast control-session recovery did not succeed", error);
  } finally {
    castTransportRecoveryInFlight = false;
  }
}

function resetCastSessionTracking(): void {
  castSessionGeneration += 1;
  cancelCastQueueAdvanceWatchdog();
  if (castQueueSyncTimer) clearTimeout(castQueueSyncTimer);
  castQueueSyncTimer = undefined;
  if (castPrewarmTimer) clearTimeout(castPrewarmTimer);
  castPrewarmTimer = undefined;
  lastCastQueueSignature = "";
  lastCastPrewarmSignature = "";
  autoAdvancedTrackId = undefined;
  castPlaybackObservedTrackId = undefined;
}

function scheduleCastRefresh(delay?: number): void {
  if (castRefreshTimer) clearTimeout(castRefreshTimer);
  const nextDelay = delay ?? (document.hidden
    ? currentCastState.connected ? 2_500 : 15_000
    : currentCastState.connected ? 1_000 : 5_000);
  castRefreshTimer = setTimeout(async () => {
    castRefreshTimer = undefined;
    if (!castRefreshInFlight) {
      castRefreshInFlight = true;
      try {
        await refreshCastState(!document.hidden);
        if (!document.hidden && !castPanel.hidden && Date.now() - lastDeviceRefreshAt >= 3_000) {
          lastDeviceRefreshAt = Date.now();
          await refreshCastDevices();
        }
      } finally {
        castRefreshInFlight = false;
      }
    }
    scheduleCastRefresh();
  }, nextDelay);
}

function handleVisibilityChange(): void {
  if (document.hidden) {
    savePlaybackSession();
    scheduleCastRefresh();
    return;
  }
  renderCastState();
  renderLocalTransport();
  renderQueue();
  positionActiveTabIndicator();
  scheduleCastRefresh(0);
  requestAnimationFrame(() => document.body.classList.add("window-ready"));
}

function renderCastDevices(devices: CastDevice[]): void {
  castDevices.replaceChildren();
  if (currentCastState.connected) return;
  if (devices.length === 0) {
    castDevices.append(createTextElement("p", "cast-empty", t("noCastDevices")));
    castStatus.textContent = t("searchingDevices");
    return;
  }

  castStatus.textContent = t("selectDevice");
  devices.forEach((device) => {
    const button = document.createElement("button");
    button.className = "cast-device";
    const copy = document.createElement("span");
    copy.append(
      createTextElement("strong", "", device.name),
      createTextElement("small", "", device.model ?? t("googleCastDevice"))
    );
    const deviceIcon = document.createElement("span");
    deviceIcon.className = "cast-device-icon";
    deviceIcon.append(createIcon("cast"));
    button.append(deviceIcon, copy);
    button.addEventListener("click", () => void connectCast(device, button));
    castDevices.append(button);
  });
}

async function connectCast(device: CastDevice, button: HTMLButtonElement): Promise<void> {
  button.disabled = true;
  castStatus.textContent = t("connectingDevice", { name: device.name });
  try {
    const intentGeneration = markCastPlaybackIntent("play", "device-connect");
    resetCastSessionTracking();
    currentCastState = await window.hires.connectCast(device.id);
    const pendingSeekTarget = activePendingCastSeek()?.target;
    const localStartTime = pendingSeekTarget ?? (player.dataset.trackId === selectedTrack?.id
      ? Math.max(0, player.currentTime || 0)
      : 0);
    player.pause();
    if (selectedTrack) {
      const state = await castCurrentQueue(localStartTime);
      if (!await adoptCastAutoplayResult(state, intentGeneration, "device-connect")) return;
      renderDeliveryQuality(selectedTrack);
    }
    renderCastState();
  } catch (error) {
    button.disabled = false;
    showCastError(error);
  }
}

function renderCastState(): void {
  const connected = currentCastState.connected;
  renderTrackPlaybackState();
  renderPlaybackQuality();
  castControls.hidden = !connected;
  localPlayer.hidden = connected;
  remotePlayer.hidden = !connected;
  castButton.classList.toggle("connected", connected);
  castButtonLabel.textContent = connected ? (currentCastState.deviceName ?? t("connected")) : "Cast";
  if (!connected) {
    castQuality.textContent = t("castOriginal");
    renderLocalTransport();
    updateTaskbarControls();
    scheduleCastPrewarm();
    return;
  }
  renderRemoteTransport();
  castDevices.replaceChildren();
  if (currentCastState.deliveryPhase === "preparing") {
    castStatus.textContent = t("preparingFlac");
    if (selectedTrack) renderDeliveryQuality(selectedTrack);
    updateTaskbarControls();
    return;
  }
  if (currentCastState.deliveryPhase === "converting") {
    castStatus.textContent = currentCastState.deliveryMode === "flac-compatible" ? t("preparingFlac") : t("convertingWav");
    if (selectedTrack) renderDeliveryQuality(selectedTrack);
    updateTaskbarControls();
    return;
  }
  const stateLabel = currentCastState.playerState === "PLAYING" ? t("castPlaying")
    : currentCastState.playerState === "PAUSED" ? t("castPaused")
      : currentCastState.playerState === "BUFFERING" ? t("castBuffering") : t("castConnected");
  castStatus.textContent = t("castStateOnDevice", { state: stateLabel, device: currentCastState.deviceName ?? t("googleCastDevice") });
  if (currentCastState.queueActive === false && currentCastState.playerState === "PLAYING" && currentCastState.customReceiver !== false) {
    castStatus.textContent = t("castQueueUnavailable", { device: currentCastState.deviceName ?? t("googleCastDevice") });
  }
  if (currentCastState.deliveryPhase === "failed") {
    castStatus.textContent = t("receiverRejected");
  } else if (currentCastState.playerState === "IDLE" && currentCastState.idleReason === "ERROR") {
    castStatus.textContent = t("recoveringCast");
  }
  castToggle.textContent = currentCastState.playerState === "PAUSED" ? t("resume") : t("pause");
  if (currentCastState.error) castStatus.textContent = formatErrorMessage(currentCastState.error);
  else if (currentCastState.customReceiver === false) {
    castStatus.textContent = t("castDefaultReceiver", {
      device: currentCastState.deviceName ?? t("googleCastDevice"),
      reason: currentCastState.receiverFallbackReason || t("unknownError")
    });
  }
  updateTaskbarControls();
  scheduleCastPrewarm();
}

async function toggleCastPlayback(origin = "player"): Promise<void> {
  const command = currentCastState.playerState === "PAUSED" ? "play" : "pause";
  const intentGeneration = markCastPlaybackIntent(command, origin);
  try {
    const state = await window.hires.castCommand(command, origin);
    if (intentGeneration !== castPlaybackIntentGeneration) {
      tracePlayback("cast-command-result-obsolete", { command, origin, intentGeneration, currentGeneration: castPlaybackIntentGeneration });
      return;
    }
    currentCastState = state;
    renderCastState();
  } catch (error) {
    showCastError(error);
  }
}

async function togglePlayback(origin = "player"): Promise<void> {
  if (!selectedTrack) return;
  if (currentCastState.connected) {
    await toggleCastPlayback(origin);
    return;
  }
  if (player.dataset.trackId !== selectedTrack.id) {
    await setLocalTrackSource(selectedTrack);
  }
  if (player.paused) await playLocalTrack(selectedTrack, player.currentTime, false);
  else player.pause();
}

async function setLocalTrackSource(track: Track, sourceUrl = track.localUrl, startTime = 0): Promise<void> {
  player.src = sourceUrl;
  player.dataset.trackId = track.id;
  if (startTime > 0) {
    player.addEventListener("loadedmetadata", () => {
      player.currentTime = Math.min(startTime, player.duration || Number.POSITIVE_INFINITY);
    }, { once: true });
  }
  renderLocalTransport();
}

async function playLocalTrack(track: Track, startTime = 0, resetSource = true): Promise<void> {
  if (resetSource || player.dataset.trackId !== track.id) await setLocalTrackSource(track, track.localUrl, startTime);
  try {
    await player.play();
  } catch (error) {
    if (!shouldPrepareLocalFallback(error) || player.dataset.trackId !== track.id) throw error;
    const fallbackUrl = await window.hires.prepareLocalTrack(track);
    if (selectedTrack?.id !== track.id) return;
    await setLocalTrackSource(track, fallbackUrl, startTime);
    await player.play();
  }
}

function handleLocalMediaError(): void {
  const track = selectedTrack;
  if (!track || currentCastState.connected || player.dataset.trackId !== track.id) return;
  const duration = Number.isFinite(player.duration) && player.duration > 0
    ? player.duration
    : track.durationSeconds ?? 0;
  const mediaError = player.error;
  tracePlayback("local-media-error", {
    trackId: track.id,
    currentTime: player.currentTime,
    duration,
    mediaErrorCode: mediaError?.code,
    mediaErrorMessage: mediaError?.message
  });
  if (localMediaErrorReachedEffectiveEnd(player.currentTime, duration)) {
    advanceAfterLocalTerminal("local-media-error-near-end");
  }
}

function advanceAfterLocalTerminal(trigger: "local-ended" | "local-media-error-near-end"): void {
  const trackId = selectedTrack?.id;
  if (!trackId || currentCastState.connected || player.dataset.trackId !== trackId) return;
  if (localTerminalAdvanceTrackId === trackId) return;
  localTerminalAdvanceTrackId = trackId;
  void playNext(true, trigger).finally(() => {
    if (localTerminalAdvanceTrackId === trackId) localTerminalAdvanceTrackId = undefined;
  });
}

function shouldPrepareLocalFallback(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "NotSupportedError") return true;
  const message = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return /not supported|demux|decode|format|media/i.test(message);
}

function renderRemoteTransport(): void {
  playerColors.sync();
  const duration = currentCastState.duration ?? selectedTrack?.durationSeconds ?? 0;
  const currentTime = Math.min(duration || Number.POSITIVE_INFINITY, currentCastState.currentTime ?? 0);
  const playable = currentCastState.playerState === "PLAYING" || currentCastState.playerState === "PAUSED";
  remoteToggle.disabled = !playable;
  setButtonIcon(remoteToggle, currentCastState.playerState === "PLAYING" ? "pause" : "play");
  remoteProgress.disabled = duration <= 0;
  remoteProgress.max = String(Math.max(1, duration));
  if (!draggingRemoteProgress) remoteProgress.value = String(currentTime);
  updateRangeProgress(remoteProgress, currentTime, duration);
  remoteTime.textContent = `${formatDuration(currentTime)} / ${formatDuration(duration)}`;
  remoteVolume.disabled = currentCastState.volumeLevel == null;
  if (!changingRemoteVolume && currentCastState.volumeLevel != null) {
    remoteVolume.value = String(currentCastState.volumeLevel);
  }
  updateRangeProgress(remoteVolume, Number(remoteVolume.value), 1);
  updateLyricsSync(currentTime);
}

function renderLocalTransport(): void {
  playerColors.sync();
  const duration = Number.isFinite(player.duration) ? player.duration : (selectedTrack?.durationSeconds ?? 0);
  const currentTime = Math.min(duration || Number.POSITIVE_INFINITY, player.currentTime || 0);
  localToggle.disabled = !selectedTrack;
  setButtonIcon(localToggle, selectedTrack && !player.paused ? "pause" : "play");
  localProgress.disabled = !selectedTrack || duration <= 0;
  localProgress.max = String(Math.max(1, duration));
  if (!draggingLocalProgress) localProgress.value = String(currentTime);
  localTime.textContent = `${formatDuration(currentTime)} / ${formatDuration(duration)}`;
  updateRangeProgress(localProgress, currentTime, duration);
  updateLyricsSync(currentTime);
}

async function loadLyrics(track: Track): Promise<void> {
  const request = ++lyricsRequest;
  currentLyrics = undefined;
  lyricsViewState = "loading";
  activeLyricsLine = -1;
  lyricsButton.disabled = true;
  lyricsButton.title = t("searchingLyrics");
  lyricsButton.classList.add("active");
  lyricsButton.setAttribute("aria-expanded", "true");
  lyricsTitle.textContent = track.title;
  lyricsArtist.textContent = displayArtist(track.artist);
  lyricsLines.replaceChildren(createTextElement("p", "lyrics-loading", t("searchingLyrics")));

  try {
    const result = await window.hires.getLyrics(track);
    if (request !== lyricsRequest || selectedTrack?.id !== track.id) return;
    if (result.status === "instrumental") {
      lyricsViewState = "instrumental";
      lyricsButton.disabled = false;
      lyricsButton.title = t("instrumentalLyrics");
      renderLyricsMessage(t("instrumentalLyrics"));
      return;
    }
    if (result.status === "missing") {
      lyricsViewState = "missing";
      lyricsButton.disabled = false;
      lyricsButton.title = t("noLyrics");
      renderMissingLyrics();
      return;
    }
    currentLyrics = result.lyrics;
    lyricsViewState = "found";
    lyricsButton.disabled = false;
    lyricsButton.title = t("lyricsAvailable");
    lyricsTitle.textContent = result.lyrics.trackName;
    lyricsArtist.textContent = result.lyrics.artistName;
    renderLyricsLines();
  } catch (error) {
    if (request !== lyricsRequest || selectedTrack?.id !== track.id) return;
    console.warn("No se pudo consultar la letra sincronizada", error);
    lyricsViewState = "error";
    lyricsButton.disabled = false;
    lyricsButton.title = t("lyricsFailed");
    renderLyricsMessage(t("lyricsFailed"));
  }
}

function prepareLyricsForTrack(track: Track): void {
  lyricsRequest += 1;
  currentLyrics = undefined;
  lyricsViewState = "idle";
  activeLyricsLine = -1;
  setLyricsPanelOpen(false);
  lyricsButton.disabled = false;
  lyricsButton.title = t("searchLyrics");
  lyricsTitle.textContent = track.title;
  lyricsArtist.textContent = displayArtist(track.artist);
  lyricsLines.replaceChildren();
}

function renderLyricsMessage(message: string): void {
  lyricsLines.replaceChildren(createTextElement("p", "lyrics-empty-message", message));
  activeLyricsLine = -1;
}

function renderMissingLyrics(): void {
  const emptyState = document.createElement("div");
  emptyState.className = "lyrics-empty-state";
  const message = createTextElement("p", "lyrics-empty-message", t("noLyrics"));
  const help = createTextElement("p", "lyrics-contribution-help", t("lyricsContributionHelp"));
  const contribute = document.createElement("button");
  contribute.type = "button";
  contribute.className = "lyrics-contribute";
  contribute.textContent = t("contributeLyrics");
  contribute.addEventListener("click", async () => {
    contribute.disabled = true;
    try {
      await window.hires.openLyricsContribution();
    } catch (error) {
      console.warn("No se pudo abrir LRCGET", error);
    } finally {
      contribute.disabled = false;
    }
  });
  emptyState.append(message, help, contribute);
  lyricsLines.replaceChildren(emptyState);
  activeLyricsLine = -1;
}

function renderLyricsLines(): void {
  const lyrics = currentLyrics;
  if (!lyrics) {
    lyricsLines.replaceChildren();
    return;
  }
  const fragment = document.createDocumentFragment();
  lyrics.lines.forEach((line, index) => {
    const element = document.createElement("button");
    element.type = "button";
    element.className = "lyrics-line";
    element.textContent = line.text;
    element.dataset.index = String(index);
    element.title = t("seekToLyricsTime", { time: formatDuration(line.startTime) });
    element.setAttribute("aria-label", t("seekToLyricsTime", { time: formatDuration(line.startTime) }));
    element.addEventListener("click", () => void seekToLyricsTime(line.startTime));
    fragment.append(element);
  });
  lyricsLines.replaceChildren(fragment);
  activeLyricsLine = -1;
  updateLyricsSync(getPlaybackTime());
}

async function seekToLyricsTime(seconds: number): Promise<void> {
  if (currentCastState.connected) {
    try {
      currentCastState = await window.hires.castSeek(seconds);
      renderCastState();
    } catch (error) {
      showCastError(error);
    }
    return;
  }
  if (!selectedTrack) return;
  player.currentTime = seconds;
  renderLocalTransport();
}

function updateLyricsSync(currentTime: number): void {
  const lines = currentLyrics?.lines;
  if (!lines?.length) return;
  let low = 0;
  let high = lines.length - 1;
  let active = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (lines[middle].startTime <= currentTime + 0.08) {
      active = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  if (active === activeLyricsLine) return;
  activeLyricsLine = active;
  const elements = lyricsLines.querySelectorAll<HTMLElement>(".lyrics-line");
  elements.forEach((element, index) => {
    element.classList.toggle("active", index === active);
    element.classList.toggle("past", index < active);
  });
  if (!lyricsPanel.hidden && active >= 0) {
    elements[active]?.scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

function setLyricsPanelOpen(open: boolean): void {
  const visible = open && selectedTrack != null;
  lyricsPanel.hidden = !visible;
  lyricsButton.classList.toggle("active", visible);
  lyricsButton.setAttribute("aria-expanded", String(visible));
  if (visible) {
    updateLyricsSync(getPlaybackTime());
    const active = lyricsLines.querySelector<HTMLElement>(".lyrics-line.active");
    requestAnimationFrame(() => active?.scrollIntoView({ behavior: "smooth", block: "center" }));
  }
}

function handleWindowScroll(): void {
  viewScrollPositions[getCurrentView()] = window.scrollY;
  if (toolbarScrollFrame !== undefined) return;
  toolbarScrollFrame = requestAnimationFrame(() => {
    toolbarScrollFrame = undefined;
    positionTrackIndex();
    const nextY = Math.max(0, window.scrollY);
    const delta = nextY - toolbarScrollY;
    toolbarScrollY = nextY;
    if (performance.now() < toolbarRevealLockUntil) {
      showLibraryToolbar();
      toolbarScrollDistance = 0;
      return;
    }
    if (nextY <= 12) {
      showLibraryToolbar();
      toolbarScrollDistance = 0;
      return;
    }
    if (Math.abs(delta) < 1) return;
    const direction = delta > 0 ? 1 : -1;
    if (direction !== toolbarScrollDirection) {
      toolbarScrollDirection = direction;
      toolbarScrollDistance = 0;
    }
    toolbarScrollDistance += Math.abs(delta);
    if (direction > 0 && toolbarScrollDistance >= 34 && nextY > libraryToolbar.offsetHeight) {
      libraryToolbar.classList.add("scroll-hidden");
      toolbarScrollDistance = 0;
    } else if (direction < 0 && toolbarScrollDistance >= 18) {
      showLibraryToolbar();
      toolbarScrollDistance = 0;
    }
  });
}

function showLibraryToolbar(): void {
  libraryToolbar.classList.remove("scroll-hidden");
  requestAnimationFrame(positionTrackIndex);
}

function getPlaybackTime(): number {
  return currentCastState.connected ? (currentCastState.currentTime ?? 0) : (player.currentTime || 0);
}

function updateRangeProgress(input: HTMLInputElement, value: number, maximum: number): void {
  const progress = maximum > 0 ? Math.max(0, Math.min(100, value / maximum * 100)) : 0;
  input.style.setProperty("--range-progress", `${progress}%`);
}

function showCastError(error: unknown): void {
  castStatus.textContent = formatErrorMessage(error);
  castPanel.hidden = false;
}

function groupAlbums(tracks: Track[]): Album[] {
  return buildAlbumGroups(tracks, displayAlbum, displayArtist);
}

function groupArtists(tracks: Track[]): Artist[] {
  const artists = new Map<string, Track[]>();
  tracks.forEach((track) => {
    const name = displayArtist(track.artist);
    const artistTracks = artists.get(name) ?? [];
    artistTracks.push(track);
    artists.set(name, artistTracks);
  });
  return [...artists.entries()]
    .map(([name, artistTracks]) => ({
      name,
      artworkUrl: artistTracks.find((track) => track.artworkUrl)?.artworkUrl,
      tracks: artistTracks,
      albums: groupAlbums(artistTracks)
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function setActiveTab(tab: LibraryView): void {
  const changed = getCurrentView() !== tab;
  showLibraryToolbar();
  toolbarScrollDistance = 0;
  if (changed) toolbarRevealLockUntil = performance.now() + 300;
  tracksTab.classList.toggle("active", tab === "tracks");
  albumsTab.classList.toggle("active", tab === "albums");
  artistsTab.classList.toggle("active", tab === "artists");
  playlistsTab.classList.toggle("active", tab === "playlists");
  aboutTab.classList.toggle("active", tab === "about");
  viewTabs.closest(".library-toolbar")?.classList.toggle("about-active", tab === "about");
  const collectionActive = tab === "albums" || tab === "artists";
  libraryToolbar.classList.toggle("collection-active", collectionActive);
  trackSortControl.hidden = tab !== "tracks";
  trackOrderControl.hidden = tab !== "tracks";
  collectionViewControls.hidden = !collectionActive;
  if (tab !== "tracks") hideTrackIndex();
  syncCollectionViewControls();
  positionActiveTabIndicator();
  if (changed) requestAnimationFrame(() => window.scrollTo({ top: viewScrollPositions[tab] ?? 0 }));
}

function syncCollectionViewControls(): void {
  collectionOrderSelect.value = collectionSortDirection;
  collectionViewSelect.value = collectionViewMode;
  collectionSizeSelect.value = collectionGridSize;
  const sizeUnavailable = collectionViewMode === "list";
  collectionSizeSelect.disabled = sizeUnavailable;
  collectionSizeControl.classList.toggle("control-disabled", sizeUnavailable);
}

function normalizeTrackSort(value: string | null): TrackSort {
  return value === "title" || value === "album" || value === "quality" || value === "added" ? value : "artist";
}

function normalizeSortDirection(value: string | null, sort: TrackSort): SortDirection {
  if (value === "asc" || value === "desc") return value;
  return sort === "quality" || sort === "added" ? "desc" : "asc";
}

function renderSortDirectionOptions(): void {
  const ascending = trackOrderSelect.options[0];
  const descending = trackOrderSelect.options[1];
  if (!ascending || !descending) return;
  if (trackSort === "quality") {
    ascending.textContent = t("qualityAscending");
    descending.textContent = t("qualityDescending");
  } else if (trackSort === "added") {
    ascending.textContent = t("addedAscending");
    descending.textContent = t("addedDescending");
  } else {
    ascending.textContent = t("orderAscending");
    descending.textContent = t("orderDescending");
  }
  trackOrderSelect.value = trackSortDirection;
}

function sortTracks(tracks: Track[], sort: TrackSort, direction: SortDirection): Track[] {
  const collator = new Intl.Collator(getLanguage(), { sensitivity: "base", numeric: true });
  const byArtist = (left: Track, right: Track) => collator.compare(left.artist || "", right.artist || "")
    || collator.compare(left.title || "", right.title || "")
    || collator.compare(left.album || "", right.album || "");
  const byTitle = (left: Track, right: Track) => collator.compare(left.title || "", right.title || "")
    || collator.compare(left.artist || "", right.artist || "")
    || collator.compare(left.album || "", right.album || "");
  const comparator = (left: Track, right: Track): number => {
    if (sort === "quality") {
      const quality = (left.bitsPerSample ?? 0) - (right.bitsPerSample ?? 0)
        || (left.sampleRate ?? 0) - (right.sampleRate ?? 0);
      return (direction === "desc" ? -quality : quality) || byTitle(left, right);
    }
    if (sort === "added") {
      const added = (left.addedAtMs ?? 0) - (right.addedAtMs ?? 0);
      return (direction === "desc" ? -added : added) || byTitle(left, right);
    }
    if (sort === "title") {
      return collator.compare(left.title || "", right.title || "")
        || collator.compare(left.artist || "", right.artist || "")
        || collator.compare(left.album || "", right.album || "");
    }
    if (sort === "album") {
      return collator.compare(left.album || "", right.album || "")
        || collator.compare(left.artist || "", right.artist || "")
        || collator.compare(left.title || "", right.title || "");
    }
    return byArtist(left, right);
  };
  const factor = direction === "desc" ? -1 : 1;
  return [...tracks].sort((left, right) => sort === "quality" || sort === "added"
    ? comparator(left, right)
    : factor * comparator(left, right));
}

function positionActiveTabIndicator(): void {
  const active = viewTabs.querySelector<HTMLElement>(".view-tab.active");
  if (!active) return;
  viewTabs.style.setProperty("--tab-pill-x", `${active.offsetLeft}px`);
  viewTabs.style.setProperty("--tab-pill-width", `${active.offsetWidth}px`);
}

function setPlaybackContext(track: Track, context: Track[]): void {
  playbackContext = [...context];
  if (shuffleEnabled) {
    playbackQueue = [track, ...shuffle(context.filter((item) => item.id !== track.id))];
    queueIndex = 0;
  } else {
    playbackQueue = [...context];
    queueIndex = Math.max(0, playbackQueue.findIndex((item) => item.id === track.id));
  }
}

async function playNext(automatic = false, trigger = "command"): Promise<void> {
  tracePlayback("play-next", {
    automatic,
    trigger,
    selectedTrackId: selectedTrack?.id,
    source: currentPlaybackSource,
    queueIndex,
    manualTrackIds: manualQueue.map((track) => track.id),
    scheduledNextTrackId: playbackQueue[queueIndex + 1]?.id,
    trackChangeInProgress,
    castConnected: currentCastState.connected,
    castTrackId: currentCastState.currentTrackId,
    castPlayerState: currentCastState.playerState,
    castIdleReason: currentCastState.idleReason
  });
  // Do not consume a FIFO entry until playTrack can accept the transition.
  // Cast status and local media events can request the same advance almost at
  // once; previously the second request could shift and silently lose a track.
  if (trackChangeInProgress) return;
  if (automatic && repeatMode === "track" && selectedTrack) {
    await replayCurrentTrack();
    return;
  }

  if (!selectedTrack) {
    const firstManual = manualQueue.shift();
    if (firstManual) await playTrack(firstManual, [], true, "manual");
    else updateQueueButtons();
    return;
  }

  if (manualQueue.length > 0) {
    rememberCurrentForPrevious();
    const nextManual = manualQueue.shift();
    if (nextManual) await playTrack(nextManual, playbackContext, true, "manual");
    return;
  }

  if (currentPlaybackSource === "manual") {
    const resumedIndex = repeatMode === "context" && queueIndex >= playbackQueue.length - 1 ? 0 : queueIndex + 1;
    const resumed = playbackQueue[resumedIndex];
    if (!resumed) {
      updateQueueButtons();
      return;
    }
    rememberCurrentForPrevious();
    queueIndex = resumedIndex;
    await playTrack(resumed, playbackContext, true, "scheduled");
    return;
  }

  if (repeatMode === "context") {
    const nextQueueIndex = playbackQueue.length > 0 ? (Math.max(0, queueIndex) + 1) % playbackQueue.length : -1;
    const next = playbackQueue[nextQueueIndex];
    if (next) {
      rememberCurrentForPrevious();
      queueIndex = nextQueueIndex;
      if (!automatic) autoAdvancedTrackId = selectedTrack.id;
      await playTrack(next, playbackContext, true, "scheduled");
    }
    return;
  }
  if (!selectedTrack || queueIndex < 0 || queueIndex >= playbackQueue.length - 1) {
    updateQueueButtons();
    return;
  }
  rememberCurrentForPrevious();
  queueIndex += 1;
  const next = playbackQueue[queueIndex];
  if (!next) return;
  if (!automatic) autoAdvancedTrackId = selectedTrack.id;
  await playTrack(next, playbackContext, true, "scheduled");
}

async function playPrevious(): Promise<void> {
  if (!selectedTrack) return;
  const currentSeconds = currentCastState.connected ? (currentCastState.currentTime ?? 0) : player.currentTime;
  if (currentSeconds > 5) {
    if (currentCastState.connected) {
      try {
        currentCastState = await window.hires.castSeek(0);
        renderCastState();
      } catch (error) {
        showCastError(error);
      }
    } else {
      player.currentTime = 0;
      void player.play();
    }
    return;
  }

  const historyEntry = playbackHistory.pop();
  if (historyEntry) {
    if (currentPlaybackSource === "manual" && selectedTrack) manualQueue.unshift(selectedTrack);
    queueIndex = historyEntry.scheduledIndex;
    await playTrack(historyEntry.track, playbackContext, true, historyEntry.source);
    return;
  }

  if (currentPlaybackSource === "manual") {
    const scheduledAnchor = playbackQueue[queueIndex];
    if (scheduledAnchor) {
      manualQueue.unshift(selectedTrack);
      await playTrack(scheduledAnchor, playbackContext, true, "scheduled");
    }
    return;
  }

  if (repeatMode === "context") {
    const previousQueueIndex = playbackQueue.length > 0
      ? (Math.max(0, queueIndex) - 1 + playbackQueue.length) % playbackQueue.length
      : -1;
    const previous = playbackQueue[previousQueueIndex];
    if (previous) {
      queueIndex = previousQueueIndex;
      await playTrack(previous, playbackContext, true, "scheduled");
    }
    return;
  }
  if (queueIndex <= 0) {
    if (!currentCastState.connected) player.currentTime = 0;
    return;
  }
  queueIndex -= 1;
  const previous = playbackQueue[queueIndex];
  if (previous) await playTrack(previous, playbackContext, true, "scheduled");
}

function rememberCurrentForPrevious(): void {
  if (!selectedTrack) return;
  playbackHistory.push({ track: selectedTrack, source: currentPlaybackSource, scheduledIndex: queueIndex });
  if (playbackHistory.length > 50) playbackHistory.shift();
}

function toggleShuffle(): void {
  shuffleEnabled = !shuffleEnabled;
  renderShuffleAndRepeatLabels();

  if (selectedTrack) {
    const scheduledAnchor = playbackQueue[queueIndex];
    if (shuffleEnabled) {
      const historyEnd = Math.max(0, queueIndex + (currentPlaybackSource === "scheduled" ? 0 : 1));
      const history = playbackQueue.slice(0, historyEnd);
      const historyIds = new Set(history.map((track) => track.id));
      const currentScheduled = currentPlaybackSource === "scheduled" ? selectedTrack : undefined;
      const remaining = playbackContext.filter((track) => track.id !== currentScheduled?.id && !historyIds.has(track.id));
      playbackQueue = currentScheduled
        ? [...history, currentScheduled, ...shuffle(remaining)]
        : [...history, ...shuffle(remaining)];
      queueIndex = currentScheduled ? history.length : history.length - 1;
    } else {
      playbackQueue = [...playbackContext];
      queueIndex = playbackQueue.findIndex((track) => track.id === (scheduledAnchor ?? selectedTrack!).id);
    }
  }
  syncCastQueueModesWithoutReload();
  updateQueueButtons();
}

function toggleRepeat(): void {
  repeatMode = repeatMode === "off" ? "context" : repeatMode === "context" ? "track" : "off";
  renderShuffleAndRepeatLabels();
  syncCastQueueModesWithoutReload();
  updateQueueButtons();
}

function syncCastQueueModesWithoutReload(): void {
  if (!currentCastState.connected || !selectedTrack) return;
  const plan = buildCastQueuePlan();
  const signature = castQueueSignature();
  lastCastQueueSignature = signature;
  if (currentCastState.queueActive !== true) return;

  const requestedRepeatMode = repeatMode;
  const requestedShuffle = shuffleEnabled;
  castQueueModeSyncCount += 1;
  void window.hires.updateCastQueueModes({
    tracks: plan.tracks,
    currentIndex: plan.currentIndex,
    repeatMode: requestedRepeatMode === "track" ? "single" : requestedRepeatMode === "context" ? "all" : "off",
    shuffle: requestedShuffle
  }).then((state) => {
    currentCastState = state;
    renderCastState();
  }).catch((error) => {
    if (lastCastQueueSignature === signature) lastCastQueueSignature = "";
    console.warn("Could not update the Cast queue modes", error);
  }).finally(() => {
    castQueueModeSyncCount = Math.max(0, castQueueModeSyncCount - 1);
  });
}

function renderShuffleAndRepeatLabels(): void {
  shuffleButton.classList.toggle("active", shuffleEnabled);
  shuffleButton.setAttribute("aria-pressed", String(shuffleEnabled));
  shuffleButton.title = shuffleEnabled ? t("shuffleEnabled") : t("shuffle");
  shuffleButton.setAttribute("aria-label", shuffleEnabled ? t("shuffleEnabled") : t("enableShuffle"));
  repeatButton.classList.toggle("active", repeatMode !== "off");
  repeatButton.classList.toggle("repeat-context", repeatMode === "context");
  repeatButton.classList.toggle("repeat-track", repeatMode === "track");
  repeatButton.setAttribute("aria-pressed", String(repeatMode !== "off"));
  repeatModeLabel.hidden = repeatMode !== "track";
  repeatModeLabel.textContent = repeatMode === "track" ? "1" : "";
  repeatButton.title = repeatMode === "context" ? t("repeatContext") : repeatMode === "track" ? t("repeatTrack") : t("repeat");
  repeatButton.setAttribute("aria-label", repeatMode === "context"
    ? t("changeToTrackRepeat")
    : repeatMode === "track" ? t("disableRepeat") : t("enableContextRepeat"));
}

async function replayCurrentTrack(): Promise<void> {
  if (!selectedTrack) return;
  if (currentCastState.connected) {
    await playTrack(selectedTrack, playbackContext, true, currentPlaybackSource);
    return;
  }
  player.currentTime = 0;
  await player.play();
}

function updateQueueButtons(): void {
  const hasTrack = Boolean(selectedTrack);
  previousTrackButton.disabled = !hasTrack;
  const contextCanLoop = repeatMode === "context" && playbackQueue.length > 0;
  const hasManualNext = manualQueue.length > 0;
  const hasScheduledNext = queueIndex >= -1 && queueIndex < playbackQueue.length - 1;
  nextTrackButton.disabled = !hasTrack || (!hasManualNext && !contextCanLoop && !hasScheduledNext);
  renderQueue();
  scheduleCastPrewarm();
  updateTaskbarControls();
  savePlaybackSession();
  scheduleCastQueueSync();
}

type SavedPlaybackSession = {
  version: 1;
  selectedTrackId?: string;
  contextIds: string[];
  scheduledIds: string[];
  manualIds: string[];
  queueIndex: number;
  source: PlaybackSource;
  shuffle: boolean;
  repeat: RepeatMode | "album";
  currentTime: number;
  volume: number;
  view: LibraryView;
  scroll: Partial<Record<LibraryView, number>>;
};

function savePlaybackSession(): void {
  if (!sessionRestored && libraryTracks.length === 0) return;
  const session: SavedPlaybackSession = {
    version: 1,
    selectedTrackId: selectedTrack?.id,
    contextIds: playbackContext.map((track) => track.id),
    scheduledIds: playbackQueue.map((track) => track.id),
    manualIds: manualQueue.map((track) => track.id),
    queueIndex,
    source: currentPlaybackSource,
    shuffle: shuffleEnabled,
    repeat: repeatMode,
    currentTime: currentCastState.connected ? (currentCastState.currentTime ?? 0) : (player.currentTime || 0),
    volume: player.volume,
    view: getCurrentView(),
    scroll: viewScrollPositions
  };
  localStorage.setItem("flac-cast-playback-session", JSON.stringify(session));
}

function restorePlaybackSession(): void {
  if (sessionRestored) return;
  sessionRestored = true;
  let session: SavedPlaybackSession | undefined;
  try {
    session = JSON.parse(localStorage.getItem("flac-cast-playback-session") ?? "") as SavedPlaybackSession;
  } catch { return; }
  if (session.version !== 1) return;
  Object.assign(viewScrollPositions, session.scroll ?? {});
  const byId = new Map(libraryTracks.map((track) => [track.id, track]));
  const materialize = (ids: string[]) => ids.flatMap((id) => byId.get(id) ?? []);
  playbackContext = materialize(session.contextIds ?? []);
  playbackQueue = materialize(session.scheduledIds ?? []);
  manualQueue = materialize(session.manualIds ?? []);
  queueIndex = Math.max(-1, Math.min(session.queueIndex ?? -1, playbackQueue.length - 1));
  currentPlaybackSource = session.source === "manual" ? "manual" : "scheduled";
  shuffleEnabled = Boolean(session.shuffle);
  repeatMode = session.repeat === "context" || session.repeat === "album"
    ? "context"
    : session.repeat === "track" ? "track" : "off";
  renderShuffleAndRepeatLabels();
  const track = session.selectedTrackId ? byId.get(session.selectedTrackId) : undefined;
  if (track) {
    selectedTrack = track;
    prepareLyricsForTrack(track);
    player.src = track.localUrl;
    player.dataset.trackId = track.id;
    player.volume = Math.max(0, Math.min(1, session.volume ?? 1));
    localVolume.value = String(player.volume);
    player.addEventListener("loadedmetadata", () => {
      player.currentTime = Math.min(session!.currentTime ?? 0, player.duration || Number.POSITIVE_INFINITY);
      renderLocalTransport();
    }, { once: true });
    nowTitle.textContent = track.title;
    setNowPlayingArtist(displayArtist(track.artist));
    renderPlaybackQuality(track);
    replaceArtwork(nowArtwork, track.artworkUrl);
    nowPlaylistButton.disabled = false;
    void applyPlayerAccent(track.artworkUrl);
  }
  openLibraryView(session.view ?? "tracks", true);
  updateRangeProgress(localVolume, player.volume, 1);
  updateQueueButtons();
}

function handleKeyboardShortcut(event: KeyboardEvent): void {
  const target = event.target as HTMLElement | null;
  if (target?.matches("input, textarea, select") || playlistDialog.open || playlistEditDialog.open) return;
  if (event.ctrlKey && event.key.toLocaleLowerCase() === "f") {
    event.preventDefault();
    librarySearch.focus();
    librarySearch.select();
  } else if (event.code === "Space") {
    event.preventDefault();
    void togglePlayback("keyboard-space");
  } else if (event.ctrlKey && event.key === "ArrowRight") {
    event.preventDefault();
    void playNext();
  } else if (event.ctrlKey && event.key === "ArrowLeft") {
    event.preventDefault();
    void playPrevious();
  } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
    event.preventDefault();
    const delta = event.key === "ArrowRight" ? 5 : -5;
    if (currentCastState.connected) void window.hires.castSeek(Math.max(0, (currentCastState.currentTime ?? 0) + delta));
    else player.currentTime = Math.max(0, Math.min(player.duration || Number.POSITIVE_INFINITY, player.currentTime + delta));
  } else if (event.key.toLocaleLowerCase() === "s") {
    toggleShuffle();
  } else if (event.key.toLocaleLowerCase() === "r") {
    toggleRepeat();
  }
}

function scheduleCastPrewarm(): void {
  if (!currentCastState.connected || currentCastState.deliveryPhase !== "playing") {
    if (castPrewarmTimer) {
      clearTimeout(castPrewarmTimer);
      castPrewarmTimer = undefined;
      lastCastPrewarmSignature = "";
    }
    if (!currentCastState.connected) lastCastPrewarmSignature = "";
    return;
  }
  const plan = buildCastQueuePlan();
  const upcoming = plan.tracks.slice(plan.currentIndex + 1, plan.currentIndex + 6);
  const signature = `${currentCastState.deviceId ?? "cast"}:${currentCastState.deliveryMode ?? ""}:${upcoming.map((track) => track.id).join("|")}`;
  if (signature === lastCastPrewarmSignature) return;
  if (castPrewarmTimer) clearTimeout(castPrewarmTimer);
  castPrewarmTimer = undefined;
  lastCastPrewarmSignature = signature;
  const generation = castSessionGeneration;
  castPrewarmTimer = setTimeout(() => {
    castPrewarmTimer = undefined;
    if (generation !== castSessionGeneration) return;
    void window.hires.prewarmCastTracks(upcoming).then((prepared) => {
      if (generation !== castSessionGeneration) return;
      if (prepared > 0 && currentCastState.connected && currentCastState.queueActive === true) {
        // Prepared URLs live in the main process. Force one differential queue
        // sync so the receiver actually consumes those local files.
        lastCastQueueSignature = "";
        scheduleCastQueueSync();
      }
    }).catch((error) => {
      if (generation !== castSessionGeneration) return;
      console.warn("No se pudo preparar la cola de Cast", error);
      if (lastCastPrewarmSignature === signature) lastCastPrewarmSignature = "";
    });
  }, 350);
}

function updateTaskbarControls(): void {
  const hasTrack = Boolean(selectedTrack);
  const state = {
    hasTrack,
    isPlaying: currentCastState.connected ? currentCastState.playerState === "PLAYING" : hasTrack && !player.paused && !player.ended,
    canGoPrevious: hasTrack,
    canGoNext: hasTrack && !nextTrackButton.disabled
  };
  const signature = JSON.stringify(state);
  if (signature === lastTaskbarSignature) return;
  lastTaskbarSignature = signature;
  window.hires.setTaskbarPlaybackState(state);
}

function shuffle<T>(items: T[]): T[] {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const randomIndex = Math.floor(Math.random() * (index + 1));
    [result[index], result[randomIndex]] = [result[randomIndex]!, result[index]!];
  }
  return result;
}

function createArtwork(url: string | undefined, className: string): HTMLElement {
  if (!url) return createArtworkPlaceholder(className);
  const image = document.createElement("img");
  image.className = `artwork ${className}`;
  image.dataset.artworkUrl = url;
  image.alt = t("artworkAlt");
  image.loading = "lazy";
  image.decoding = "async";
  image.addEventListener("error", () => {
    if (!image.hasAttribute("src")) return;
    releaseManagedArtwork(image);
    image.replaceWith(createArtworkPlaceholder(className));
  });
  artworkObserver.observe(image);
  return image;
}

function releaseManagedArtwork(image: HTMLImageElement): void {
  const timer = artworkReleaseTimers.get(image);
  if (timer !== undefined) clearTimeout(timer);
  artworkReleaseTimers.delete(image);
  artworkVisibility.delete(image);
  artworkObserver.unobserve(image);
  image.removeAttribute("src");
}

function createArtworkPlaceholder(className: string): HTMLElement {
  const placeholder = document.createElement("div");
  placeholder.className = `artwork artwork-placeholder ${className}`;
  placeholder.setAttribute("aria-hidden", "true");
  placeholder.append(createIcon("music", "placeholder-icon"));
  return placeholder;
}

function createIcon(name: IconName, className = "control-icon"): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  svg.setAttribute("class", className);
  svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", `#icon-${name}`);
  svg.append(use);
  return svg;
}

function setButtonIcon(button: HTMLButtonElement, name: "play" | "pause"): void {
  let glyph = button.querySelector<HTMLElement>(".transport-toggle-glyph");
  if (!glyph) {
    glyph = document.createElement("span");
    glyph.className = "transport-toggle-glyph";
    glyph.append(
      createIcon("play", "control-icon transport-state-icon transport-state-play"),
      createIcon("pause", "control-icon transport-state-icon transport-state-pause")
    );
    button.replaceChildren(glyph);
  }
  button.classList.toggle("show-pause", name === "pause");
  button.dataset.transportState = name;
}

function animateSkipButton(button: HTMLButtonElement): void {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  button.classList.remove("skip-animating");
  void button.offsetWidth;
  button.classList.add("skip-animating");
  window.setTimeout(() => button.classList.remove("skip-animating"), 700);
}

function handleApplicationMenuCommand(command: ApplicationMenuCommand): void {
  switch (command) {
    case "add-library": void addLibrary(); break;
    case "refresh-library": void refreshLibraryManually(); break;
    case "toggle-playback": void togglePlayback("application-menu"); break;
    case "previous-track":
      animateSkipButton(previousTrackButton);
      void playPrevious();
      break;
    case "next-track":
      animateSkipButton(nextTrackButton);
      void playNext();
      break;
    case "toggle-shuffle": toggleShuffle(); break;
    case "cycle-repeat": toggleRepeat(); break;
    case "view-tracks": openLibraryView("tracks"); break;
    case "view-albums": openLibraryView("albums"); break;
    case "view-artists": openLibraryView("artists"); break;
    case "view-playlists": openLibraryView("playlists"); break;
    case "view-about": openLibraryView("about"); break;
    case "show-libraries":
      castPanel.hidden = true;
      setQueuePanelOpen(false);
      setLyricsPanelOpen(false);
      libraryPanel.hidden = false;
      break;
    case "show-player-colors":
      document.querySelector<HTMLButtonElement>("#player-colors")?.click();
      break;
    case "display-auto": applyDisplayMode("auto"); break;
    case "display-sdr": applyDisplayMode("sdr"); break;
    case "display-hdr": applyDisplayMode("hdr"); break;
    case "language-en": changeLanguage("en"); break;
    case "language-es": changeLanguage("es"); break;
  }
}

function initializeUiScale(): void {
  const screenWidth = window.screen.availWidth;
  const scale = screenWidth >= 3000 ? 1.25 : screenWidth >= 2200 ? 1.15 : screenWidth >= 1700 ? 1.08 : 1;
  void applyUiScale(scale);
}

function normalizeDisplayMode(value: string | null | undefined): DisplayMode {
  return value === "sdr" || value === "hdr" ? value : "auto";
}

function initializeDisplayMode(): void {
  applyDisplayMode(normalizeDisplayMode(localStorage.getItem("flac-cast-display-mode")), false);
}

function applyDisplayMode(mode: DisplayMode, persist = true): void {
  displayModeSelect.value = mode;
  document.documentElement.dataset.displayMode = mode;
  document.documentElement.classList.toggle("hdr-enhanced", mode === "hdr" || (mode === "auto" && hdrDynamicRangeQuery.matches));
  if (persist) localStorage.setItem("flac-cast-display-mode", mode);
}

function initializeLanguage(): void {
  const language = normalizeLanguage(localStorage.getItem("flac-cast-language"));
  languageSelect.value = language;
  setLanguage(language);
  void window.hires.setLanguage(language);
}

function changeLanguage(language: AppLanguage): void {
  languageSelect.value = language;
  setLanguage(language);
  void window.hires.setLanguage(language);
  if (!selectedTrack) nowTitle.textContent = t("noTrackSelected");
  else setNowPlayingArtist(displayArtist(selectedTrack.artist));
  updateLibraryState({ folders: libraryFolders, tracks: libraryTracks });
  if (searchQuery) showSearchResults();
  else renderCurrentView();
  renderPlaylistOptions();
  renderCastState();
  renderQueue();
  if (lyricsViewState === "instrumental") renderLyricsMessage(t("instrumentalLyrics"));
  else if (lyricsViewState === "missing") renderMissingLyrics();
  else if (lyricsViewState === "error") renderLyricsMessage(t("lyricsFailed"));
  renderShuffleAndRepeatLabels();
  renderSortDirectionOptions();
  renderPlaybackQuality();
  if (!castPanel.hidden) void refreshCastDevices();
}

async function applyUiScale(scale: number): Promise<void> {
  if (scale === appliedUiScale) return;
  appliedUiScale = await window.hires.setUiScale(scale);
}

function replaceArtwork(container: HTMLElement, url?: string): void {
  const replacement = createArtwork(url, "artwork-player");
  replacement.id = "now-art";
  container.replaceWith(replacement);
  nowArtwork = replacement;
}

async function applyPlayerAccent(artworkUrl?: string): Promise<void> {
  playerColors.sync();
  const fallback = "rgb(199 243 107)";
  if (!artworkUrl) {
    document.documentElement.style.setProperty("--player-accent", fallback);
    return;
  }
  const pending = artworkAccentCache.get(artworkUrl) ?? extractArtworkAccent(artworkUrl);
  artworkAccentCache.set(artworkUrl, pending);
  while (artworkAccentCache.size > 32) artworkAccentCache.delete(artworkAccentCache.keys().next().value!);
  const accent = await pending.catch(() => fallback);
  if (selectedTrack?.artworkUrl === artworkUrl) document.documentElement.style.setProperty("--player-accent", accent);
}

function extractArtworkAccent(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 32;
        canvas.height = 32;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) throw new Error("Canvas no disponible");
        context.drawImage(image, 0, 0, 32, 32);
        const pixels = context.getImageData(0, 0, 32, 32).data;
        let red = 0;
        let green = 0;
        let blue = 0;
        let totalWeight = 0;
        for (let index = 0; index < pixels.length; index += 4) {
          const alpha = pixels[index + 3]!;
          if (alpha < 180) continue;
          const r = pixels[index]!;
          const g = pixels[index + 1]!;
          const b = pixels[index + 2]!;
          const brightness = (r + g + b) / 3;
          if (brightness < 22 || brightness > 248) continue;
          const chroma = Math.max(r, g, b) - Math.min(r, g, b);
          const weight = 1 + chroma / 42;
          red += r * weight;
          green += g * weight;
          blue += b * weight;
          totalWeight += weight;
        }
        if (totalWeight === 0) throw new Error("La carátula no contiene color utilizable");
        let r = red / totalWeight;
        let g = green / totalWeight;
        let b = blue / totalWeight;
        const brightest = Math.max(r, g, b);
        const whiteMix = brightest < 115 ? .38 : brightest < 165 ? .2 : .08;
        r = r * (1 - whiteMix) + 255 * whiteMix;
        g = g * (1 - whiteMix) + 255 * whiteMix;
        b = b * (1 - whiteMix) + 255 * whiteMix;
        resolve(`rgb(${Math.round(r)} ${Math.round(g)} ${Math.round(b)})`);
      } catch (error) {
        reject(error);
      }
    };
    image.onerror = () => reject(new Error("No se pudo leer la carátula"));
    image.src = url;
  });
}

function createTrackDescription(track: Track, includeAlbum = true): HTMLElement {
  const wrapper = document.createElement("span");
  wrapper.className = "track-copy";
  wrapper.append(
    createTextElement("strong", "", track.title),
    createTextElement("small", "", includeAlbum ? `${displayArtist(track.artist)} · ${displayAlbum(track.album)}` : displayArtist(track.artist))
  );
  return wrapper;
}

function displayArtist(value?: string): string {
  return !value || value === "Artista desconocido" || value === "Unknown artist" ? t("unknownArtist") : value;
}

function displayAlbum(value?: string): string {
  return !value || value === "Álbum desconocido" || value === "Unknown album" ? t("unknownAlbum") : value;
}

function createTextElement(tag: string, className: string, text: string): HTMLElement {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

function formatQuality(track: Track): string {
  if (!track.bitsPerSample && track.bitrate) {
    const rate = track.sampleRate ? ` / ${track.sampleRate / 1000} kHz` : "";
    return `${Math.round(track.bitrate / 1000)} kbps${rate}`;
  }
  const bitDepth = track.bitsPerSample ? `${track.bitsPerSample}-bit` : "— bit";
  const sampleRate = track.sampleRate ? `${track.sampleRate / 1000} kHz` : "— kHz";
  return `${bitDepth} / ${sampleRate}`;
}

function formatCollectionQuality(summary: ReturnType<typeof summarizeCollectionTracks>): string {
  const parts: string[] = [];
  if (summary.formats.length) parts.push(summary.formats.join("/"));
  if (summary.bitsPerSample.length) parts.push(`${summary.bitsPerSample.join("/")}-bit`);
  if (summary.sampleRates.length) parts.push(summary.sampleRates.map(formatSampleRate).join("/"));
  return parts.join(" · ") || "—";
}

function formatSampleRate(sampleRate: number): string {
  return `${Number((sampleRate / 1000).toFixed(1))} kHz`;
}

function setNowPlayingArtist(artist?: string): void {
  nowArtist.textContent = artist?.trim() || "—";
  scheduleNowPlayingMarquees();
}

function scheduleNowPlayingMarquees(): void {
  if (nowPlayingMarqueeFrame !== undefined) cancelAnimationFrame(nowPlayingMarqueeFrame);
  nowPlayingMarqueeFrame = requestAnimationFrame(() => {
    nowPlayingMarqueeFrame = undefined;
    nowTitleWrap.classList.remove("marquee");
    nowTitleWrap.style.removeProperty("--title-marquee-distance");
    nowTitleWrap.style.removeProperty("--title-marquee-duration");
    nowDetail.classList.remove("marquee");
    nowDetail.style.removeProperty("--artist-marquee-distance");
    nowDetail.style.removeProperty("--artist-marquee-duration");

    const copy = nowDetail.closest<HTMLElement>(".now-playing");
    const titleRange = document.createRange();
    titleRange.selectNodeContents(nowTitle);
    const titleWidth = titleRange.getBoundingClientRect().width;
    const copyWidth = Math.max(150, Math.min(270, Math.ceil(titleWidth || 230)));
    copy?.style.setProperty("--now-copy-width", `${copyWidth}px`);

    const titleOverflow = Math.ceil(nowTitle.scrollWidth - nowTitleWrap.clientWidth);
    if (titleOverflow > 4) {
      nowTitleWrap.style.setProperty("--title-marquee-distance", `${titleOverflow}px`);
      nowTitleWrap.style.setProperty("--title-marquee-duration", `${Math.max(8, 6 + titleOverflow / 24).toFixed(1)}s`);
      void nowTitle.offsetWidth;
      nowTitleWrap.classList.add("marquee");
    }

    const overflow = Math.ceil(nowArtist.scrollWidth - nowDetail.clientWidth);
    if (overflow > 4) {
      nowDetail.style.setProperty("--artist-marquee-distance", `${overflow}px`);
      nowDetail.style.setProperty("--artist-marquee-duration", `${Math.max(8, 6 + overflow / 24).toFixed(1)}s`);
      void nowArtist.offsetWidth;
      nowDetail.classList.add("marquee");
    }
  });
}

function renderPlaybackQuality(track = selectedTrack): void {
  playbackQuality.hidden = !track;
  if (!track) {
    playbackQuality.textContent = "— bit / — kHz";
    return;
  }
  playbackQuality.textContent = formatEffectiveQuality(track);
  playbackQuality.title = currentCastState.connected ? t("effectiveCastQuality") : t("localFileQuality");
}

function formatEffectiveQuality(track: Track): string {
  const bits = currentCastState.connected ? (currentCastState.deliveryBits ?? track.bitsPerSample) : track.bitsPerSample;
  const rate = currentCastState.connected
    ? (currentCastState.deliverySampleRate ?? track.sampleRate)
    : track.sampleRate;
  if (!bits && track.bitrate) return `${Math.round(track.bitrate / 1000)} kbps${rate ? ` / ${rate / 1000} kHz` : ""}`;
  return `${bits ? `${bits}-bit` : "— bit"} / ${rate ? `${rate / 1000} kHz` : "— kHz"}`;
}

function renderDeliveryQuality(track: Track): void {
  const format = currentCastState.deliveryMode === "wav-lossless"
    ? t("wavLossless")
    : currentCastState.deliveryMode === "flac-compatible"
      ? t("compatibleFlac")
    : currentCastState.deliveryMode === "flac-repacked"
      ? t("sanitizedFlac")
      : currentCastState.deliveryMode === "flac-cached"
        ? t("cachedFlac")
        : currentCastState.deliveryMode === "original" ? t("originalAudio") : t("originalFlac");
  const quality = formatEffectiveQuality(track);
  castQuality.textContent = `${format} · ${quality}`;
  renderPlaybackQuality(track);
}

function formatBytes(bytes?: number): string {
  if (!bytes) return "0 B";
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatDuration(seconds?: number): string {
  if (seconds == null || !Number.isFinite(seconds)) return "—:—";
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

function formatLongDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "—:—";
  const rounded = Math.floor(seconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const remainingSeconds = rounded % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remainingSeconds).padStart(2, "0")}`
    : `${minutes}:${String(remainingSeconds).padStart(2, "0")}`;
}
