import Bonjour = require("bonjour-service");
import { randomUUID } from "node:crypto";
import { diagnosticMediaId } from "./cast-diagnostics.js";
import { Client, DefaultMediaReceiver, type CastMediaStatus } from "castv2-client";
import type { CastDeliveryMode, CastDevice, CastQueueRequest, CastState, CastTrack } from "../shared/contracts.js";

export const FLAC_CAST_PRODUCTION_RECEIVER_APP_ID = "C56EBBCB";
export const FLAC_CAST_DEVELOPMENT_RECEIVER_APP_ID = "843A0FF9";

function createFlacCastMediaReceiver(appId: string): typeof DefaultMediaReceiver {
  return class FlacCastMediaReceiver extends DefaultMediaReceiver {
    static readonly APP_ID = appId;
  };
}

type KnownDevice = CastDevice & { host: string; lastSeen: number };
type LosslessFallback = (track: CastTrack, targetBits: 16 | 24, targetSampleRate: number) => Promise<string>;
type CompatibleFlacFallback = (track: CastTrack, targetBits: 16 | 24, targetSampleRate: number) => Promise<string>;
type PreparedFlac = { url: string; repacked: boolean; cached: boolean };
type FlacPreparer = (track: CastTrack) => Promise<PreparedFlac>;
type ReceiverStatus = { volume?: { level?: number; muted?: boolean } };
type ClientWithReceiverController = Client & { receiver?: unknown };
type QueueModeState = {
  repeatMode: NonNullable<CastState["repeatMode"]>;
  shuffle: boolean;
};
type QueueModeIntent = QueueModeState & { protectedUntil: number };
type QueueLoadResult = boolean | "skipped";
export type PreferredCastDelivery = "original" | "compatible" | "wav";

export class CastController {
  private readonly devices = new Map<string, KnownDevice>();
  private readonly bonjour: Bonjour;
  private readonly browser: Bonjour.Browser;
  private client?: Client;
  private player?: DefaultMediaReceiver;
  private state: CastState = { connected: false };
  private stateUpdatedAt = Date.now();
  private volumeRefresh?: Promise<void>;
  private lastLoadedContent?: { contentId: string; contentType: string };
  private recoveryInProgress = false;
  private queueAllowed = true;
  private queueMutation = Promise.resolve();
  private queueGeneration = 0;
  private activeQueueGeneration = 0;
  private pendingQueueCommand?: { player: DefaultMediaReceiver; settled: Promise<void> };
  private queueModeIntent?: QueueModeIntent;
  private queuePreparationBlocked = false;
  private readonly receiverProfiles = new Map<string, Map<string, PreferredCastDelivery>>();
  private lastStatusDiagnosticSignature = "";

  constructor(
    private readonly prepareFlac: FlacPreparer,
    private readonly createLosslessFallback: LosslessFallback,
    private readonly createCompatibleFlac: CompatibleFlacFallback,
    private readonly reportDiagnostic: (event: string, data: Record<string, unknown>) => void = () => undefined,
    private readonly receiverAppId = FLAC_CAST_PRODUCTION_RECEIVER_APP_ID
  ) {
    this.bonjour = new Bonjour({}, (error: Error) => {
      this.state = { ...this.state, error: `No se pudo usar mDNS: ${error.message}` };
    });
    this.browser = this.bonjour.find({ type: "googlecast", protocol: "tcp" }, (service) => this.remember(service));
    // Windows puede emitir `down` desde una interfaz virtual aunque el mismo
    // receptor siga visible por Wi-Fi. La caducidad temporal lo elimina luego.
    this.browser.on("txt-update", (service) => this.remember(service));
    this.browser.on("srv-update", (service) => this.remember(service));
  }

  listDevices(): CastDevice[] {
    // `bonjour-service` no vuelve a emitir `up` cuando una respuesta mDNS
    // corresponde a un servicio que ya tiene en su caché. Sincronizamos esa
    // caché antes de caducar nuestra lista para que un dispositivo conectado
    // durante más de 90 segundos no desaparezca al terminar una sesión Cast.
    for (const service of this.browser.services) this.remember(service);

    // Fuerza una nueva consulta para receptores que se encendieron después.
    this.browser.update();
    const cutoff = Date.now() - 90_000;
    for (const [id, device] of this.devices) {
      if (device.lastSeen < cutoff) this.devices.delete(id);
    }
    return [...this.devices.values()]
      .map(({ id, name, model }) => ({ id, name, model }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  getState(): CastState {
    const state = { ...this.state, queuePreparationBlocked: this.state.queueActive === true && this.queuePreparationBlocked };
    if (state.playerState === "PLAYING" && state.currentTime != null) {
      const elapsed = (Date.now() - this.stateUpdatedAt) / 1000;
      state.currentTime = Math.min(state.duration ?? Number.POSITIVE_INFINITY, state.currentTime + elapsed);
    }
    return state;
  }

  getReceiverHost(): string | undefined {
    return this.state.deviceId ? this.devices.get(this.state.deviceId)?.host : undefined;
  }

  getPreferredPrewarmDelivery(track: CastTrack): PreferredCastDelivery {
    return this.learnedDelivery(track) ?? "original";
  }

  canQueueOriginal(track: CastTrack): boolean {
    const preferred = this.learnedDelivery(track);
    return preferred === "original" || (preferred === undefined && !isAiff(track));
  }

  shouldPrewarmWav(track: CastTrack): boolean {
    const preferred = this.learnedDelivery(track);
    // Also prepare a standby WAV for an unfamiliar AIFF. It can be reused
    // after a failed original probe, but doesn't replace a playable original.
    return preferred === "wav" || (preferred === undefined && isAiff(track));
  }

  async getFreshState(): Promise<CastState> {
    this.volumeRefresh ??= this.refreshVolume().finally(() => { this.volumeRefresh = undefined; });
    await this.volumeRefresh;
    return this.getState();
  }

  async connect(deviceId: string): Promise<CastState> {
    const device = this.devices.get(deviceId);
    if (!device) throw new Error("El dispositivo ya no está disponible. Actualiza la búsqueda.");
    if (this.state.connected && this.state.deviceId === deviceId && this.player) return this.getState();

    await this.disconnect(false);
    const client = new Client();
    this.client = client;
    try {
      await withTimeout(new Promise<void>((resolve, reject) => {
        const onInitialError = (error: Error) => reject(error);
        client.once("error", onInitialError);
        client.connect(device.host, () => {
          client.removeListener("error", onInitialError);
          resolve();
        });
      }), 8_000, "Tiempo de conexión agotado");

      client.on("error", (error: Error) => {
        if (this.client === client) this.invalidateSession(error.message);
      });
      client.on("status", (status: ReceiverStatus) => {
        if (this.client === client) this.applyReceiverStatus(status);
      });

      let player: DefaultMediaReceiver;
      let customReceiver = false;
      try {
        const receiverType = createFlacCastMediaReceiver(this.receiverAppId);
        player = await this.launchReceiver(client, receiverType, "Flac Cast", this.receiverAppId);
        customReceiver = true;
        this.reportDiagnostic("receiver-launched", { appId: this.receiverAppId, receiver: "custom" });
      } catch (customReceiverError) {
        // Unpublished receivers are available only on devices registered in
        // the Cast Developer Console. Keep all other devices usable while the
        // custom receiver is being tested and during a staged rollout.
        this.reportDiagnostic("receiver-launch-fallback", {
          appId: this.receiverAppId,
          error: customReceiverError instanceof Error ? customReceiverError.message : String(customReceiverError)
        });
        const receiverFallbackReason = customReceiverError instanceof Error
          ? customReceiverError.message : String(customReceiverError);
        player = await this.launchReceiver(client, DefaultMediaReceiver, "Default Media Receiver");
        this.state = { ...this.state, receiverFallbackReason };
      }

      this.player = player;
      this.state = { connected: true, deviceId, deviceName: device.name, deviceModel: device.model, playerState: "IDLE", customReceiver,
        receiverFallbackReason: customReceiver ? undefined : this.state.receiverFallbackReason };
      this.stateUpdatedAt = Date.now();
      player.on("status", (status: CastMediaStatus) => {
        if (this.player === player) this.applyStatus(status);
      });
      player.once("close", () => this.handleSessionClosed(player));
      client.getVolume((error, volume) => {
        if (this.client === client && !error && volume) {
          this.state = { ...this.state, volumeLevel: volume.level, muted: volume.muted };
        }
      });
      return this.getState();
    } catch (error) {
      try { client.close(); } catch { /* La conexión nunca llegó a abrirse. */ }
      if (this.client === client) {
        this.client = undefined;
        this.player = undefined;
        this.state = { connected: false, error: error instanceof Error ? error.message : String(error) };
      }
      throw error;
    }
  }

  private launchReceiver(
    client: Client,
    receiverType: typeof DefaultMediaReceiver,
    receiverName: string,
    universalAppId?: string
  ): Promise<DefaultMediaReceiver> {
    return withTimeout(new Promise<DefaultMediaReceiver>((resolve, reject) => {
      if (universalAppId) {
        // Some Chromecast built-in audio devices return a device-specific
        // appId while exposing the registered ID as universalAppId. The
        // upstream castv2-client launch helper matches appId only and then
        // attempts to join an undefined session. Match both identities here.
        client.receiver.launch(universalAppId, (launchError, sessions) => {
          if (launchError) {
            reject(launchError);
            return;
          }
          const session = sessions?.find((candidate) => candidate.appId === universalAppId
            || candidate.universalAppId === universalAppId);
          if (!session) {
            reject(new Error(`${receiverName} no entregó una sesión compatible`));
            return;
          }
          client.join(session, receiverType, (joinError, receiver) => {
            if (joinError) reject(joinError);
            else if (!receiver) reject(new Error(`${receiverName} no entregó una sesión multimedia`));
            else resolve(receiver);
          });
        });
        return;
      }
      client.launch(receiverType, (error, receiver) => {
        if (error) reject(error);
        else if (!receiver) reject(new Error(`${receiverName} no entregó una sesión multimedia`));
        else resolve(receiver);
      });
    }), 10_000, `Chromecast no inició ${receiverName}`);
  }

  async castTrack(track: CastTrack, startTimeSeconds = 0, allowSessionRecovery = true): Promise<CastState> {
    this.queueGeneration += 1;
    if (!this.player || !this.state.connected) throw new Error("Primero selecciona un dispositivo Chromecast");
    if (!track.castUrl) throw new Error("No hay una dirección de red local disponible para esta pista");
    const requestedStartTime = Number.isFinite(startTimeSeconds) ? startTimeSeconds : 0;
    const startTime = Math.max(0, Math.min(track.durationSeconds ?? Number.POSITIVE_INFINITY, requestedStartTime));
    const recoveryDeviceId = this.state.deviceId;

    const metadata = createMetadata(track);

    this.primeTrackState(track, startTime, isFlac(track) ? "flac-cached" : "original");

    let directUrl = track.castUrl;
    let directTypes = directContentTypes(track);
    let directMode: CastState["deliveryMode"] = "original";
    const preferred = this.learnedDelivery(track);
    if (isFlac(track) && preferred !== "wav" && preferred !== "compatible") {
      try {
        const prepared = await this.prepareFlac(track);
        directUrl = prepared.url;
        directTypes = ["audio/flac", "audio/x-flac"];
        directMode = prepared.repacked ? "flac-repacked" : prepared.cached ? "flac-cached" : "flac-original";
      } catch (error) {
        console.warn(`[cast] direct preparation failed for "${track.title}"`, error);
      }
    }

    const requiresConversion = preferred === "wav" || preferred === "compatible";
    if (!requiresConversion && await this.tryDirectCandidates(track, directUrl, directTypes, metadata, directMode, startTime, "initial")) {
      this.rememberDelivery(track, "original");
      return this.getState();
    }

    // A stale Default Media Receiver session can answer with a media error even
    // when the exact same file is valid after reconnecting. Recover once and
    // retry the original URL (with a cache-busting query) before transcoding.
    if (!requiresConversion && allowSessionRecovery
      && await this.recoverCurrentDevice(`direct playback failed for ${track.id}`, recoveryDeviceId)) {
      // Reconnecting replaces the receiver state. Restore the track identity
      // before the retry so compact MEDIA_STATUS frames (including a later
      // anonymous FINISHED) still belong to the active track.
      this.primeTrackState(track, startTime, directMode);
      const retryUrl = appendRetryToken(directUrl);
      if (await this.tryDirectCandidates(track, retryUrl, directTypes, metadata, directMode, startTime, "recovered")) {
        this.rememberDelivery(track, "original");
        return this.getState();
      }
    }

    const compatibleBits: 16 | 24 = track.bitsPerSample && track.bitsPerSample > 16 ? 24 : 16;
    const compatibleRate = compatibleSampleRate(track.sampleRate);
    if (isFlac(track) && preferred !== "wav") {
      this.state = {
        ...this.state,
        playerState: "BUFFERING",
        idleReason: undefined,
        error: undefined,
        deliveryMode: "flac-compatible",
        deliveryBits: compatibleBits,
        deliverySampleRate: compatibleRate,
        deliveryPhase: "converting",
        currentTime: startTime,
        duration: track.durationSeconds
      };
      try {
        const compatibleUrl = await this.createCompatibleFlac(track, compatibleBits, compatibleRate);
        for (const contentType of ["audio/flac", "audio/x-flac"]) {
          if (await this.tryLoad(compatibleUrl, contentType, track.durationSeconds, metadata, "flac-compatible", 6_000, 2_000, startTime)) {
            this.rememberDelivery(track, "compatible");
            return this.getState();
          }
        }
      } catch (error) {
        console.warn(`[cast] compatible FLAC preparation failed for "${track.title}"`, error);
      }
    }

    this.state = {
      ...this.state,
      playerState: "BUFFERING",
      idleReason: undefined,
      error: undefined,
      deliveryMode: "wav-lossless",
      deliveryBits: 16,
      deliverySampleRate: compatibleRate,
      deliveryPhase: "converting",
      currentTime: startTime,
      duration: track.durationSeconds
    };
    const wavUrl = await this.createLosslessFallback(track, 16, compatibleRate);
    for (const contentType of ["audio/wav", "audio/x-wav"]) {
      if (await this.tryLoad(wavUrl, contentType, track.durationSeconds, metadata, "wav-lossless", 8_000, 2_000, startTime)) {
        this.rememberDelivery(track, "wav");
        return this.getState();
      }
    }
    this.state = { ...this.state, deliveryPhase: "failed" };
    throw new Error("The receiver rejected the original audio, compatible FLAC, and PCM fallback");
  }

  async castQueue(request: CastQueueRequest): Promise<CastState> {
    this.queueGeneration += 1;
    const tracks = request.tracks.slice(0, 40);
    if (tracks.length === 0) throw new Error("The Cast queue is empty");
    const currentIndex = Math.max(0, Math.min(tracks.length - 1, request.currentIndex));
    const current = tracks[currentIndex]!;
    this.reportDiagnostic("queue-load-request", {
      currentTrackId: current.id,
      currentIndex,
      trackIds: tracks.map((track) => track.id),
      queueAllowed: this.queueAllowed
    });
    const preparedConversion = current.castDeliveryMode === "wav-lossless" || current.castDeliveryMode === "flac-compatible";
    const fallbackTrack = preparedConversion ? { ...current, castUrl: current.castOriginalUrl ?? current.castUrl,
      contentType: current.castOriginalContentType, castDeliveryMode: undefined,
      castDeliveryBits: undefined, castDeliverySampleRate: undefined, castOriginalContentType: undefined } : current;
    // Probe unfamiliar AIFF and serve missing conversions as single items.
    // A conversion already on disk can start directly in the native queue.
    if (!this.queueAllowed || (!preparedConversion && !this.canQueueOriginal(current))) {
      return this.castTrack(fallbackTrack, request.startTimeSeconds ?? 0);
    }
    if (!this.player || !this.state.connected) throw new Error("Primero selecciona un dispositivo Chromecast");
    if (!current.castUrl) throw new Error("No hay una dirección de red local disponible para esta pista");
    const recoveryDeviceId = this.state.deviceId;
    const requestedStartTime = Number.isFinite(request.startTimeSeconds) ? request.startTimeSeconds ?? 0 : 0;
    const startTime = Math.max(0, Math.min(current.durationSeconds ?? Number.POSITIVE_INFINITY, requestedStartTime));
    this.rememberQueueModeIntent(request);

    let contentId = current.castUrl;
    let contentType = directContentTypes(current)[0] ?? "application/octet-stream";
    let deliveryMode: NonNullable<CastState["deliveryMode"]> = preparedConversion ? current.castDeliveryMode! : "original";
    this.primeTrackState(current, startTime, preparedConversion ? deliveryMode : isFlac(current) ? "flac-cached" : "original");

    if (!preparedConversion && isFlac(current)) {
      try {
        const prepared = await this.prepareFlac(current);
        contentId = prepared.url;
        contentType = "audio/flac";
        deliveryMode = prepared.repacked ? "flac-repacked" : prepared.cached ? "flac-cached" : "flac-original";
      } catch (error) {
        console.warn(`[cast] queue preparation failed for "${current.title}"; using original URL`, error);
      }
    }

    let loaded = await this.tryQueueLoad(tracks, currentIndex, contentId, contentType, deliveryMode, request, startTime);
    if (loaded === true) {
      this.rememberDelivery(current, preparedConversion ? (deliveryMode === "wav-lossless" ? "wav" : "compatible") : "original");
      return this.getState();
    }

    // A valid queue can be rejected by a stale Default Media Receiver session.
    // Rebuild that session once and retry the exact queue before degrading to
    // single-item playback. The retry token prevents a stale media response
    // from being reused while leaving every later queue item unchanged.
    if (loaded !== "skipped" && await this.recoverCurrentDevice(`queue playback failed for ${current.id}`, recoveryDeviceId)) {
      this.primeTrackState(current, startTime, deliveryMode);
      const retryContentId = appendRetryToken(contentId);
      loaded = await this.tryQueueLoad(tracks, currentIndex, retryContentId, contentType, deliveryMode, request, startTime);
      if (loaded === true) {
        this.rememberDelivery(current, preparedConversion ? (deliveryMode === "wav-lossless" ? "wav" : "compatible") : "original");
        return this.getState();
      }
    }

    // A skip does not mean the receiver lacks queue support. Don't send the
    // same queue again or disable queues for subsequent compatible tracks.
    // Keep the original source URL available to the normal compatibility
    // path if the receiver fails to start the prepared queue.
    if (loaded === "skipped") return this.castTrack(fallbackTrack, startTime, false);

    // QUEUE_LOAD is optional compatibility surface. If the receiver rejects it,
    // switch to the proven single-item pipeline only after the bounded recovery
    // attempt. This prevents both false capability negatives and retry loops.
    console.warn("[cast] queueLoad failed after session recovery; switching this connection to single-item playback");
    this.queueAllowed = false;
    const restored = await this.castTrack(fallbackTrack, startTime, false);
    this.state = { ...restored, queueActive: false };
    return this.getState();
  }

  private primeTrackState(
    track: CastTrack,
    startTime: number,
    deliveryMode: NonNullable<CastState["deliveryMode"]>
  ): void {
    this.state = {
      ...this.state,
      playerState: "BUFFERING",
      idleReason: undefined,
      error: undefined,
      deliveryMode,
      deliveryBits: track.castDeliveryBits ?? track.bitsPerSample,
      deliverySampleRate: track.castDeliverySampleRate ?? track.sampleRate,
      deliveryPhase: "preparing",
      currentTime: startTime,
      duration: track.durationSeconds,
      currentTrackId: track.id,
      queueActive: false
    };
  }

  updateQueue(request: CastQueueRequest): Promise<CastState> {
    return this.enqueueQueueMutation(request, () => this.updateQueueNow(request));
  }

  updateQueueModes(request: CastQueueRequest): Promise<CastState> {
    // MEDIA_STATUS frames emitted while a queue command is in flight often
    // still describe the previous repeat/shuffle values. Preserve the latest
    // user intent until the receiver explicitly acknowledges it; otherwise a
    // second click activates and reshuffles again instead of turning it off.
    this.rememberQueueModeIntent(request);
    return this.enqueueQueueMutation(request, () => this.queuePreparationBlocked
      || request.tracks.slice(request.currentIndex + 1).some((track) => track.castRequiresPreparation)
      ? this.updateQueueNow(request) : this.updateQueueModesNow(request));
  }

  private rememberQueueModeIntent(request: Pick<CastQueueRequest, "repeatMode" | "shuffle">): void {
    this.queueModeIntent = {
      repeatMode: request.repeatMode,
      shuffle: request.shuffle,
      // A queue mutation can wait behind another acknowledged Cast command.
      // Keep stale receiver frames from winning during that bounded wait.
      protectedUntil: Date.now() + 12_000
    };
    this.state = { ...this.state, repeatMode: request.repeatMode, shuffle: request.shuffle };
    this.reportDiagnostic("queue-mode-intent", {
      repeatMode: request.repeatMode,
      shuffle: request.shuffle
    });
  }

  private enqueueQueueMutation(request: CastQueueRequest, mutate: () => Promise<CastState>): Promise<CastState> {
    const player = this.player;
    const generation = this.queueGeneration;
    const operation = this.queueMutation.then(async () => {
      if (!player || player !== this.player || generation !== this.queueGeneration) return this.getState();
      this.activeQueueGeneration = generation;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        // A local timeout does not cancel a Cast command. Do not send another
        // mutation until the outstanding command has actually acknowledged.
        const pending = this.pendingQueueCommand;
        if (pending?.player === player) {
          await withTimeout(pending.settled, 10_000, "The previous Cast queue command is still unconfirmed");
        }
        this.assertQueueSession(player);
        const status = await this.readQueueStatus(player);
        this.applyStatus(status);
        const requestedTrackId = request.tracks[request.currentIndex]?.id;
        const actualTrackId = status.media?.customData?.trackId
          ?? status.items?.find((item) => item.itemId === status.currentItemId)?.media?.customData?.trackId;
        if (!actualTrackId || requestedTrackId !== actualTrackId) {
          this.reportDiagnostic("queue-update-obsolete", { requestedTrackId, actualTrackId });
          return this.getState();
        }
        try {
          return await mutate();
        } catch (error) {
          this.assertQueueSession(player);
          this.reportDiagnostic("queue-reconcile", { attempt, message: error instanceof Error ? error.message : String(error) });
          // Read-only reconciliation is safe even if the receiver has not
          // acknowledged yet. A retry recomputes the diff from fresh item IDs.
          const refreshed = await this.readQueueStatus(player);
          this.applyStatus(refreshed);
          if (attempt === 1) throw error;
        }
      }
      return this.getState();
    });
    this.queueMutation = operation.then(() => undefined, () => undefined);
    return operation;
  }

  private assertQueueSession(player: DefaultMediaReceiver): void {
    if (this.player !== player || this.activeQueueGeneration !== this.queueGeneration || !this.state.connected) {
      throw new Error("The Cast session or playback request changed during queue synchronization");
    }
  }

  private async runQueueCommand<T>(player: DefaultMediaReceiver, send: () => Promise<T>, message: string): Promise<T> {
    this.assertQueueSession(player);
    const command = send();
    const pending = { player, settled: command.then(() => undefined, () => undefined) };
    this.pendingQueueCommand = pending;
    void pending.settled.then(() => {
      if (this.pendingQueueCommand === pending) this.pendingQueueCommand = undefined;
    });
    const result = await withTimeout(command, 10_000, message);
    this.assertQueueSession(player);
    return result;
  }

  private async updateQueueModesNow(request: CastQueueRequest): Promise<CastState> {
    const player = this.player;
    if (!player || !this.state.connected) throw new Error("No hay una sesión Chromecast activa");
    if (!this.state.queueActive) return this.getState();

    const status = await this.readQueueStatus(player);
    if (this.player !== player) throw new Error("La sesión Chromecast cambió mientras se actualizaban los controles de cola");
    if (!this.queueRequestMatches(status, request)) return this.getState();

    const currentItemId = status.currentItemId;
    const items = status.items ?? [];
    const currentPosition = currentItemId == null ? -1 : items.findIndex((item) => item.itemId === currentItemId);
    if (currentPosition >= 0) {
      // Reorder only already-loaded future items. Cast's native shuffle update
      // can reload the item at the current position, which creates an audible
      // interruption on some audio receivers.
      const desiredIds = request.tracks
        .slice(Math.max(0, request.currentIndex + 1))
        .map((track) => track.id);
      const desiredPosition = new Map(desiredIds.map((trackId, index) => [trackId, index]));
      const future = items.slice(currentPosition + 1).filter((item): item is typeof item & { itemId: number } => item.itemId != null);
      const reordered = [...future].sort((left, right) => {
        const leftPosition = desiredPosition.get(left.media?.customData?.trackId ?? "") ?? Number.MAX_SAFE_INTEGER;
        const rightPosition = desiredPosition.get(right.media?.customData?.trackId ?? "") ?? Number.MAX_SAFE_INTEGER;
        return leftPosition - rightPosition;
      });
      const changed = future.some((item, index) => item.itemId !== reordered[index]?.itemId);
      if (changed && reordered.length > 1) {
        await this.runQueueCommand(player, () => new Promise<void>((resolve, reject) => {
          player.queueReorder(reordered.map((item) => item.itemId), {}, (error) => error ? reject(error) : resolve());
        }), "Chromecast no respondió al reordenar la cola");
        if (this.player !== player) throw new Error("La sesión Chromecast cambió mientras se reordenaba la cola");
      }
    }

    // Repeat mode is a queue property and can be changed without replacing the
    // current media item.
    const latest = await this.readQueueStatus(player);
    if (!this.queueRequestMatches(latest, request)) return this.getState();
    const updated = await this.sendQueueModeUpdate(player, this.receiverQueueModes(request), latest);
    if (this.player !== player) throw new Error("La sesión Chromecast cambió mientras se actualizaba la repetición");
    this.applyStatus(updated);
    this.state = { ...this.state, queueActive: true };
    return this.getState();
  }

  private async updateQueueNow(request: CastQueueRequest): Promise<CastState> {
    const player = this.player;
    if (!player || !this.state.connected) throw new Error("No hay una sesión Chromecast activa");
    if (!this.state.queueActive) return this.getState();

    let status = await this.readQueueStatus(player);
    if (this.player !== player) throw new Error("La sesión Chromecast cambió mientras se actualizaba la cola");
    if (!this.queueRequestMatches(status, request)) return this.getState();

    const currentIndex = Math.max(0, Math.min(request.tracks.length - 1, request.currentIndex));
    const desiredFuture = castableFuture(request.tracks.slice(currentIndex + 1, 40));
    const currentItemId = status.currentItemId;
    const currentPosition = currentItemId == null ? -1 : (status.items ?? []).findIndex((item) => item.itemId === currentItemId);
    if (currentItemId == null || currentPosition < 0) throw new Error("Chromecast no informó el elemento actual de la cola");
    this.reportDiagnostic("queue-update-start", {
      stateTrackId: this.state.currentTrackId,
      currentItemId,
      desiredTrackIds: desiredFuture.map((track) => track.id),
      receiverQueue: (status.items ?? []).map((item) => ({ itemId: item.itemId, trackId: item.media?.customData?.trackId }))
    });

    const pastItems = (status.items ?? []).slice(0, currentPosition);
    const existingFuture = (status.items ?? []).slice(currentPosition + 1);
    const usedItemIds = new Set<number>();
    const retainedItemByDesiredIndex = new Map<number, number>();
    for (const [index, track] of desiredFuture.entries()) {
      const candidates = existingFuture.filter((item) => item.itemId != null
        && !usedItemIds.has(item.itemId)
        && item.media?.customData?.trackId === track.id);
      const exact = candidates.find((item) => item.media?.contentId === track.castUrl);
      const converted = track.castDeliveryMode === "wav-lossless" || track.castDeliveryMode === "flac-compatible";
      // An already-loaded original must be replaced when compatibility
      // required a conversion. Ordinary cache URL changes should not churn
      // the native queue; a compact report may omit the URL but retain mode.
      const match = exact ?? (converted
        ? candidates.find((item) => item.media?.contentId == null
          && item.media?.customData?.deliveryMode === track.castDeliveryMode)
        : candidates[0]);
      if (match?.itemId != null) {
        usedItemIds.add(match.itemId);
        retainedItemByDesiredIndex.set(index, match.itemId);
      }
    }

    // Insert each missing run at its actual desired position. Inserting every
    // missing item before the first retained item moved tracks that belonged
    // after it to the front, which made the receiver skip the retained next
    // song. Track IDs are the stable identity; content URLs may legitimately
    // change when a prepared cache file replaces the original route.
    for (let index = 0; index < desiredFuture.length;) {
      if (retainedItemByDesiredIndex.has(index)) {
        index += 1;
        continue;
      }
      const runStart = index;
      while (index < desiredFuture.length && !retainedItemByDesiredIndex.has(index)) index += 1;
      const missingRun = desiredFuture.slice(runStart, index);
      const futureItems = missingRun.map((track, offset) => ({
        media: {
          contentId: track.castUrl!,
          contentType: directContentTypes(track)[0] ?? "application/octet-stream",
          streamType: "BUFFERED",
          duration: track.durationSeconds,
          metadata: createMetadata(track),
          customData: createQueueCustomData(track)
        },
        autoplay: true,
        startTime: 0,
        preloadTime: suggestedPreloadTime(track, runStart + offset)
      }));
      const insertBefore = retainedItemByDesiredIndex.get(index);
      await this.runQueueCommand(player, () => new Promise<void>((resolve, reject) => {
        player.queueInsert(futureItems, { insertBefore }, (error) => error ? reject(error) : resolve());
      }), "Chromecast no respondió al insertar la nueva cola");
      if (this.player !== player) throw new Error("La sesión Chromecast cambió mientras se actualizaba la cola");
      status = await this.readQueueStatus(player);
      if (status.currentItemId !== currentItemId) {
        this.applyStatus(status);
        this.state = { ...this.state, queueActive: true };
        return this.getState();
      }
    }

    // Remove stale entries only after their replacements exist. This keeps a
    // valid next item available if the current track ends during a queue sync.
    const currentItems = status.items ?? [];
    const currentPositionAfterInsert = currentItems.findIndex((item) => item.itemId === currentItemId);
    const currentFutureAfterInsert = currentPositionAfterInsert >= 0 ? currentItems.slice(currentPositionAfterInsert + 1) : [];
    const desiredTrackCounts = new Map<string, number>();
    for (const track of desiredFuture) {
      desiredTrackCounts.set(track.id, (desiredTrackCounts.get(track.id) ?? 0) + 1);
    }
    const originalFutureIds = new Set(existingFuture.flatMap((item) => item.itemId ?? []));
    const obsoleteFutureIds: number[] = [];
    for (const item of currentFutureAfterInsert) {
      if (item.itemId == null) continue;
      // Any old future item not selected for retention has either been
      // removed locally or replaced (possibly by the same track in WAV).
      if (originalFutureIds.has(item.itemId) && !usedItemIds.has(item.itemId)) {
        obsoleteFutureIds.push(item.itemId);
        continue;
      }
      const trackId = item.media?.customData?.trackId ?? "";
      const remaining = desiredTrackCounts.get(trackId) ?? 0;
      if (remaining > 0) desiredTrackCounts.set(trackId, remaining - 1);
      else obsoleteFutureIds.push(item.itemId);
    }
    const obsoleteItemIds = [
      ...pastItems.slice(0, Math.max(0, pastItems.length - 5)).flatMap((item) => item.itemId ?? []),
      ...obsoleteFutureIds
    ];
    if (obsoleteItemIds.length > 0) {
      this.reportDiagnostic("queue-remove", { currentItemId, obsoleteItemIds });
      await this.runQueueCommand(player, () => new Promise<void>((resolve, reject) => {
        player.queueRemove(obsoleteItemIds, {}, (error) => error ? reject(error) : resolve());
      }), "Chromecast no respondió al actualizar la cola");
      if (this.player !== player) throw new Error("La sesión Chromecast cambió mientras se actualizaba la cola");
      status = await this.readQueueStatus(player);
      if (status.currentItemId !== currentItemId) {
        this.applyStatus(status);
        this.state = { ...this.state, queueActive: true };
        return this.getState();
      }
    }

    const refreshedItems = status.items ?? [];
    const refreshedCurrentPosition = refreshedItems.findIndex((item) => item.itemId === currentItemId);
    const refreshedFuture = refreshedCurrentPosition >= 0 ? refreshedItems.slice(refreshedCurrentPosition + 1) : [];
    const reorderedItemIds: number[] = [];
    const reorderedUsed = new Set<number>();
    for (const track of desiredFuture) {
      const match = refreshedFuture.find((item) => item.itemId != null
        && !reorderedUsed.has(item.itemId)
        && item.media?.customData?.trackId === track.id);
      if (match?.itemId != null) {
        reorderedUsed.add(match.itemId);
        reorderedItemIds.push(match.itemId);
      }
    }
    const currentFutureIds = refreshedFuture.flatMap((item) => item.itemId ?? []);
    const orderChanged = reorderedItemIds.length > 1
      && reorderedItemIds.some((itemId, index) => currentFutureIds[index] !== itemId);
    if (orderChanged) {
      this.reportDiagnostic("queue-reorder", { currentItemId, reorderedItemIds });
      await this.runQueueCommand(player, () => new Promise<void>((resolve, reject) => {
        player.queueReorder(reorderedItemIds, {}, (error) => error ? reject(error) : resolve());
      }), "Chromecast no respondió al reordenar la cola");
      if (this.player !== player) throw new Error("La sesión Chromecast cambió mientras se reordenaba la cola");
      status = await this.readQueueStatus(player);
    }

    this.queuePreparationBlocked = request.tracks.slice(currentIndex + 1, 40).some((track) => track.castRequiresPreparation);
    const modes = this.receiverQueueModes(request);
    const desiredRepeatMode = castRepeatMode(modes.repeatMode);
    if (!this.queueRequestMatches(status, request)) return this.getState();
    const shuffleChanged = this.state.customReceiver === true && reportedCastShuffle(status) !== request.shuffle;
    if (reportedCastRepeatMode(status) !== desiredRepeatMode || shuffleChanged) {
      status = await this.sendQueueModeUpdate(player, modes, status);
    }
    if (this.player !== player) throw new Error("La sesión Chromecast cambió mientras se actualizaba la cola");
    this.applyStatus(status);
    this.state = { ...this.state, queueActive: true };
    return this.getState();
  }

  private async readQueueStatus(player: DefaultMediaReceiver): Promise<CastMediaStatus> {
    this.assertQueueSession(player);
    const status = await withTimeout(new Promise<CastMediaStatus>((resolve, reject) => {
      player.getStatus((error, result) => {
        if (error) reject(error);
        else resolve((result ?? {}) as CastMediaStatus);
      });
    }), 8_000, "Chromecast no respondió al consultar la cola");
    this.assertQueueSession(player);
    return status;
  }

  private queueRequestMatches(status: CastMediaStatus, request: CastQueueRequest): boolean {
    const trackId = status.media?.customData?.trackId
      ?? status.items?.find((item) => item.itemId === status.currentItemId)?.media?.customData?.trackId;
    if (trackId && trackId === request.tracks[request.currentIndex]?.id) return true;
    this.applyStatus(status);
    return false;
  }

  private sendQueueModeUpdate(player: DefaultMediaReceiver, request: CastQueueRequest, currentStatus: CastMediaStatus): Promise<CastMediaStatus> {
    const desiredRepeatMode = castRepeatMode(request.repeatMode);
    const currentRepeatMode = reportedCastRepeatMode(currentStatus);
    const repeatChanged = currentRepeatMode !== desiredRepeatMode;
    const shuffleChanged = this.state.customReceiver === true && reportedCastShuffle(currentStatus) !== request.shuffle;
    if (!repeatChanged && !shuffleChanged) return Promise.resolve(currentStatus);

    return this.runQueueCommand(player, () => new Promise<CastMediaStatus>((resolve, reject) => {
      if (this.state.customReceiver) {
        // castv2-client predates CAF's shuffle field, so send the protocol
        // request directly. customData lets our receiver distinguish the
        // desktop's already-ordered queue from a Google Home shuffle request.
        const update: Record<string, unknown> = {
          type: "QUEUE_UPDATE",
          customData: { flacCastSender: true }
        };
        if (repeatChanged) update.repeatMode = desiredRepeatMode;
        if (shuffleChanged) update.shuffle = request.shuffle;
        player.media.sessionRequest(update, (error, result) => {
          if (error) reject(error);
          else resolve((result ?? {}) as CastMediaStatus);
        });
        return;
      }
      player.queueUpdate([], { repeatMode: desiredRepeatMode }, (error, result) => {
        if (error) reject(error);
        else resolve((result ?? {}) as CastMediaStatus);
      });
    }), "Chromecast no respondió al actualizar los modos de cola");
  }

  private receiverQueueModes(request: CastQueueRequest): CastQueueRequest {
    // A truncated native queue must end instead of wrapping before the
    // pending track. The renderer still applies repeat to the full context.
    return this.queuePreparationBlocked && request.repeatMode === "all" ? { ...request, repeatMode: "off" } : request;
  }

  async command(command: "play" | "pause", origin = "unknown"): Promise<CastState> {
    const player = this.player;
    if (!player) throw new Error("No hay una sesión Chromecast activa");
    const diagnostic = {
      command,
      origin: origin.slice(0, 80),
      trackId: this.state.currentTrackId,
      playerState: this.state.playerState
    };
    this.reportDiagnostic("cast-command-request", diagnostic);
    try {
      const status = await withTimeout(new Promise<CastMediaStatus>((resolve, reject) => {
        player[command]((error, result) => {
          if (error) reject(error);
          else resolve((result ?? {}) as CastMediaStatus);
        });
      }), 5_000, `Chromecast no confirmó el comando ${command}`);
      if (this.player !== player || !this.state.connected) {
        throw new Error("La sesión Cast cambió mientras se procesaba el control de reproducción.");
      }
      this.applyStatus(status);
      this.reportDiagnostic("cast-command-ack", {
        ...diagnostic,
        playerState: this.state.playerState,
        currentTime: this.state.currentTime
      });
      return this.getState();
    } catch (error) {
      this.reportDiagnostic("cast-command-failed", {
        ...diagnostic,
        error: error instanceof Error ? error.message : String(error)
      });
      throw error;
    }
  }

  async seek(seconds: number): Promise<CastState> {
    const player = this.player;
    if (!player) throw new Error("No hay una sesión Chromecast activa");
    const target = Math.max(0, Math.min(this.state.duration ?? Number.POSITIVE_INFINITY, seconds));
    const diagnostic = { trackId: this.state.currentTrackId, target, playerState: this.state.playerState };
    this.reportDiagnostic("cast-seek-request", diagnostic);
    try {
      const status = await withTimeout(new Promise<CastMediaStatus>((resolve, reject) => {
        player.seek(target, (error, result) => {
          if (error) reject(error);
          else resolve((result ?? { currentTime: target }) as CastMediaStatus);
        });
      }), 5_000, "Chromecast no confirmó el cambio de posición");
      if (this.player !== player || !this.state.connected) {
        throw new Error("La sesión Cast cambió mientras se adelantaba la pista.");
      }
      this.applyStatus({ ...status, currentTime: status.currentTime ?? target });
      this.reportDiagnostic("cast-seek-ack", {
        ...diagnostic,
        currentTime: this.state.currentTime,
        playerState: this.state.playerState
      });
      return this.getState();
    } catch (error) {
      this.reportDiagnostic("cast-seek-failed", {
        ...diagnostic,
        error: error instanceof Error ? error.message : String(error)
      });
      throw error;
    }
  }

  async setVolume(level: number): Promise<CastState> {
    const client = this.client;
    if (!client || !this.state.connected) throw new Error("No hay una sesión Chromecast activa");
    // castv2-client clears its internal receiver controller as soon as the
    // transport closes, before its public error/close event necessarily runs.
    // Calling PlatformSender#setVolume during that gap throws synchronously.
    if (!(client as ClientWithReceiverController).receiver) {
      if (this.client === client) this.invalidateSession("La conexión de control Cast se cerró antes de cambiar el volumen.");
      throw new Error("La conexión Cast se cerró. Flac Cast intentará reconectarse.");
    }
    const safeLevel = Math.max(0, Math.min(1, level));
    let volume: { level?: number; muted?: boolean };
    try {
      volume = await withTimeout(new Promise<{ level?: number; muted?: boolean }>((resolve, reject) => {
        client.setVolume({ level: safeLevel }, (error, result) => {
          if (error) reject(error);
          else resolve(result ?? { level: safeLevel });
        });
      }), 3_000, "Chromecast no confirmó el cambio de volumen");
    } catch (error) {
      const receiverAvailable = Boolean((client as ClientWithReceiverController).receiver);
      this.reportDiagnostic("volume-command-failed", {
        receiverAvailable,
        sessionCurrent: this.client === client,
        error: error instanceof Error ? error.message : String(error)
      });
      if (!receiverAvailable && this.client === client) {
        this.invalidateSession("La conexión de control Cast se cerró durante el cambio de volumen.");
        throw new Error("La conexión Cast se cerró. Flac Cast intentará reconectarse.");
      }
      throw error;
    }
    if (this.client !== client || !this.state.connected) {
      throw new Error("La sesión Cast cambió durante el ajuste de volumen.");
    }
    this.state = { ...this.state, volumeLevel: volume.level ?? safeLevel, muted: volume.muted };
    return this.getState();
  }

  async disconnect(stopReceiver = true): Promise<CastState> {
    this.queueGeneration += 1;
    const client = this.client;
    const player = this.player;
    this.client = undefined;
    this.player = undefined;
    this.lastLoadedContent = undefined;
    this.queueAllowed = true;
    this.queueModeIntent = undefined;
    this.queuePreparationBlocked = false;

    if (client && player && stopReceiver) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 2_000);
        client.stop(player, () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    try { client?.close(); } catch { /* La conexión ya estaba cerrada. */ }
    this.state = { connected: false };
    return this.getState();
  }

  destroy(): void {
    void this.disconnect(false);
    this.browser.stop();
    this.bonjour.destroy();
  }

  private remember(service: Bonjour.Service): void {
    const host = service.addresses?.find((address) => /^\d{1,3}(\.\d{1,3}){3}$/.test(address))
      ?? service.referer?.address
      ?? service.host;
    if (!host) return;
    const id = textValue(service.txt?.id) ?? service.fqdn ?? `${host}:${service.port}`;
    this.devices.set(id, {
      id,
      name: textValue(service.txt?.fn) ?? service.name ?? "Chromecast",
      model: textValue(service.txt?.md),
      host,
      lastSeen: Date.now()
    });
  }

  private applyStatus(status: CastMediaStatus): void {
    const previousTrackId = this.state.currentTrackId;
    const reportedTrackId = status.media?.customData?.trackId;
    const trackChanged = Boolean(reportedTrackId && reportedTrackId !== this.state.currentTrackId);
    const queueModes = this.resolveQueueModes(status);
    const queueItems = status.items?.length
      ? status.items.flatMap((item) => {
        const trackId = item.media?.customData?.trackId;
        return trackId ? [{
          trackId,
          current: item.itemId != null && item.itemId === status.currentItemId,
          group: item.media?.customData?.castQueueGroup,
          order: item.media?.customData?.castQueueOrder
        }] : [];
      })
      : trackChanged && reportedTrackId
        ? moveQueueCurrentMarker(this.state.queueItems, reportedTrackId)
        : this.state.queueItems;
    this.state = {
      ...this.state,
      error: undefined,
      playerState: status.playerState ?? this.state.playerState,
      // During a receiver-side queue transition Chromecast can report the new
      // media item before it reports that item's clock. Do not carry FINISHED,
      // the end position, or the duration from the previous item into the new
      // track: the renderer would otherwise advance the queue a second time.
      idleReason: trackChanged && status.playerState !== "IDLE" ? undefined : status.idleReason,
      currentTime: status.currentTime ?? (trackChanged ? 0 : this.state.currentTime),
      duration: status.media?.duration ?? (trackChanged ? undefined : this.state.duration),
      currentTrackId: reportedTrackId ?? this.state.currentTrackId,
      deliveryMode: status.media?.customData?.deliveryMode ?? this.state.deliveryMode,
      deliveryBits: status.media?.customData?.deliveryBits ?? this.state.deliveryBits,
      deliverySampleRate: status.media?.customData?.deliverySampleRate ?? this.state.deliverySampleRate,
      repeatMode: queueModes.repeatMode,
      shuffle: queueModes.shuffle,
      queueItems
    };
    this.stateUpdatedAt = Date.now();
    const diagnostic = {
      previousTrackId,
      trackId: this.state.currentTrackId,
      reportedTrackId,
      playerState: this.state.playerState,
      idleReason: this.state.idleReason,
      supportedMediaCommands: status.supportedMediaCommands,
      currentItemId: status.currentItemId,
      currentTime: this.state.currentTime,
      duration: this.state.duration,
      repeatMode: this.state.repeatMode,
      shuffle: this.state.shuffle,
      stallRecovery: status.customData?.flacCastStallRecovery,
      queue: (status.items ?? []).map((item) => ({ itemId: item.itemId, trackId: item.media?.customData?.trackId }))
    };
    const diagnosticSignature = JSON.stringify(diagnostic);
    if (diagnosticSignature !== this.lastStatusDiagnosticSignature) {
      this.lastStatusDiagnosticSignature = diagnosticSignature;
      this.reportDiagnostic("media-status", diagnostic);
    }
    // MEDIA_STATUS.volume belongs to the media session and is commonly 1.0.
    // Receiver volume comes from Client status/getVolume and must remain the
    // source of truth for the physical soundbar slider.
    if (status.playerState === "PLAYING") this.state.deliveryPhase = "playing";
  }

  private resolveQueueModes(status: CastMediaStatus): {
    repeatMode: CastState["repeatMode"];
    shuffle: CastState["shuffle"];
  } {
    const customModes = reportedCustomQueueModes(status);
    // For the custom receiver, only its explicit flacCastQueueModes payload is
    // authoritative. Native repeatMode/queueData fields can lag behind and are
    // the source of the visual toggle regression. The Default Media Receiver
    // has no custom acknowledgement, so its native fields remain authoritative.
    const reportedRepeat = customModes?.repeatMode
      ?? (this.state.customReceiver ? undefined : reportedCastRepeatMode(status));
    const reportedShuffle = customModes?.shuffle
      ?? (this.state.customReceiver ? undefined : reportedCastShuffle(status));
    const reportedMode = normalizeCastRepeatMode(reportedRepeat);
    const remoteRepeat = this.queuePreparationBlocked && reportedMode === "off" && this.state.repeatMode === "all"
      ? undefined : reportedMode;
    const remoteShuffle = typeof reportedShuffle === "boolean"
      ? reportedShuffle
      : reportedRepeat === "REPEAT_ALL_AND_SHUFFLE" ? true : undefined;
    const intent = this.queueModeIntent;

    if (intent) {
      const completeReport = remoteRepeat !== undefined && remoteShuffle !== undefined;
      const matchesIntent = remoteRepeat === intent.repeatMode && remoteShuffle === intent.shuffle;
      if (completeReport && matchesIntent) {
        // Do not clear the local intent on the first matching acknowledgement.
        // Cast can deliver an older MEDIA_STATUS immediately afterwards; if
        // the guard is removed here that stale frame visibly turns the button
        // back off even though the receiver accepted the change.
        if (Date.now() >= intent.protectedUntil) this.queueModeIntent = undefined;
        return { repeatMode: intent.repeatMode, shuffle: intent.shuffle };
      }
      if (completeReport && Date.now() >= intent.protectedUntil) {
        // A later, explicit receiver state represents a remote Google Home
        // command rather than the stale response to our local click.
        this.queueModeIntent = undefined;
        return { repeatMode: remoteRepeat, shuffle: remoteShuffle };
      }
      return { repeatMode: intent.repeatMode, shuffle: intent.shuffle };
    }

    return {
      repeatMode: remoteRepeat ?? this.state.repeatMode,
      shuffle: remoteShuffle ?? this.state.shuffle
    };
  }

  private applyReceiverStatus(status: ReceiverStatus): void {
    if (!status.volume) return;
    this.state = {
      ...this.state,
      volumeLevel: status.volume.level ?? this.state.volumeLevel,
      muted: status.volume.muted ?? this.state.muted
    };
  }

  private async refreshVolume(): Promise<void> {
    const client = this.client;
    if (!client || !this.state.connected) return;
    if (!(client as ClientWithReceiverController).receiver) {
      if (this.client === client) this.invalidateSession("La conexión de control Cast se cerró antes de consultar el volumen.");
      return;
    }
    try {
      const volume = await withTimeout(new Promise<{ level?: number; muted?: boolean }>((resolve, reject) => {
        client.getVolume((error, result) => {
          if (error) reject(error);
          else resolve(result ?? {});
        });
      }), 1_500, "Chromecast no respondió al consultar el volumen");
      if (this.client !== client) return;
      this.applyReceiverStatus({ volume });
    } catch {
      // Una consulta de volumen perdida no debe interrumpir la reproducción.
    }
  }

  private handleSessionClosed(player: DefaultMediaReceiver): void {
    if (this.player !== player) return;
    // Google Home implements Stop by pausing first and closing the Default
    // Media Receiver a few seconds later. Treat any close from a paused state
    // as an intentional remote stop; reconnecting would unexpectedly resume
    // audio the user explicitly stopped from another device.
    if (this.state.playerState === "PAUSED") {
      const stoppedState = this.getState();
      const client = this.client;
      this.client = undefined;
      this.player = undefined;
      this.lastLoadedContent = undefined;
      this.queueAllowed = true;
      try { client?.close(); } catch { /* Google Home already closed the session. */ }
      this.state = {
        ...stoppedState,
        connected: false,
        playerState: "IDLE",
        idleReason: "CANCELLED",
        queueActive: false,
        error: undefined
      };
      this.stateUpdatedAt = Date.now();
      this.reportDiagnostic("session-closed", {
        recoverable: false,
        reason: "remote-stop-after-pause",
        trackId: stoppedState.currentTrackId
      });
      return;
    }
    this.reportDiagnostic("session-closed", {
      recoverable: true,
      reason: "unexpected-close",
      trackId: this.state.currentTrackId,
      playerState: this.state.playerState
    });
    this.invalidateSession("La barra cerró inesperadamente la sesión Cast.");
  }

  private invalidateSession(message: string): void {
    const interruptedState = this.getState();
    const client = this.client;
    this.client = undefined;
    this.player = undefined;
    this.lastLoadedContent = undefined;
    try { client?.close(); } catch { /* El socket ya estaba cerrado. */ }
    console.warn(`[cast] control session lost: ${message}`);
    // Preserve the receiver, track, position and delivery data. The renderer
    // can rebuild one interrupted session without guessing what was playing.
    this.state = { ...interruptedState, connected: false, error: message };
    this.stateUpdatedAt = Date.now();
  }

  private async tryQueueLoad(
    tracks: CastTrack[],
    currentIndex: number,
    currentContentId: string,
    currentContentType: string,
    deliveryMode: NonNullable<CastState["deliveryMode"]>,
    request: CastQueueRequest,
    startTime: number
  ): Promise<QueueLoadResult> {
    const player = this.player;
    if (!player) return false;
    const items: Array<Record<string, unknown>> = [];
    let startIndex = -1;
    // Don't put unprepared incompatible items in the queue, or let Cast
    // jump over them. The desktop still owns the complete playback plan.
    const future = tracks.slice(currentIndex + 1);
    this.queuePreparationBlocked = future.some((track) => track.castRequiresPreparation);
    const modes = this.receiverQueueModes(request);
    const playableTracks = [...tracks.slice(0, currentIndex + 1), ...castableFuture(future)];
    playableTracks.forEach((track, index) => {
      const active = index === currentIndex;
      const contentId = active ? currentContentId : track.castUrl;
      if (!contentId) return;
      if (active) startIndex = items.length;
      items.push({
        media: {
          contentId,
          contentType: active ? currentContentType : directContentTypes(track)[0] ?? "application/octet-stream",
          streamType: "BUFFERED",
          duration: track.durationSeconds,
          metadata: createMetadata(track),
          customData: createQueueCustomData(track, active ? deliveryMode : undefined)
        },
        autoplay: true,
        startTime: active ? startTime : 0,
        preloadTime: index > currentIndex ? suggestedPreloadTime(track, index - currentIndex - 1) : 0
      });
    });
    if (startIndex < 0 || items.length === 0) return false;

    const requestedTrackId = tracks[currentIndex]!.id;
    const loadId = randomUUID();
    const loadStarted = performance.now();
    const loadDiagnostic = { loadId, command: "QUEUE_LOAD", trackId: requestedTrackId,
      mediaId: diagnosticMediaId(currentContentId), deliveryMode, itemCount: items.length, startTime };

    this.state = {
      ...this.state,
      playerState: "BUFFERING",
      idleReason: undefined,
      error: undefined,
      deliveryMode,
      deliveryPhase: "loading",
      currentTime: startTime,
      queueActive: false
    };
    try {
      const status = await withTimeout(new Promise<CastMediaStatus>((resolve, reject) => {
        this.reportDiagnostic("cast-load-sent", loadDiagnostic);
        player.queueLoad(items, {
          startIndex,
          currentTime: startTime,
          repeatMode: castRepeatMode(modes.repeatMode)
        }, (error, result) => {
          this.reportDiagnostic("cast-load-ack", { ...loadDiagnostic, elapsedMilliseconds: Math.round(performance.now() - loadStarted),
            outcome: error ? "error" : "acknowledged", playerState: result?.playerState });
          if (error) reject(error);
          else resolve(result ?? {});
        });
      }), 8_000, "Chromecast did not accept the playback queue");
      if (this.player !== player) return false;
      if (status.playerState !== "PLAYING") this.applyStatus(status);
      if (status.playerState === "IDLE" && status.idleReason === "ERROR") return false;
      let confirmedStatus = status;
      let skipped = false;
      const matchesRequestedTrack = (frame: CastMediaStatus): boolean | undefined => {
        const currentItem = frame.currentItemId == null ? undefined
          : frame.items?.find((item) => item.itemId === frame.currentItemId);
        const trackId = frame.media?.customData?.trackId ?? currentItem?.media?.customData?.trackId;
        const contentId = frame.media?.contentId ?? currentItem?.media?.contentId;
        // A PLAYING acknowledgement can belong to a later item after Cast
        // skips the requested track. The desktop's primed state isn't proof.
        const matches = trackId != null ? trackId === requestedTrackId
          : contentId != null ? contentId === currentContentId : undefined;
        if (matches === false) {
          this.reportDiagnostic("cast-queue-start-mismatch", {
            ...loadDiagnostic, reportedTrackId: trackId, currentItemId: frame.currentItemId
          });
        }
        return matches;
      };
      const playing = await this.waitForPlaybackOutcome(player, 4_000, {
        initial: status,
        matches: (frame) => {
          const matches = matchesRequestedTrack(frame);
          if (matches) confirmedStatus = frame;
          if (matches === false) skipped = true;
          return matches;
        }
      });
      let requestedTrackFinished = false;
      const stable = playing && await this.confirmPlaybackStability(player, 1_200, (frame) => {
        const itemChanged = confirmedStatus.currentItemId != null && frame.currentItemId != null
          && confirmedStatus.currentItemId !== frame.currentItemId;
        if (frame.playerState === "IDLE" && frame.idleReason === "FINISHED" && !itemChanged
          && matchesRequestedTrack(frame) !== false) {
          requestedTrackFinished = true;
        }
        if (requestedTrackFinished) return false;
        if (frame.playerState !== "PLAYING" && frame.playerState !== "BUFFERING") return false;
        skipped = matchesRequestedTrack(frame) === false || itemChanged;
        return skipped;
      });
      if (this.player !== player) return false;
      if (!stable) return skipped ? "skipped" : false;
      this.lastLoadedContent = { contentId: currentContentId, contentType: currentContentType };
      this.state = { ...this.state, queueActive: true };
      if (this.state.customReceiver && this.state.shuffle !== request.shuffle) {
        const modeStatus = await this.sendQueueModeUpdate(player, modes, confirmedStatus);
        if (this.player !== player) return false;
        this.applyStatus(modeStatus);
        this.state = { ...this.state, queueActive: true };
      }
      return true;
    } catch (error) {
      this.reportDiagnostic("cast-load-failed", { ...loadDiagnostic, elapsedMilliseconds: Math.round(performance.now() - loadStarted) });
      if (this.player === player) console.warn(`[cast] queueLoad failed (${currentContentType})`, error);
      return false;
    }
  }

  private async tryLoad(
    contentId: string,
    contentType: string,
    duration: number | undefined,
    metadata: Record<string, unknown>,
    deliveryMode: CastDeliveryMode,
    waitMilliseconds = 4_000,
    stabilityMilliseconds = 0,
    startTime = 0
  ): Promise<boolean> {
    const player = this.player;
    if (!player) return false;
    const loadId = randomUUID();
    const loadStarted = performance.now();
    const loadDiagnostic = { loadId, command: "LOAD", trackId: this.state.currentTrackId,
      mediaId: diagnosticMediaId(contentId), deliveryMode, contentType };
    this.state = {
      ...this.state,
      playerState: "BUFFERING",
      idleReason: undefined,
      error: undefined,
      deliveryMode,
      deliveryPhase: "loading",
      currentTime: startTime,
      duration: duration ?? this.state.duration
    };
    try {
      const status = await withTimeout(new Promise<CastMediaStatus>((resolve, reject) => {
        this.reportDiagnostic("cast-load-sent", loadDiagnostic);
        player.load({ contentId, contentType, streamType: "BUFFERED", duration, metadata }, { autoplay: true, currentTime: startTime }, (error, result) => {
          this.reportDiagnostic("cast-load-ack", { ...loadDiagnostic, elapsedMilliseconds: Math.round(performance.now() - loadStarted),
            outcome: error ? "error" : "acknowledged", playerState: (result as CastMediaStatus | undefined)?.playerState });
          if (error) reject(error);
          else resolve((result ?? {}) as CastMediaStatus);
        });
      }), 6_000, `Chromecast no pudo cargar ${contentType}`);
      if (this.player !== player) return false;
      this.applyStatus(status);
      if (status.playerState === "PLAYING") {
        const stable = stabilityMilliseconds > 0 ? await this.confirmPlaybackStability(player, stabilityMilliseconds) : true;
        if (stable && this.player === player) this.lastLoadedContent = { contentId, contentType };
        return stable && this.player === player;
      }
      if (status.playerState === "IDLE" && status.idleReason === "ERROR") return false;
      const playing = await this.waitForPlaybackOutcome(player, waitMilliseconds);
      const stable = playing && stabilityMilliseconds > 0
        ? await this.confirmPlaybackStability(player, stabilityMilliseconds)
        : playing;
      if (stable && this.player === player) this.lastLoadedContent = { contentId, contentType };
      return stable && this.player === player;
    } catch (error) {
      this.reportDiagnostic("cast-load-failed", { ...loadDiagnostic, elapsedMilliseconds: Math.round(performance.now() - loadStarted) });
      if (this.player === player) console.warn(`[cast] load failed (${contentType})`, error);
      return false;
    }
  }

  private async tryDirectCandidates(
    track: CastTrack,
    url: string,
    contentTypes: string[],
    metadata: Record<string, unknown>,
    deliveryMode: CastDeliveryMode,
    startTime: number,
    attempt: string
  ): Promise<boolean> {
    for (const contentType of contentTypes) {
      const loaded = await this.tryLoad(url, contentType, track.durationSeconds, metadata, deliveryMode, 4_000, 1_200, startTime);
      console.info(`[cast] ${attempt} ${contentType} for ${track.id}: ${loaded ? "playing" : "rejected"}`);
      if (loaded) return true;
    }
    return false;
  }

  private async recoverCurrentDevice(reason: string, deviceId = this.state.deviceId): Promise<boolean> {
    if (this.recoveryInProgress || !deviceId) return false;
    this.recoveryInProgress = true;
    console.warn(`[cast] recovering receiver session: ${reason}`);
    try {
      // Close only the sender transport. Explicitly stopping the receiver here
      // produces connection chimes and lets late errors from the old socket race
      // with the replacement session.
      await this.disconnect(false);
      await this.connect(deviceId);
      return true;
    } catch (error) {
      console.warn("[cast] automatic session recovery failed", error);
      return false;
    } finally {
      this.recoveryInProgress = false;
    }
  }

  private rememberDelivery(track: CastTrack, delivery: PreferredCastDelivery): void {
    const deviceId = this.state.deviceId;
    if (!deviceId) return;
    let profile = this.receiverProfiles.get(deviceId);
    if (!profile) {
      profile = new Map();
      this.receiverProfiles.set(deviceId, profile);
    }
    profile.set(deliveryProfileKey(track), delivery);
  }

  private learnedDelivery(track: CastTrack): PreferredCastDelivery | undefined {
    const deviceId = this.state.deviceId;
    return deviceId ? this.receiverProfiles.get(deviceId)?.get(deliveryProfileKey(track)) : undefined;
  }

  private waitForPlaybackOutcome(
    player: DefaultMediaReceiver,
    milliseconds: number,
    queueStart?: { initial: CastMediaStatus; matches: (status: CastMediaStatus) => boolean | undefined }
  ): Promise<boolean> {
    return new Promise((resolve) => {
      if (this.player !== player) {
        resolve(false);
        return;
      }
      let settled = false;
      const finish = (result: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        player.removeListener("status", onStatus);
        resolve(result);
      };
      const observe = (status: CastMediaStatus, apply = false) => {
        if (settled || this.player !== player) return;
        if (status.playerState === "PLAYING") {
          const matches = queueStart ? queueStart.matches(status) : true;
          if (matches === undefined) return;
          if (matches && apply) this.applyStatus(status);
          finish(matches);
        } else if (status.playerState === "IDLE" && status.idleReason === "ERROR") finish(false);
      };
      const onStatus = (status: CastMediaStatus) => observe(status);
      const timer = setTimeout(() =>
        finish(!queueStart && this.player === player && this.state.playerState === "PLAYING"), milliseconds);
      player.on("status", onStatus);
      if (queueStart) {
        observe(queueStart.initial, true);
        if (!settled) {
          // A compact acknowledgement can omit the current media/queue item.
          // Ask for a full snapshot while also listening for Cast broadcasts.
          player.getStatus((error, status) => {
            if (!error && status) observe(status, true);
          });
        }
      }
    });
  }

  private confirmPlaybackStability(
    player: DefaultMediaReceiver,
    milliseconds: number,
    rejected?: (status: CastMediaStatus) => boolean
  ): Promise<boolean> {
    return new Promise((resolve) => {
      if (this.player !== player) {
        resolve(false);
        return;
      }
      let settled = false;
      const finish = (result: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        player.removeListener("status", onStatus);
        resolve(result);
      };
      const onStatus = (status: CastMediaStatus) => {
        if ((status.playerState === "IDLE" && status.idleReason === "ERROR") || rejected?.(status)) finish(false);
      };
      const timer = setTimeout(() => {
        finish(this.player === player && (this.state.playerState !== "IDLE" || this.state.idleReason !== "ERROR"));
      }, milliseconds);
      player.on("status", onStatus);
    });
  }
}

function textValue(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Buffer.isBuffer(value)) return value.toString("utf8");
  return value == null ? undefined : String(value);
}

function isPositiveInteger(value: number | undefined): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isFlac(track: CastTrack): boolean {
  return track.fileExtension?.toLowerCase() === ".flac"
    || (track.castOriginalContentType ?? track.contentType)?.toLowerCase().includes("flac") === true;
}

function isAiff(track: CastTrack): boolean {
  const extension = track.fileExtension?.toLowerCase();
  return extension === ".aif" || extension === ".aiff" || track.contentType?.toLowerCase() === "audio/aiff";
}

function compatibleSampleRate(sampleRate: number | undefined): number {
  if (!sampleRate || !Number.isFinite(sampleRate)) return 48_000;
  return Math.max(8_000, Math.min(48_000, Math.round(sampleRate)));
}

function deliveryProfileKey(track: CastTrack): string {
  const format = isAiff(track) ? "aiff" : track.fileExtension?.toLowerCase() ?? track.contentType?.toLowerCase() ?? "unknown";
  return `${format}:${track.bitsPerSample ?? 0}:${track.sampleRate ?? 0}`;
}

function directContentTypes(track: CastTrack): string[] {
  const primary = track.contentType || "application/octet-stream";
  if (track.castDeliveryMode === "wav-lossless") return ["audio/wav", "audio/x-wav"];
  if (isFlac(track)) return ["audio/flac", "audio/x-flac"];
  if (primary === "audio/wav") return ["audio/wav", "audio/x-wav"];
  if (primary === "audio/opus") return ["audio/opus", "audio/ogg"];
  return [primary];
}

function suggestedPreloadTime(track: CastTrack, futureIndex: number): number {
  // Cast treats this as a hint rather than a guarantee. Give larger lossless
  // files a longer runway, while limiting the hint to the bounded warm window.
  if (futureIndex >= 5) return 0;
  const highBandwidth = (track.sampleRate ?? 0) > 48_000 || (track.bitrate ?? 0) > 2_000_000;
  return highBandwidth ? 20 : 12;
}

function castableFuture(tracks: CastTrack[]): CastTrack[] {
  const blocked = tracks.findIndex((track) => track.castRequiresPreparation);
  return (blocked < 0 ? tracks : tracks.slice(0, blocked)).filter((track) => Boolean(track.castUrl));
}

function createQueueCustomData(track: CastTrack, deliveryMode?: CastDeliveryMode): Record<string, unknown> {
  return {
    trackId: track.id,
    deliveryMode: deliveryMode ?? track.castDeliveryMode,
    deliveryBits: track.castDeliveryBits ?? track.bitsPerSample,
    deliverySampleRate: track.castDeliverySampleRate ?? track.sampleRate,
    castQueueGroup: track.castQueueGroup,
    castQueueOrder: track.castQueueOrder
  };
}

function createMetadata(track: CastTrack): Record<string, unknown> {
  const metadata: Record<string, unknown> = {
    metadataType: 3,
    title: track.title,
    artist: track.artist,
    albumName: track.album,
    albumArtist: track.albumArtist || track.artist
  };
  if (isPositiveInteger(track.trackNumber)) metadata.trackNumber = track.trackNumber;
  if (isPositiveInteger(track.discNumber)) metadata.discNumber = track.discNumber;
  if (track.castArtworkUrl) metadata.images = [{ url: track.castArtworkUrl }];
  return metadata;
}

function appendRetryToken(sourceUrl: string): string {
  try {
    const url = new URL(sourceUrl);
    url.searchParams.set("castRetry", Date.now().toString(36));
    return url.toString();
  } catch {
    return sourceUrl;
  }
}

function castRepeatMode(mode: CastQueueRequest["repeatMode"]): string {
  return mode === "single" ? "REPEAT_SINGLE" : mode === "all" ? "REPEAT_ALL" : "REPEAT_OFF";
}

function reportedCastRepeatMode(status: CastMediaStatus): CastMediaStatus["repeatMode"] {
  return status.customData?.flacCastQueueModes?.repeatMode
    ?? status.repeatMode
    ?? status.queueData?.repeatMode;
}

function reportedCustomQueueModes(status: CastMediaStatus): {
  repeatMode?: CastMediaStatus["repeatMode"];
  shuffle?: boolean;
} | undefined {
  const modes = status.customData?.flacCastQueueModes;
  if (!modes || typeof modes !== "object") return undefined;
  return {
    repeatMode: modes.repeatMode,
    shuffle: typeof modes.shuffle === "boolean" ? modes.shuffle : undefined
  };
}

function normalizeCastRepeatMode(mode: CastMediaStatus["repeatMode"]): CastState["repeatMode"] {
  if (mode === "REPEAT_SINGLE") return "single";
  if (mode === "REPEAT_ALL" || mode === "REPEAT_ALL_AND_SHUFFLE") return "all";
  if (mode === "REPEAT_OFF") return "off";
  return undefined;
}

function reportedCastShuffle(status: CastMediaStatus): boolean | undefined {
  return status.customData?.flacCastQueueModes?.shuffle
    ?? status.queueData?.shuffle
    ?? (status.repeatMode === "REPEAT_ALL_AND_SHUFFLE" ? true : undefined);
}

function moveQueueCurrentMarker(items: CastState["queueItems"], trackId: string): CastState["queueItems"] {
  if (!items || items.length === 0) return items;
  const previousCurrent = items.findIndex((item) => item.current);
  let current = items.findIndex((item, index) => index > previousCurrent && item.trackId === trackId);
  if (current < 0) current = items.findIndex((item) => item.trackId === trackId);
  if (current < 0) return items;
  return items.map((item, index) => ({ ...item, current: index === current }));
}

async function withTimeout<T>(promise: Promise<T>, milliseconds: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(message)), milliseconds); })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
