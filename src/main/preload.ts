import { contextBridge, ipcRenderer } from "electron";
import type { HiresApi } from "../shared/contracts.js";

const api: HiresApi = {
  analyzeAudio: (localUrl) => ipcRenderer.invoke("audio:analyze", localUrl),
  cancelAudioAnalysis: () => ipcRenderer.invoke("audio:cancel-analysis"),
  onPlayerVisualVisibility: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, visible: boolean) => listener(visible);
    ipcRenderer.on("player:visual-visibility", handler);
    return () => ipcRenderer.removeListener("player:visual-visibility", handler);
  },
  getAppVersion: () => ipcRenderer.invoke("app:version"),
  canUninstallApp: () => ipcRenderer.invoke("app:can-uninstall"),
  uninstallApp: () => ipcRenderer.invoke("app:uninstall"),
  openRepository: () => ipcRenderer.invoke("app:open-repository"),
  openProjectPage: (page) => ipcRenderer.invoke("app:open-project-page", page),
  searchGoogle: (query) => ipcRenderer.invoke("app:search-google", query),
  openLyricsContribution: () => ipcRenderer.invoke("lyrics:open-contribution"),
  setLanguage: (language) => ipcRenderer.invoke("app:set-language", language),
  setUiScale: (scale) => ipcRenderer.invoke("ui:set-scale", scale),
  loadSavedLibrary: () => ipcRenderer.invoke("library:saved"),
  refreshLibrary: () => ipcRenderer.invoke("library:refresh"),
  chooseLibrary: () => ipcRenderer.invoke("library:choose"),
  removeLibrary: (folder) => ipcRenderer.invoke("library:remove", folder),
  revealTrack: (localUrl) => ipcRenderer.invoke("track:reveal", localUrl),
  trashTrack: (localUrl, title, trackId) => ipcRenderer.invoke("track:trash", localUrl, title, trackId),
  onLibraryUpdated: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, result: Parameters<typeof listener>[0]) => listener(result);
    ipcRenderer.on("library:updated", handler);
    return () => ipcRenderer.removeListener("library:updated", handler);
  },
  onLibraryActivity: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, active: boolean) => listener(active);
    ipcRenderer.on("library:activity", handler);
    return () => ipcRenderer.removeListener("library:activity", handler);
  },
  getCastDevices: () => ipcRenderer.invoke("cast:devices"),
  getCastState: (refreshVolume) => ipcRenderer.invoke("cast:state", refreshVolume),
  connectCast: (deviceId) => ipcRenderer.invoke("cast:connect", deviceId),
  castTrack: (track, startTimeSeconds) => ipcRenderer.invoke("cast:track", track, startTimeSeconds),
  castQueue: (request) => ipcRenderer.invoke("cast:queue", request),
  updateCastQueue: (request) => ipcRenderer.invoke("cast:queue-update", request),
  updateCastQueueModes: (request) => ipcRenderer.invoke("cast:queue-modes", request),
  castCommand: (command, origin) => ipcRenderer.invoke("cast:command", command, origin),
  castSeek: (seconds) => ipcRenderer.invoke("cast:seek", seconds),
  castVolume: (level) => ipcRenderer.invoke("cast:volume", level),
  prewarmCastTracks: (tracks) => ipcRenderer.invoke("cast:prewarm", tracks),
  onCastConversionReady: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, deviceId: string) => listener(deviceId);
    ipcRenderer.on("cast:conversion-ready", handler);
    return () => ipcRenderer.removeListener("cast:conversion-ready", handler);
  },
  prepareLocalTrack: (track) => ipcRenderer.invoke("local:prepare-track", track),
  disconnectCast: () => ipcRenderer.invoke("cast:disconnect"),
  getMediaAccess: () => ipcRenderer.invoke("media:last-access"),
  logCastDiagnostic: (event, data) => ipcRenderer.send("cast:diagnostic", event, data),
  getLyrics: (track) => ipcRenderer.invoke("lyrics:get", track),
  setTaskbarPlaybackState: (state) => ipcRenderer.send("playback:taskbar-state", state),
  onTaskbarPlaybackCommand: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, command: Parameters<typeof listener>[0]) => listener(command);
    ipcRenderer.on("playback:taskbar-command", handler);
    return () => ipcRenderer.removeListener("playback:taskbar-command", handler);
  },
  onApplicationMenuCommand: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, command: Parameters<typeof listener>[0]) => listener(command);
    ipcRenderer.on("app:menu-command", handler);
    return () => ipcRenderer.removeListener("app:menu-command", handler);
  },
  getPlaylists: () => ipcRenderer.invoke("playlist:list"),
  createPlaylist: (name) => ipcRenderer.invoke("playlist:create", name),
  updatePlaylist: (id, changes) => ipcRenderer.invoke("playlist:update", id, changes),
  choosePlaylistArtwork: () => ipcRenderer.invoke("playlist:choose-artwork"),
  deletePlaylist: (id) => ipcRenderer.invoke("playlist:delete", id),
  addTrackToPlaylist: (playlistId, trackId) => ipcRenderer.invoke("playlist:add-track", playlistId, trackId),
  removeTrackFromPlaylist: (playlistId, trackId) => ipcRenderer.invoke("playlist:remove-track", playlistId, trackId)
};

contextBridge.exposeInMainWorld("hires", api);
