import { app, autoUpdater, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, shell, Tray } from "electron";
import squirrelStartup = require("electron-squirrel-startup");
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { stat, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { LibraryManager, LibraryUnavailableError } from "./library.js";
import { LibraryWatcher } from "./library-watcher.js";
import { MediaServer } from "./media-server.js";
import {
  CastController,
  FLAC_CAST_DEVELOPMENT_RECEIVER_APP_ID,
  FLAC_CAST_PRODUCTION_RECEIVER_APP_ID
} from "./cast-controller.js";
import { CastDiagnostics, diagnosticMediaId, timeCastStage, type CastTiming } from "./cast-diagnostics.js";
import { LosslessTranscoder } from "./lossless-transcoder.js";
import { LyricsService } from "./lyrics.js";
import { AudioEnvelopeService } from "./audio-envelope.js";
import { PreferencesStore } from "./preferences.js";
import { checkLatestRelease, releasesPage } from "./release-updater.js";
import type { ApplicationMenuCommand, CastDeliveryMode, CastQueueRequest, CastTrack, LibraryResult, PlaybackCommand, TaskbarPlaybackState } from "../shared/contracts.js";

if (squirrelStartup) app.quit();
app.setName("Flac Cast");
// Conserva la ubicación histórica para no perder bibliotecas ni caché al renombrar la app.
app.setPath("userData", join(app.getPath("appData"), "Hires Local"));
app.setAppUserModelId("com.squirrel.FlacCast.FlacCast");
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) app.quit();

const castDiagnostics = new CastDiagnostics(app.getPath("userData"));
const transcoder = new LosslessTranscoder((filePath) => {
  for (const [id, prepared] of preparedCastTracks) {
    if (prepared.filePath === filePath) preparedCastTracks.delete(id);
  }
  castDiagnostics.record("main", "prepared-cache-evicted");
});
const mediaServer = new MediaServer((event, data) => castDiagnostics.record("main", event, data),
  (path) => transcoder.holdFile(path));
const lyricsService = new LyricsService(app.getPath("userData"), app.getVersion());
const audioEnvelopeService = new AudioEnvelopeService();
app.on("before-quit", () => audioEnvelopeService.cancel());
app.on("browser-window-created", (_event, window) => {
  const visibility = (visible: boolean) => {
    if (!visible) audioEnvelopeService.cancel();
    if (!window.webContents.isDestroyed()) window.webContents.send("player:visual-visibility", visible);
  };
  window.on("minimize", () => visibility(false));
  window.on("hide", () => visibility(false));
  window.on("restore", () => visibility(true));
  window.on("show", () => visibility(true));
  window.webContents.on("did-finish-load", () => visibility(window.isVisible() && !window.isMinimized()));
  window.on("closed", () => audioEnvelopeService.cancel());
});
let preferences: PreferencesStore;
let libraryManager: LibraryManager;
let libraryWatcher: LibraryWatcher;
let libraryActivityCount = 0;
let castPrewarmGeneration = 0;
let castPrewarmWork = Promise.resolve();
let preparedCastDeviceId: string | undefined;
const preparedCastTracks = new Map<string, {
  sourcePath: string;
  filePath: string;
  deliveryMode: CastDeliveryMode;
  bits?: number;
  sampleRate?: number;
}>();
let upcomingCastTrackIds: string[] = [];
let tray: Tray | undefined;
let isQuitting = false;
let mediaShortcutsRegistered = false;
let appLanguage: "en" | "es" = "en";
const taskbarStateCache = new Map<number, string>();
const taskbarPlaybackStates = new Map<number, TaskbarPlaybackState>();
const taskbarIconCache = new Map<string, Electron.NativeImage>();
const configuredCastReceiverAppId = process.env.FLAC_CAST_RECEIVER_APP_ID?.trim();
const castReceiverAppId = configuredCastReceiverAppId
  || (app.isPackaged ? FLAC_CAST_PRODUCTION_RECEIVER_APP_ID : FLAC_CAST_DEVELOPMENT_RECEIVER_APP_ID);
const castController: CastController = new CastController(
  async (track) => {
    const timing: CastTiming = { trackId: track.id, preparationId: randomUUID(),
      report: (event, data) => castDiagnostics.record("main", event, data) };
    const selected = (url: string, cacheStatus: string, repacked: boolean) => {
      timing.report("cast-source-selected", { trackId: track.id, preparationId: timing.preparationId,
        cacheStatus, repacked, mediaId: diagnosticMediaId(url), bits: track.bitsPerSample, sampleRate: track.sampleRate });
    };
    return timeCastStage(timing, "prepare-selected-track", async () => {
    if (!track.castUrl) throw new Error("La pista no tiene una URL local para Chromecast");
    const sourcePath = mediaServer.resolveFile(track.castUrl);
    if (!sourcePath) throw new Error("No se encontró el archivo original para preparar el FLAC");
    const prewarmed = preparedCastTracks.get(track.id);
    if (prewarmed?.sourcePath === sourcePath && (prewarmed.deliveryMode === "flac-cached" || prewarmed.deliveryMode === "flac-repacked")) {
      const release = transcoder.holdFile(prewarmed.filePath);
      try {
      if (!(await stat(prewarmed.filePath)).isFile()) throw new Error("Prepared file is unavailable");
      transcoder.setActiveFile(prewarmed.filePath);
      const endpoint = mediaServer.register(prewarmed.filePath, castController.getReceiverHost(), { immutable: true });
      if (endpoint.castUrl) {
        selected(endpoint.castUrl, "prewarm-map-hit", prewarmed.deliveryMode === "flac-repacked");
        return { url: endpoint.castUrl, repacked: prewarmed.deliveryMode === "flac-repacked", cached: true };
      }
      } catch {
        preparedCastTracks.delete(track.id);
        timing.report("cast-cache-stale", { trackId: track.id });
      } finally { release(); }
    }

    const inspection = await timeCastStage(timing, "inspect-and-find-cache", () => transcoder.inspectPreparedFlac(sourcePath, timing));
    timing.report("cast-cache-lookup", { trackId: track.id, preparationId: timing.preparationId,
      cacheHit: Boolean(inspection.prepared), repackRequired: inspection.repacked });
    if (!inspection.prepared && !inspection.repacked) {
      // A clean FLAC can be served immediately from its source. Upcoming files
      // are copied in the background by the bounded prewarm pipeline.
      selected(track.castUrl, "original-source", false);
      return { url: track.castUrl, repacked: false, cached: false };
    }
    if (!inspection.prepared && inspection.repacked) {
      try {
        const endpoint = await timeCastStage(timing, "prepare-streaming-header", () => mediaServer.registerFlacStream(sourcePath, castController.getReceiverHost()));
        if (!endpoint.castUrl) throw new Error("No LAN address for streamed FLAC");
        selected(endpoint.castUrl, "streamed-source", true);
        return { url: endpoint.castUrl, repacked: true, cached: false };
      } catch {
        timing.report("streamed-flac-fallback", { trackId: track.id });
      }
    }
    const prepared = inspection.prepared ?? await timeCastStage(timing, "prepare-cache-file", () => transcoder.prepareFlac(sourcePath, timing));
    rememberPreparedCastTrack(track, sourcePath, prepared.filePath, prepared.repacked ? "flac-repacked" : "flac-cached", track.bitsPerSample, track.sampleRate);
    transcoder.setActiveFile(prepared.filePath);
    const endpoint = mediaServer.register(prepared.filePath, castController.getReceiverHost(), { immutable: true });
    if (!endpoint.castUrl) throw new Error("No hay una dirección LAN para transmitir el FLAC preparado");
    selected(endpoint.castUrl, prepared.cacheStatus, prepared.repacked);
    return { url: endpoint.castUrl, repacked: prepared.repacked, cached: true };
    });
  },
  async (track, targetBits, targetSampleRate) => {
    if (!track.castUrl) throw new Error("La pista no tiene una URL local para Chromecast");
    const sourcePath = mediaServer.resolveFile(track.castUrl);
    if (!sourcePath) throw new Error("No se encontró el archivo local para convertirlo");
    const wavPath = await timeCastStage({ trackId: track.id, preparationId: randomUUID(),
      report: (event, data) => castDiagnostics.record("main", event, data) }, "prepare-wav-fallback",
    () => transcoder.toWav(sourcePath, targetBits, track.sampleRate, targetSampleRate));
    transcoder.setActiveFile(wavPath);
    rememberPreparedCastTrack(track, sourcePath, wavPath, "wav-lossless", targetBits, targetSampleRate);
    const endpoint = mediaServer.register(wavPath, castController.getReceiverHost(), { immutable: true });
    if (!endpoint.castUrl) throw new Error("No hay una dirección LAN para transmitir el WAV");
    return endpoint.castUrl;
  },
  async (track, targetBits, targetSampleRate) => {
    if (!track.castUrl) throw new Error("La pista no tiene una URL local para Chromecast");
    const sourcePath = mediaServer.resolveFile(track.castUrl);
    if (!sourcePath) throw new Error("No se encontró el archivo local para preparar FLAC compatible");
    const compatiblePath = await timeCastStage({ trackId: track.id, preparationId: randomUUID(),
      report: (event, data) => castDiagnostics.record("main", event, data) }, "prepare-compatible-flac-fallback",
    () => transcoder.toCompatibleFlac(sourcePath, targetBits, targetSampleRate));
    transcoder.setActiveFile(compatiblePath);
    rememberPreparedCastTrack(track, sourcePath, compatiblePath, "flac-compatible", targetBits, targetSampleRate);
    const endpoint = mediaServer.register(compatiblePath, castController.getReceiverHost(), { immutable: true });
    if (!endpoint.castUrl) throw new Error("No hay una dirección LAN para transmitir el FLAC compatible");
    return endpoint.castUrl;
  },
  (event, data) => castDiagnostics.record("main", event, data),
  castReceiverAppId
);

async function createWindow(): Promise<void> {
  await mediaServer.start();
  const savedWindow = preferences.getWindowState();

  const window = new BrowserWindow({
    width: savedWindow?.width ?? 1120,
    height: savedWindow?.height ?? 760,
    x: savedWindow?.x,
    y: savedWindow?.y,
    minWidth: 760,
    minHeight: 520,
    title: "Flac Cast",
    icon: join(app.getAppPath(), "assets", "icon.png"),
    autoHideMenuBar: false,
    backgroundColor: "#101210",
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Los temporizadores ocultos ya usan frecuencias reducidas; mantener el
      // renderer despierto evita un tirón y retrasos de autoavance al restaurar.
      backgroundThrottling: false
    }
  });

  window.webContents.on("preload-error", (_event, preloadPath, error) => {
    console.error(`Error cargando preload: ${preloadPath}`, error);
  });

  let windowSaveTimer: NodeJS.Timeout | undefined;
  const saveWindowState = () => {
    if (window.isDestroyed()) return;
    const bounds = window.getNormalBounds();
    void preferences.setWindowState({ ...bounds, maximized: window.isMaximized() });
  };
  const scheduleWindowSave = () => {
    if (windowSaveTimer) clearTimeout(windowSaveTimer);
    windowSaveTimer = setTimeout(saveWindowState, 350);
  };
  window.on("move", scheduleWindowSave);
  window.on("resize", scheduleWindowSave);
  window.on("minimize", () => libraryWatcher.setActive(false));
  window.on("hide", () => libraryWatcher.setActive(false));
  window.on("restore", () => libraryWatcher.setActive(true));
  window.on("show", () => libraryWatcher.setActive(true));
  window.on("focus", () => libraryWatcher.setActive(true));
  window.on("close", (event) => {
    if (windowSaveTimer) clearTimeout(windowSaveTimer);
    if (window.isDestroyed()) return;
    const bounds = window.getNormalBounds();
    preferences.setWindowStateSync({ ...bounds, maximized: window.isMaximized() });
    if (!isQuitting && process.env.HIRES_SMOKE_TEST !== "1") {
      event.preventDefault();
      window.hide();
    }
  });
  window.on("closed", () => {
    taskbarStateCache.delete(window.id);
    taskbarPlaybackStates.delete(window.id);
  });

  if (savedWindow?.maximized) window.maximize();

  await window.loadFile(join(__dirname, "../renderer/index.html"));
  createTray(window);
  setTaskbarButtons(window, { hasTrack: false, isPlaying: false, canGoPrevious: false, canGoNext: false });

  if (process.env.HIRES_SMOKE_TEST === "1") {
    await new Promise((resolve) => setTimeout(resolve, 3_500));
    const taskbarControls = setTaskbarButtons(window, { hasTrack: true, isPlaying: true, canGoPrevious: true, canGoNext: true });
    const diagnostics = await window.webContents.executeJavaScript(`(() => {
      const transportItems = [...document.querySelectorAll('.transport-controls > *')];
      const centers = transportItems.map((item) => { const rect = item.getBoundingClientRect(); return rect.top + rect.height / 2; });
      document.querySelector('.track-row .more-button')?.click();
      const trackContextMenu = !document.querySelector('#context-menu')?.hidden && document.querySelector('#context-menu')?.textContent?.includes('Add to queue');
      document.querySelector('#queue-panel-button')?.click();
      const queuePanelVisible = !document.querySelector('#queue-panel')?.hidden;
      document.querySelector('#queue-panel-button')?.click();
      const queuePanelStateSynced = Boolean(document.querySelector('#queue-panel')?.hidden)
        && !document.querySelector('#queue-panel-button')?.classList.contains('active')
        && document.querySelector('#queue-panel-button')?.getAttribute('aria-expanded') === 'false';
      const languageSelect = document.querySelector('#language');
      const initialLanguage = document.documentElement.lang;
      languageSelect.value = 'es';
      languageSelect.dispatchEvent(new Event('change', { bubbles: true }));
      const spanishSwitch = document.documentElement.lang === 'es' && document.querySelector('#tracks-tab')?.textContent === 'Pistas';
      languageSelect.value = 'en';
      languageSelect.dispatchEvent(new Event('change', { bubbles: true }));
      const collectionOrder = document.querySelector('#collection-order');
      const collectionView = document.querySelector('#collection-view');
      const collectionSize = document.querySelector('#collection-size');
      const initialCollectionOrder = collectionOrder.value;
      const initialCollectionView = collectionView.value;
      const initialCollectionSize = collectionSize.value;
      document.querySelector('#albums-tab')?.click();
      const collectionControlsVisible = !document.querySelector('#collection-view-controls')?.hidden;
      const albumGridCards = document.querySelectorAll('.album-grid .album-card').length;
      document.querySelector('.album-grid .album-card')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 120 }));
      const albumContextMenu = !document.querySelector('#context-menu')?.hidden
        && document.querySelector('#context-menu')?.textContent?.includes('Album metadata');
      [...document.querySelectorAll('#context-menu .context-menu-item')]
        .find((item) => item.textContent?.includes('Album metadata'))?.click();
      const albumMetadataOpens = document.querySelector('#metadata-dialog')?.open === true;
      document.querySelector('#metadata-dialog')?.close();
      collectionView.value = 'list';
      collectionView.dispatchEvent(new Event('change', { bubbles: true }));
      const albumListRows = document.querySelectorAll('.collection-list .collection-list-row').length;
      const collectionSizeDisabledInList = collectionSize.disabled;
      document.querySelector('#artists-tab')?.click();
      const artistListRows = document.querySelectorAll('.collection-list .collection-list-row').length;
      collectionOrder.value = initialCollectionOrder;
      collectionOrder.dispatchEvent(new Event('change', { bubbles: true }));
      collectionView.value = initialCollectionView;
      collectionView.dispatchEvent(new Event('change', { bubbles: true }));
      collectionSize.value = initialCollectionSize;
      collectionSize.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('#tracks-tab')?.click();
      const search = document.querySelector('#library-search');
      search.value = 'Mirror';
      search.dispatchEvent(new Event('input', { bubbles: true }));
      const searchResults = document.querySelectorAll('.search-results .track-row').length;
      return JSON.stringify({
        api: typeof window.hires,
        chooseLibrary: typeof window.hires?.chooseLibrary,
        castQueue: typeof window.hires?.castQueue,
        updateCastQueueModes: typeof window.hires?.updateCastQueueModes,
        prepareLocalTrack: typeof window.hires?.prepareLocalTrack,
        canUninstallApp: typeof window.hires?.canUninstallApp,
        uninstallApp: typeof window.hires?.uninstallApp,
        button: Boolean(document.querySelector('#choose-folder')),
        buttonDisabled: document.querySelector('#choose-folder')?.disabled,
        languageSelector: Boolean(document.querySelector('#language')),
        documentLanguage: initialLanguage,
        spanishSwitch,
        ffmpeg: ${transcoder.isAvailable()},
        folder: document.querySelector('#folder')?.textContent,
        count: document.querySelector('#count')?.textContent,
        renderedTracks: document.querySelectorAll('.track').length,
        libraryFolders: document.querySelectorAll('.library-folder').length,
        playlistsTab: Boolean(document.querySelector('#playlists-tab')),
        trackMenuButtons: document.querySelectorAll('.track-row .more-button').length,
        trackContextMenu,
        activeTrackHighlighted: Boolean(document.querySelector('.track-row.current-track')),
        equalizerBars: document.querySelectorAll('.track-row.current-track .playing-equalizer i').length,
        queuePanelVisible,
        queuePanelStateSynced,
        lyricsButton: Boolean(document.querySelector('#lyrics-button')),
        lyricsPanel: Boolean(document.querySelector('#lyrics-panel')),
        smartLibraryToolbar: Boolean(document.querySelector('.library-toolbar')),
        playlistEditDialog: Boolean(document.querySelector('#playlist-edit-dialog')),
        searchResults,
        activityIndicator: Boolean(document.querySelector('#library-activity')),
        manualLibraryRefreshButton: Boolean(document.querySelector('#refresh-library')),
        albumSort: Boolean(document.querySelector('#track-sort option[value="album"]')),
        orderSelector: Boolean(document.querySelector('#track-order')),
        collectionOrderSelector: Boolean(document.querySelector('#collection-order')),
        collectionViewSelector: Boolean(document.querySelector('#collection-view')),
        collectionSizeSelector: Boolean(document.querySelector('#collection-size')),
        metadataDialog: Boolean(document.querySelector('#metadata-dialog')),
        googleSearchApi: typeof window.hires?.searchGoogle,
        collectionControlsVisible,
        albumGridCards,
        albumContextMenu,
        albumMetadataOpens,
        albumListRows,
        collectionSizeDisabledInList,
        artistListRows,
        titleMarqueeContainer: Boolean(document.querySelector('#now-title-wrap #now-title')),
        customTransport: Boolean(document.querySelector('#local-player .timeline')),
        transportAligned: Math.max(...centers) - Math.min(...centers) < 1,
        tabIndicatorWidth: getComputedStyle(document.querySelector('.view-tabs')).getPropertyValue('--tab-pill-width'),
        taskbarControls: ${taskbarControls},
        mediaShortcuts: ${mediaShortcutsRegistered}
      });
    })()`);
    console.log(`HIRES_SMOKE ${diagnostics}`);
    setTimeout(() => {
      mediaServer.stop();
      castController.destroy();
      app.exit(0);
    }, 250);
  }
}

ipcMain.handle("library:choose", async (event): Promise<LibraryResult> => {
  const parentWindow = BrowserWindow.fromWebContents(event.sender);
  const options: Electron.OpenDialogOptions = {
    title: nativeText("selectMusicFolder"),
    properties: ["openDirectory"]
  };
  const selection = parentWindow
    ? await dialog.showOpenDialog(parentWindow, options)
    : await dialog.showOpenDialog(options);
  if (selection.canceled || !selection.filePaths[0]) return getLibraryResult();

  const folder = selection.filePaths[0];
  await preferences.addLibraryFolder(folder);
  libraryWatcher.setFolders(preferences.getLibraryFolders());
  return refreshLibraries([folder]);
});

ipcMain.handle("library:saved", async (): Promise<LibraryResult> => {
  return getLibraryResult();
});

ipcMain.handle("library:refresh", async (): Promise<LibraryResult> => {
  return refreshLibraries(preferences.getLibraryFolders());
});

ipcMain.handle("library:remove", async (_event, folder: string): Promise<LibraryResult> => {
  await preferences.removeLibraryFolder(folder);
  await libraryManager.remove(folder);
  libraryWatcher.setFolders(preferences.getLibraryFolders());
  return getLibraryResult();
});

ipcMain.handle("app:version", (): string => app.getVersion());

ipcMain.handle("app:can-uninstall", (): boolean => Boolean(resolveSquirrelUpdateExe()));

ipcMain.handle("app:uninstall", async (event): Promise<boolean> => {
  const updateExe = resolveSquirrelUpdateExe();
  if (!updateExe) return false;
  const parentWindow = BrowserWindow.fromWebContents(event.sender);
  const options: Electron.MessageBoxOptions = {
    type: "warning",
    title: nativeText("uninstallFlacCast"),
    message: nativeText("confirmUninstall"),
    detail: nativeText("uninstallDetail"),
    buttons: [nativeText("cancel"), nativeText("uninstall")],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  };
  const result = parentWindow
    ? await dialog.showMessageBox(parentWindow, options)
    : await dialog.showMessageBox(options);
  if (result.response !== 1) return false;

  isQuitting = true;
  spawn(updateExe, ["--uninstall", "-s"], { detached: true, stdio: "ignore" }).unref();
  setTimeout(() => app.quit(), 150);
  return true;
});

ipcMain.handle("app:open-repository", async (): Promise<boolean> => {
  await shell.openExternal("https://github.com/vicemora97/flac-cast");
  return true;
});

function resolveSquirrelUpdateExe(): string | undefined {
  if (process.platform !== "win32" || !app.isPackaged) return undefined;
  const updateExe = resolve(dirname(process.execPath), "..", "Update.exe");
  return existsSync(updateExe) ? updateExe : undefined;
}

let checkingForUpdates = false;
let downloadedUpdate: { version: string; page: string } | undefined;

async function checkForApplicationUpdates(): Promise<void> {
  if (checkingForUpdates) return;
  checkingForUpdates = true;
  const es = appLanguage === "es";
  const title = es ? "Actualizaciones de Flac Cast" : "Flac Cast updates";
  const show = (options: Omit<Electron.MessageBoxOptions, "title">) => {
    const window = BrowserWindow.getFocusedWindow();
    return window ? dialog.showMessageBox(window, { title, ...options }) : dialog.showMessageBox({ title, ...options });
  };
  const cancel = es ? "Ahora no" : "Not now";
  const viewRelease = es ? "Ver descarga oficial" : "View official download";
  let releasePage = releasesPage;
  try {
    if (!downloadedUpdate) {
      const release = await checkLatestRelease(app.getVersion());
      if (release.kind === "current") {
        await show({ type: "info", message: es ? "No hay una versión estable más reciente." : "No newer stable version is available." });
        return;
      }
      releasePage = release.page;
      const feed = process.arch === "x64" && resolveSquirrelUpdateExe()
        && !process.argv.includes("--squirrel-firstrun") ? release.windowsFeed : undefined;
      const { response } = await show({
        type: "info",
        message: es ? `Flac Cast ${release.version} está disponible.` : `Flac Cast ${release.version} is available.`,
        buttons: feed ? [cancel, es ? "Preparar actualización" : "Prepare update", viewRelease] : [cancel, viewRelease],
        defaultId: 0, cancelId: 0
      });
      if (response === 0) return;
      if (!feed || response === 2) {
        await shell.openExternal(releasePage);
        return;
      }
      installApplicationMenu();
      await downloadWindowsUpdate(feed);
      downloadedUpdate = { version: release.version, page: release.page };
    }
    releasePage = downloadedUpdate.page;
    const { response } = await show({
      type: "info",
      message: es ? `Flac Cast ${downloadedUpdate.version} está listo.` : `Flac Cast ${downloadedUpdate.version} is ready.`,
      detail: es
        ? "Se usará al volver a abrir Flac Cast. Reiniciar ahora interrumpe la reproducción."
        : "It will be used the next time Flac Cast starts. Restarting now interrupts playback.",
      buttons: [cancel, es ? "Reiniciar ahora" : "Restart now"],
      defaultId: 0, cancelId: 0
    });
    if (response === 1) {
      // Squirrel closes windows before Electron emits before-quit.
      isQuitting = true;
      try { autoUpdater.quitAndInstall(); }
      catch (error) { isQuitting = false; throw error; }
    }
  } catch (error) {
    console.warn("[updates]", error);
    const { response } = await show({
      type: "warning",
      message: es ? "No se pudo completar la actualización." : "Could not complete the update.",
      buttons: [cancel, viewRelease], defaultId: 0, cancelId: 0
    });
    if (response === 1) await shell.openExternal(releasePage).catch((openError) => console.warn("[updates]", openError));
  } finally {
    checkingForUpdates = false;
    installApplicationMenu();
  }
}

function downloadWindowsUpdate(feed: string): Promise<void> {
  return new Promise((resolveDownload, reject) => {
    const finish = (error?: Error) => {
      autoUpdater.off("update-downloaded", downloaded);
      autoUpdater.off("update-not-available", unavailable);
      autoUpdater.off("error", failed);
      if (error) reject(error);
      else resolveDownload();
    };
    const downloaded = () => finish();
    const unavailable = () => finish(new Error("Squirrel found no applicable package"));
    const failed = (error: Error) => finish(error);
    autoUpdater.once("update-downloaded", downloaded);
    autoUpdater.once("update-not-available", unavailable);
    autoUpdater.once("error", failed);
    try {
      autoUpdater.setFeedURL({ url: feed });
      autoUpdater.checkForUpdates();
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

ipcMain.handle("app:open-project-page", async (_event, page: "license" | "privacy" | "code-signing"): Promise<boolean> => {
  const projectPages = {
    license: "https://github.com/vicemora97/flac-cast/blob/main/LICENSE",
    privacy: "https://github.com/vicemora97/flac-cast/blob/main/PRIVACY.md",
    "code-signing": "https://github.com/vicemora97/flac-cast/blob/main/docs/CODE_SIGNING_POLICY.md"
  } as const;
  const url = projectPages[page];
  if (!url) throw new Error("Unknown project page");
  await shell.openExternal(url);
  return true;
});

ipcMain.handle("app:search-google", async (_event, query: string): Promise<boolean> => {
  if (typeof query !== "string") throw new Error("Invalid search query");
  const normalized = query.trim().replace(/\s+/g, " ");
  if (!normalized || normalized.length > 240) throw new Error("Invalid search query");
  const url = new URL("https://www.google.com/search");
  url.searchParams.set("q", normalized);
  await shell.openExternal(url.toString());
  return true;
});

ipcMain.handle("lyrics:open-contribution", async (): Promise<boolean> => {
  await shell.openExternal("https://github.com/tranxuanthang/lrcget#download");
  return true;
});

ipcMain.handle("app:set-language", (_event, language: "en" | "es"): "en" | "es" => {
  appLanguage = language === "es" ? "es" : "en";
  installApplicationMenu();
  for (const window of BrowserWindow.getAllWindows()) {
    updateTrayMenu(window);
    taskbarStateCache.delete(window.id);
    const state = taskbarPlaybackStates.get(window.id);
    if (state) setTaskbarButtons(window, state);
  }
  return appLanguage;
});

ipcMain.handle("track:reveal", (_event, localUrl: string): boolean => {
  const source = resolveLibraryTrack(localUrl);
  if (!source) throw new Error("La pista ya no pertenece a una biblioteca registrada");
  shell.showItemInFolder(source.filePath);
  return true;
});

ipcMain.handle("track:trash", async (event, localUrl: string, title: string, trackId: string): Promise<LibraryResult | undefined> => {
  const source = resolveLibraryTrack(localUrl);
  if (!source) throw new Error("La pista ya no pertenece a una biblioteca registrada");
  const parentWindow = BrowserWindow.fromWebContents(event.sender);
  const confirmation: Electron.MessageBoxOptions = {
    type: "warning",
    title: nativeText("deleteMusicFile"),
    message: nativeText("moveTrackToTrash", { title: title || nativeText("thisTrack") }),
    detail: `${nativeText("deleteOriginalDetail")}\n\n${source.filePath}`,
    buttons: [nativeText("cancel"), nativeText("moveToTrash")],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  };
  const firstChoice = parentWindow
    ? await dialog.showMessageBox(parentWindow, confirmation)
    : await dialog.showMessageBox(confirmation);
  if (firstChoice.response !== 1) return undefined;

  try {
    await shell.trashItem(source.filePath);
  } catch (trashError) {
    const permanentConfirmation: Electron.MessageBoxOptions = {
      type: "warning",
      title: nativeText("trashUnavailable"),
      message: nativeText("locationNoTrash"),
      detail: `${nativeText("nasPermanentDetail")}\n\n${source.filePath}\n\n${formatError(trashError)}`,
      buttons: [nativeText("cancel"), nativeText("deletePermanently")],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    };
    const secondChoice = parentWindow
      ? await dialog.showMessageBox(parentWindow, permanentConfirmation)
      : await dialog.showMessageBox(permanentConfirmation);
    if (secondChoice.response !== 1) return undefined;
    await unlink(source.filePath);
  }

  if (typeof trackId === "string") await preferences.removeTrackFromAllPlaylists(trackId);
  return refreshLibraries([source.libraryFolder]);
});

ipcMain.handle("ui:set-scale", (event, scale: number) => {
  const safeScale = Math.max(0.8, Math.min(1.5, Number.isFinite(scale) ? scale : 1));
  event.sender.setZoomFactor(safeScale);
  return safeScale;
});

ipcMain.handle("audio:cancel-analysis", () => audioEnvelopeService.cancel());
ipcMain.handle("audio:analyze", async (event, localUrl: string) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window?.isVisible() || window.isMinimized()) return;
  const source = resolveLibraryTrack(localUrl);
  if (!source) return;
  // Prefer a prepared disk copy; otherwise this opt-in feature reads the source.
  const prepared = [...preparedCastTracks.values()].find((entry) => entry.sourcePath === source.filePath && existsSync(entry.filePath));
  const path = prepared?.filePath ?? source.filePath;
  const release = transcoder.holdFile(path);
  try { return await audioEnvelopeService.analyze(path); }
  finally { release(); }
});

ipcMain.handle("cast:devices", () => castController.listDevices());
ipcMain.handle("cast:state", async (_event, refreshVolume = true) => {
  const state = refreshVolume ? await castController.getFreshState() : castController.getState();
  syncActiveCastCache(state);
  return state;
});
ipcMain.on("cast:diagnostic", (_event, event: string, data?: Record<string, unknown>) => {
  castDiagnostics.record("renderer", String(event).slice(0, 80), data && typeof data === "object" ? data : {});
});
ipcMain.handle("cast:connect", async (_event, deviceId: string) => {
  if (preparedCastDeviceId !== deviceId) {
    castPrewarmGeneration += 1;
    preparedCastTracks.clear();
  }
  const state = await castController.connect(deviceId);
  preparedCastDeviceId = deviceId;
  return state;
});
ipcMain.handle("cast:track", (_event, track: CastTrack, startTimeSeconds?: number) => {
  const receiverHost = castController.getReceiverHost();
  const routedTrack = routeCastTrack(track, receiverHost, false);
  return castController.castTrack(routedTrack, startTimeSeconds);
});
ipcMain.handle("cast:queue", (_event, request: CastQueueRequest) => {
  upcomingCastTrackIds = request.tracks.slice(request.currentIndex + 1, request.currentIndex + 6).map((track) => track.id);
  protectUpcomingCastFiles();
  const receiverHost = castController.getReceiverHost();
  const tracks = request.tracks.map((track, index) =>
    routeCastTrack(track, receiverHost, index === request.currentIndex ? "selected" : index > request.currentIndex ? "future" : false));
  return castController.castQueue({ ...request, tracks });
});
ipcMain.handle("cast:queue-update", (_event, request: CastQueueRequest) => {
  upcomingCastTrackIds = request.tracks.slice(request.currentIndex + 1, request.currentIndex + 6).map((track) => track.id);
  protectUpcomingCastFiles();
  const receiverHost = castController.getReceiverHost();
  const tracks = request.tracks.map((track, index) => routeCastTrack(track, receiverHost, index > request.currentIndex ? "future" : false));
  return castController.updateQueue({ ...request, tracks });
});
ipcMain.handle("cast:queue-modes", (_event, request: CastQueueRequest) => {
  upcomingCastTrackIds = request.tracks.slice(request.currentIndex + 1, request.currentIndex + 6).map((track) => track.id);
  protectUpcomingCastFiles();
  const receiverHost = castController.getReceiverHost();
  const tracks = request.tracks.map((track, index) => routeCastTrack(track, receiverHost, index > request.currentIndex ? "future" : false));
  return castController.updateQueueModes({ ...request, tracks });
});
ipcMain.handle("cast:command", (_event, command: "play" | "pause", origin?: string) => castController.command(command, origin));
ipcMain.handle("cast:seek", (_event, seconds: number) => castController.seek(seconds));
ipcMain.handle("cast:volume", (_event, level: number) => castController.setVolume(level));
ipcMain.handle("cast:prewarm", async (event, tracks: CastTrack[]): Promise<number> => {
  const generation = ++castPrewarmGeneration;
  upcomingCastTrackIds = tracks.slice(0, 5).map((track) => track.id);
  protectUpcomingCastFiles();
  const deviceId = castController.getState().deviceId;
  const isCurrent = () => {
    const state = castController.getState();
    return generation === castPrewarmGeneration && deviceId !== undefined && state.connected && state.deviceId === deviceId;
  };
  const work = castPrewarmWork.then(async () => {
    let prepared = 0;
    for (const [index, track] of tracks.slice(0, 5).entries()) {
      if (!isCurrent()) break;
      if (index > 0) await new Promise((resolve) => setTimeout(resolve, 250));
      if (!isCurrent()) break;
      if (!track.castUrl) continue;
      const sourcePath = mediaServer.resolveFile(track.castUrl);
      if (!sourcePath) continue;
      try {
        const preferred = castController.getPreferredPrewarmDelivery(track);
        const prepareWav = castController.shouldPrewarmWav(track);
        if (!prepareWav && preferred !== "compatible"
          && track.fileExtension !== ".flac" && !track.contentType?.includes("flac")) continue;
        const startedAt = performance.now();
        const targetBits: 16 | 24 = track.bitsPerSample && track.bitsPerSample > 16 ? 24 : 16;
        const targetRate = Math.max(8_000, Math.min(48_000, Math.round(track.sampleRate ?? 48_000)));
        const mode = prepareWav ? "wav-lossless" : preferred === "compatible" ? "flac-compatible" : undefined;
        if (mode) {
          const filePath = mode === "wav-lossless"
            ? await transcoder.toWav(sourcePath, 16, track.sampleRate, targetRate)
            : await transcoder.toCompatibleFlac(sourcePath, targetBits, targetRate);
          if (!isCurrent()) break;
          rememberPreparedCastTrack(track, sourcePath, filePath, mode, mode === "wav-lossless" ? 16 : targetBits, targetRate);
          castDiagnostics.record("main", "cast-prewarm-conversion-ready", {
            trackId: track.id, deliveryMode: mode, elapsedMilliseconds: Math.round(performance.now() - startedAt)
          });
          if (preferred !== "original" && !event.sender.isDestroyed()) event.sender.send("cast:conversion-ready", deviceId);
        } else {
          const result = await transcoder.prepareFlac(sourcePath);
          if (!isCurrent()) break;
          rememberPreparedCastTrack(track, sourcePath, result.filePath, result.repacked ? "flac-repacked" : "flac-cached", track.bitsPerSample, track.sampleRate);
        }
        prepared += 1;
      } catch (error) {
        console.warn(`No se pudo precalentar ${track.title}`, error);
      }
    }
    return prepared;
  });
  castPrewarmWork = work.then(() => undefined, () => undefined);
  return work;
});
ipcMain.handle("local:prepare-track", async (_event, track: CastTrack): Promise<string> => {
  const sourcePath = mediaServer.resolveFile(track.localUrl);
  if (!sourcePath) throw new Error("The local source file could not be resolved");
  const targetBits = track.bitsPerSample && track.bitsPerSample > 16 ? 24 : 16;
  const wavPath = await transcoder.toWav(sourcePath, targetBits, track.sampleRate);
  return mediaServer.register(wavPath).localUrl;
});
ipcMain.handle("cast:disconnect", () => {
  castPrewarmGeneration += 1;
  preparedCastTracks.clear();
  preparedCastDeviceId = undefined;
  transcoder.setActiveFile(undefined);
  return castController.disconnect();
});
ipcMain.handle("media:last-access", () => mediaServer.getLastMediaAccess());
ipcMain.handle("lyrics:get", (_event, track) => lyricsService.getSyncedLyrics(track));
ipcMain.on("playback:taskbar-state", (event, state: TaskbarPlaybackState) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (window) setTaskbarButtons(window, state);
});
ipcMain.handle("playlist:list", () => preferences.getPlaylists());
ipcMain.handle("playlist:create", async (_event, name: string) => {
  await preferences.createPlaylist(name);
  return preferences.getPlaylists();
});
ipcMain.handle("playlist:update", async (_event, id: string, changes: { name?: string; artworkDataUrl?: string | null }) => {
  await preferences.updatePlaylist(id, changes);
  return preferences.getPlaylists();
});
ipcMain.handle("playlist:choose-artwork", async (event): Promise<string | undefined> => {
  const parentWindow = BrowserWindow.fromWebContents(event.sender);
  const options: Electron.OpenDialogOptions = {
    title: nativeText("selectPlaylistArtwork"),
    properties: ["openFile"],
    filters: [{ name: nativeText("images"), extensions: ["png", "jpg", "jpeg"] }]
  };
  const selection = parentWindow
    ? await dialog.showOpenDialog(parentWindow, options)
    : await dialog.showOpenDialog(options);
  const imagePath = selection.filePaths[0];
  if (selection.canceled || !imagePath) return undefined;
  const source = nativeImage.createFromPath(imagePath);
  if (source.isEmpty()) throw new Error("No se pudo leer la imagen seleccionada");
  const size = source.getSize();
  const side = Math.min(size.width, size.height);
  const square = source.crop({
    x: Math.floor((size.width - side) / 2),
    y: Math.floor((size.height - side) / 2),
    width: side,
    height: side
  });
  return square.resize({ width: 512, height: 512, quality: "good" }).toDataURL();
});
ipcMain.handle("playlist:delete", async (_event, id: string) => {
  await preferences.deletePlaylist(id);
  return preferences.getPlaylists();
});
ipcMain.handle("playlist:add-track", async (_event, playlistId: string, trackId: string) => {
  await preferences.addTrackToPlaylist(playlistId, trackId);
  return preferences.getPlaylists();
});
ipcMain.handle("playlist:remove-track", async (_event, playlistId: string, trackId: string) => {
  await preferences.removeTrackFromPlaylist(playlistId, trackId);
  return preferences.getPlaylists();
});

app.on("second-instance", () => {
  const window = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed());
  if (!window) return;
  window.show();
  if (window.isMinimized()) window.restore();
  window.focus();
});

if (hasSingleInstanceLock) app.whenReady().then(async () => {
  installApplicationMenu();
  registerMediaShortcuts();
  preferences = new PreferencesStore(app.getPath("userData"));
  await preferences.load();
  lyricsService.setSaveLyricsLocally(preferences.getSaveLyricsLocally());
  installApplicationMenu();
  libraryManager = new LibraryManager(app.getPath("userData"), mediaServer);
  if (preferences.getLibraryFolders().length === 0) {
    const recoveredFolders = await libraryManager.getCachedFolders();
    if (recoveredFolders.length > 0) await preferences.setLibraryFolders(recoveredFolders);
  }
  libraryWatcher = new LibraryWatcher((folder) => {
    void refreshLibraries([folder]).then((result) => {
      if (!result.changed) return;
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send("library:updated", result);
    }).catch((error) => console.warn("No se pudo actualizar la biblioteca observada", error));
  });
  libraryWatcher.setFolders(preferences.getLibraryFolders());
  await createWindow();
});
app.on("window-all-closed", () => {
  mediaServer.stop();
  castController.destroy();
  libraryWatcher?.destroy();
  if (process.platform !== "darwin") app.quit();
});
app.on("before-quit", () => { isQuitting = true; });
app.on("will-quit", () => { globalShortcut.unregisterAll(); });
app.on("activate", () => {
  const window = BrowserWindow.getAllWindows()[0];
  if (!window) void createWindow();
  else {
    window.show();
    if (window.isMinimized()) window.restore();
    window.focus();
  }
});

function registerMediaShortcuts(): void {
  const shortcuts: Array<[string, PlaybackCommand]> = [
    ["MediaPlayPause", "toggle"],
    ["MediaNextTrack", "next"],
    ["MediaPreviousTrack", "previous"]
  ];
  const results = shortcuts.map(([accelerator, command]) => globalShortcut.register(accelerator, () => {
    const window = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed());
    window?.webContents.send("playback:taskbar-command", command);
  }));
  mediaShortcutsRegistered = results.every(Boolean);
  if (!mediaShortcutsRegistered) {
    console.warn("Windows no entregó todas las teclas multimedia a Flac Cast; otra aplicación puede tenerlas registradas.");
  }
}

function sendApplicationMenuCommand(command: ApplicationMenuCommand): void {
  const window = BrowserWindow.getFocusedWindow()
    ?? BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed());
  if (!window || window.isDestroyed()) return;
  if (!window.isVisible()) window.show();
  if (window.isMinimized()) window.restore();
  window.focus();
  window.webContents.send("app:menu-command", command);
}

function installApplicationMenu(): void {
  const command = (value: ApplicationMenuCommand) => () => sendApplicationMenuCommand(value);
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: nativeText("menuFile"),
      submenu: [
        { label: nativeText("menuAddLibrary"), accelerator: "CmdOrCtrl+Shift+O", click: command("add-library") },
        { label: nativeText("menuRefreshLibrary"), accelerator: "F5", click: command("refresh-library") },
        { type: "separator" },
        {
          label: nativeText("quit"),
          click: () => {
            isQuitting = true;
            app.quit();
          }
        }
      ]
    },
    {
      label: nativeText("menuPlayback"),
      submenu: [
        { label: nativeText("menuPlayPause"), accelerator: "CmdOrCtrl+Space", click: command("toggle-playback") },
        { label: nativeText("previousTrack"), accelerator: "CmdOrCtrl+Left", click: command("previous-track") },
        { label: nativeText("nextTrack"), accelerator: "CmdOrCtrl+Right", click: command("next-track") },
        { type: "separator" },
        { label: nativeText("menuShuffle"), click: command("toggle-shuffle") },
        { label: nativeText("menuRepeat"), click: command("cycle-repeat") }
      ]
    },
    {
      label: nativeText("menuView"),
      submenu: [
        { label: nativeText("menuTracks"), accelerator: "CmdOrCtrl+1", click: command("view-tracks") },
        { label: nativeText("menuAlbums"), accelerator: "CmdOrCtrl+2", click: command("view-albums") },
        { label: nativeText("menuArtists"), accelerator: "CmdOrCtrl+3", click: command("view-artists") },
        { label: nativeText("menuPlaylists"), accelerator: "CmdOrCtrl+4", click: command("view-playlists") },
        { label: nativeText("menuAbout"), click: command("view-about") },
        { type: "separator" },
        { role: "togglefullscreen", label: nativeText("menuFullscreen") }
      ]
    },
    {
      label: nativeText("menuOptions"),
      submenu: [
        { label: nativeText("menuLibraries"), click: command("show-libraries") },
        { label: nativeText("menuPlayerColors"), click: command("show-player-colors") },
        { type: "separator" },
        {
          label: nativeText("menuSaveLyricsLocally"),
          type: "checkbox",
          checked: preferences?.getSaveLyricsLocally() ?? true,
          click: (item) => {
            lyricsService.setSaveLyricsLocally(item.checked);
            void preferences?.setSaveLyricsLocally(item.checked);
          }
        },
        {
          label: nativeText("menuOpenLyricsFolder"),
          click: () => void lyricsService.ensureLyricsFolder()
            .then((folder) => shell.openPath(folder))
            .then((error) => { if (error) console.warn("No se pudo abrir la carpeta de letras", error); })
        },
        { type: "separator" },
        {
          label: nativeText("menuDisplay"),
          submenu: [
            { label: nativeText("menuDisplayAuto"), click: command("display-auto") },
            { label: nativeText("menuDisplaySdr"), click: command("display-sdr") },
            { label: nativeText("menuDisplayHdr"), click: command("display-hdr") }
          ]
        },
        {
          label: nativeText("menuLanguage"),
          submenu: [
            { label: "English", click: command("language-en") },
            { label: "Español", click: command("language-es") }
          ]
        }
      ]
    },
    {
      label: nativeText("menuHelp"),
      submenu: [
        { label: nativeText("menuAboutFlacCast"), click: command("view-about") },
        { label: nativeText("menuCheckUpdates"), enabled: !checkingForUpdates,
          click: () => void checkForApplicationUpdates().catch((error) => console.warn("[updates]", error)) },
        { label: nativeText("menuRepository"), click: () => void shell.openExternal("https://github.com/vicemora97/flac-cast") }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function getLibraryResult(): Promise<LibraryResult> {
  const folders = preferences.getLibraryFolders();
  return {
    folder: folders[0],
    folders,
    tracks: await libraryManager.loadCached(folders)
  };
}

async function refreshLibraries(foldersToRefresh: string[]): Promise<LibraryResult> {
  setLibraryActivity(true);
  const folders = preferences.getLibraryFolders();
  const unavailableFolders: string[] = [];
  let changed = false;
  try {
    for (const folder of foldersToRefresh.filter((item) => folders.some((folder) => sameFolder(folder, item)))) {
      try {
        const refresh = await libraryManager.refresh(folder);
        changed ||= refresh.changed;
      } catch (error) {
        if (error instanceof LibraryUnavailableError) unavailableFolders.push(folder);
        else throw error;
      }
    }
    return {
      folder: folders[0],
      folders,
      tracks: await libraryManager.loadCached(folders),
      cacheUsed: unavailableFolders.length > 0,
      unavailableFolders,
      changed,
      refreshWarning: unavailableFolders.length > 0 ? "Algunas bibliotecas no están disponibles; se muestra su índice guardado" : undefined
    };
  } finally {
    setLibraryActivity(false);
  }
}

function setLibraryActivity(active: boolean): void {
  libraryActivityCount = Math.max(0, libraryActivityCount + (active ? 1 : -1));
  const isActive = libraryActivityCount > 0;
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send("library:activity", isActive);
}

function sameFolder(a: string, b: string): boolean {
  return a.replace(/[\\/]+$/, "").localeCompare(b.replace(/[\\/]+$/, ""), undefined, { sensitivity: "accent" }) === 0;
}

function rememberPreparedCastTrack(
  track: CastTrack,
  sourcePath: string,
  filePath: string,
  deliveryMode: CastDeliveryMode,
  bits?: number,
  sampleRate?: number
): void {
  preparedCastTracks.delete(track.id);
  preparedCastTracks.set(track.id, { sourcePath, filePath, deliveryMode, bits, sampleRate });
  protectUpcomingCastFiles();
  while (preparedCastTracks.size > 16) {
    const oldestTrackId = preparedCastTracks.keys().next().value;
    if (typeof oldestTrackId !== "string") break;
    preparedCastTracks.delete(oldestTrackId);
  }
}

function protectUpcomingCastFiles(): void {
  transcoder.setUpcomingFiles(upcomingCastTrackIds.flatMap((id) => preparedCastTracks.get(id)?.filePath ?? []));
}

function routeCastTrack(track: CastTrack, receiverHost: string | undefined, usePrepared: false | "selected" | "future"): CastTrack {
  const originalCastUrl = mediaServer.routeForReceiver(track.castUrl, receiverHost);
  const routed: CastTrack = {
    ...track,
    castUrl: originalCastUrl,
    castArtworkUrl: mediaServer.routeForReceiver(track.castArtworkUrl, receiverHost),
    castDeliveryMode: track.fileExtension === ".flac" || track.contentType?.includes("flac") ? "flac-original" : "original",
    castDeliveryBits: track.bitsPerSample,
    castDeliverySampleRate: track.sampleRate
  };
  if (!usePrepared || !track.castUrl) return routed;
  const selected = usePrepared === "selected";
  const needsConversion = !castController.canQueueOriginal(track);
  if (usePrepared === "future" && needsConversion) routed.castRequiresPreparation = true;

  const sourcePath = mediaServer.resolveFile(track.castUrl);
  if (!selected && sourcePath && (track.fileExtension === ".flac" || track.contentType?.includes("flac"))) {
    routed.castUrl = mediaServer.register(sourcePath, receiverHost, { sanitizeFlac: true }).castUrl;
  }
  // Only publish cache URLs for the bounded protected look-ahead window.
  // Later items retain a stable source route even when cache files are evicted.
  if (!selected && !upcomingCastTrackIds.includes(track.id)) return routed;
  const prepared = preparedCastTracks.get(track.id);
  if (!sourcePath || prepared?.sourcePath !== sourcePath) return routed;
  const converted = prepared.deliveryMode === "wav-lossless" || prepared.deliveryMode === "flac-compatible";
  if ((selected || needsConversion) && !converted) return routed;
  if (!needsConversion && converted) return routed;
  if (converted && prepared.deliveryMode !== (castController.getPreferredPrewarmDelivery(track) === "wav"
    ? "wav-lossless" : "flac-compatible")) return routed;
  if (!existsSync(prepared.filePath)) {
    preparedCastTracks.delete(track.id);
    return routed;
  }
  const endpoint = mediaServer.register(prepared.filePath, receiverHost, { immutable: true });
  if (!endpoint.castUrl) return routed;
  if (selected) transcoder.setActiveFile(prepared.filePath);
  return {
    ...routed,
    castUrl: endpoint.castUrl,
    castOriginalUrl: originalCastUrl,
    castOriginalContentType: track.contentType,
    castRequiresPreparation: false,
    contentType: prepared.deliveryMode === "wav-lossless" ? "audio/wav" : "audio/flac",
    castDeliveryMode: prepared.deliveryMode,
    castDeliveryBits: prepared.bits,
    castDeliverySampleRate: prepared.sampleRate
  };
}

function syncActiveCastCache(state: { connected: boolean; currentTrackId?: string; deliveryMode?: CastDeliveryMode }): void {
  if (!state.connected) {
    transcoder.setActiveFile(undefined);
    return;
  }
  // Original-quality FLAC may still be a prepared file. Protect it after
  // a native queue transition moves it out of the upcoming window.
  const prepared = state.currentTrackId ? preparedCastTracks.get(state.currentTrackId) : undefined;
  transcoder.setActiveFile(prepared && existsSync(prepared.filePath) ? prepared.filePath : undefined);
}

function resolveLibraryTrack(localUrl: string): { filePath: string; libraryFolder: string } | undefined {
  if (typeof localUrl !== "string") return undefined;
  const registeredFile = mediaServer.resolveFile(localUrl);
  if (!registeredFile) return undefined;
  const filePath = resolve(registeredFile);
  for (const libraryFolder of preferences.getLibraryFolders()) {
    const folderPath = resolve(libraryFolder);
    const pathWithinFolder = relative(folderPath, filePath);
    if (pathWithinFolder && pathWithinFolder !== ".." && !pathWithinFolder.startsWith(`..${sep}`) && !isAbsolute(pathWithinFolder)) {
      return { filePath, libraryFolder };
    }
  }
  return undefined;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function setTaskbarButtons(window: BrowserWindow, state: TaskbarPlaybackState): boolean {
  if (process.platform !== "win32" || window.isDestroyed()) return false;
  taskbarPlaybackStates.set(window.id, state);
  const signature = JSON.stringify(state);
  if (taskbarStateCache.get(window.id) === signature) return true;
  const assets = join(app.getAppPath(), "assets");
  const icon = (fileName: string) => {
    let image = taskbarIconCache.get(fileName);
    if (!image) {
      image = nativeImage.createFromPath(join(assets, fileName));
      taskbarIconCache.set(fileName, image);
    }
    return image;
  };
  const send = (command: PlaybackCommand) => {
    if (!window.isDestroyed()) window.webContents.send("playback:taskbar-command", command);
  };
  const applied = window.setThumbarButtons([
    {
      tooltip: nativeText("previousTrack"),
      icon: icon("thumbar-previous.png"),
      flags: state.canGoPrevious ? [] : ["disabled"],
      click: () => send("previous")
    },
    {
      tooltip: state.isPlaying ? nativeText("pause") : nativeText("play"),
      icon: icon(state.isPlaying ? "thumbar-pause.png" : "thumbar-play.png"),
      flags: state.hasTrack ? [] : ["disabled"],
      click: () => send("toggle")
    },
    {
      tooltip: nativeText("nextTrack"),
      icon: icon("thumbar-next.png"),
      flags: state.canGoNext ? [] : ["disabled"],
      click: () => send("next")
    }
  ]);
  if (applied) taskbarStateCache.set(window.id, signature);
  if (!applied) console.warn("Windows rechazó la actualización de los controles de la barra de tareas");
  return applied;
}

function createTray(window: BrowserWindow): void {
  if (tray) {
    updateTrayMenu(window);
    return;
  }
  tray = new Tray(nativeImage.createFromPath(join(app.getAppPath(), "assets", "icon.png")));
  tray.setToolTip("Flac Cast");
  updateTrayMenu(window);
}

function updateTrayMenu(window: BrowserWindow): void {
  if (!tray) return;
  const showWindow = () => {
    if (window.isDestroyed()) return;
    window.show();
    if (window.isMinimized()) window.restore();
    window.focus();
  };
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: nativeText("openFlacCast"), click: showWindow },
    { type: "separator" },
    {
      label: nativeText("quit"),
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]));
  tray.removeAllListeners("click");
  tray.on("click", showWindow);
}

type NativeTextKey = "selectMusicFolder" | "deleteMusicFile" | "moveTrackToTrash" | "thisTrack" | "deleteOriginalDetail"
  | "cancel" | "moveToTrash" | "trashUnavailable" | "locationNoTrash" | "nasPermanentDetail" | "deletePermanently"
  | "selectPlaylistArtwork" | "images" | "previousTrack" | "nextTrack" | "pause" | "play" | "openFlacCast" | "quit"
  | "uninstallFlacCast" | "confirmUninstall" | "uninstallDetail" | "uninstall"
  | "menuFile" | "menuAddLibrary" | "menuRefreshLibrary" | "menuPlayback" | "menuPlayPause" | "menuShuffle" | "menuRepeat"
  | "menuView" | "menuTracks" | "menuAlbums" | "menuArtists" | "menuPlaylists" | "menuAbout" | "menuFullscreen"
  | "menuOptions" | "menuLibraries" | "menuPlayerColors" | "menuSaveLyricsLocally" | "menuOpenLyricsFolder"
  | "menuDisplay" | "menuDisplayAuto" | "menuDisplaySdr" | "menuDisplayHdr"
  | "menuLanguage" | "menuHelp" | "menuAboutFlacCast" | "menuRepository" | "menuCheckUpdates";

function nativeText(key: NativeTextKey, variables: Record<string, string> = {}): string {
  const english: Record<NativeTextKey, string> = {
    selectMusicFolder: "Select a music folder", deleteMusicFile: "Delete music file", moveTrackToTrash: "Move “{title}” to the Recycle Bin?",
    thisTrack: "this track", deleteOriginalDetail: "This deletes the original file, not only its Flac Cast entry.", cancel: "Cancel",
    moveToTrash: "Move to Recycle Bin", trashUnavailable: "The Recycle Bin is unavailable",
    locationNoTrash: "This location cannot move the file to the Recycle Bin.",
    nasPermanentDetail: "This commonly occurs with network or NAS folders. If you continue, the file will be deleted permanently.",
    deletePermanently: "Delete permanently", selectPlaylistArtwork: "Select playlist artwork", images: "Images",
    previousTrack: "Previous track", nextTrack: "Next track", pause: "Pause", play: "Play", openFlacCast: "Open Flac Cast", quit: "Quit",
    uninstallFlacCast: "Uninstall Flac Cast", confirmUninstall: "Uninstall Flac Cast from this PC?",
    uninstallDetail: "Playback will stop and Windows will remove the application. Your music files will not be modified.", uninstall: "Uninstall",
    menuFile: "File", menuAddLibrary: "Add music folder…", menuRefreshLibrary: "Refresh library", menuPlayback: "Playback",
    menuPlayPause: "Play / Pause", menuShuffle: "Toggle shuffle", menuRepeat: "Change repeat mode", menuView: "View",
    menuTracks: "Tracks", menuAlbums: "Albums", menuArtists: "Artists", menuPlaylists: "Playlists", menuAbout: "About",
    menuFullscreen: "Full screen", menuOptions: "Options", menuLibraries: "Music libraries", menuPlayerColors: "Player colors…",
    menuSaveLyricsLocally: "Save downloaded lyrics locally", menuOpenLyricsFolder: "Open lyrics folder",
    menuDisplay: "Display mode", menuDisplayAuto: "Automatic", menuDisplaySdr: "SDR", menuDisplayHdr: "HDR",
    menuLanguage: "Language", menuHelp: "Help", menuAboutFlacCast: "About Flac Cast", menuRepository: "GitHub repository",
    menuCheckUpdates: "Check for updates…"
  };
  const spanish: Record<NativeTextKey, string> = {
    selectMusicFolder: "Selecciona tu carpeta de música", deleteMusicFile: "Eliminar archivo de música", moveTrackToTrash: "¿Mover “{title}” a la Papelera?",
    thisTrack: "esta canción", deleteOriginalDetail: "Se eliminará el archivo original, no solo su entrada en Flac Cast.", cancel: "Cancelar",
    moveToTrash: "Mover a la Papelera", trashUnavailable: "La Papelera no está disponible",
    locationNoTrash: "Esta ubicación no permite mover el archivo a la Papelera.",
    nasPermanentDetail: "Esto suele ocurrir con carpetas de red o NAS. Si continúas, el archivo se eliminará permanentemente.",
    deletePermanently: "Eliminar permanentemente", selectPlaylistArtwork: "Selecciona una portada para la playlist", images: "Imágenes",
    previousTrack: "Canción anterior", nextTrack: "Canción siguiente", pause: "Pausar", play: "Reproducir", openFlacCast: "Abrir Flac Cast", quit: "Salir",
    uninstallFlacCast: "Desinstalar Flac Cast", confirmUninstall: "¿Desinstalar Flac Cast de este PC?",
    uninstallDetail: "La reproducción se detendrá y Windows eliminará la aplicación. Tus archivos de música no serán modificados.", uninstall: "Desinstalar",
    menuFile: "Archivo", menuAddLibrary: "Agregar carpeta de música…", menuRefreshLibrary: "Actualizar biblioteca", menuPlayback: "Reproducción",
    menuPlayPause: "Reproducir / Pausar", menuShuffle: "Alternar aleatorio", menuRepeat: "Cambiar modo de repetición", menuView: "Ver",
    menuTracks: "Canciones", menuAlbums: "Álbumes", menuArtists: "Artistas", menuPlaylists: "Playlists", menuAbout: "Acerca de",
    menuFullscreen: "Pantalla completa", menuOptions: "Opciones", menuLibraries: "Bibliotecas de música", menuPlayerColors: "Colores del reproductor…",
    menuSaveLyricsLocally: "Guardar letras descargadas localmente", menuOpenLyricsFolder: "Abrir carpeta de letras",
    menuDisplay: "Modo de pantalla", menuDisplayAuto: "Automático", menuDisplaySdr: "SDR", menuDisplayHdr: "HDR",
    menuLanguage: "Idioma", menuHelp: "Ayuda", menuAboutFlacCast: "Acerca de Flac Cast", menuRepository: "Repositorio de GitHub",
    menuCheckUpdates: "Buscar actualizaciones…"
  };
  return Object.entries(variables).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, value),
    (appLanguage === "es" ? spanish : english)[key]
  );
}
