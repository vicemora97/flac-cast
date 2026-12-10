import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtemp, writeFile, readFile, rm, stat, utimes } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { get } from "node:http";
import { EventEmitter } from "node:events";

const root = process.env.FLAC_CAST_TEST_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "package.json"));
const { build } = require("esbuild");
async function load(relativePath) {
  const result = await build({ entryPoints: [join(root, relativePath)], bundle: true,
    platform: "node", format: "cjs", packages: "external", write: false });
  const module = { exports: {} };
  new Function("require", "module", "exports", result.outputFiles[0].text)(require, module, module.exports);
  return module.exports;
}
const { CastController } = await load("src/main/cast-controller.ts");
const { MediaServer } = await load("src/main/media-server.ts");
const { LosslessTranscoder } = await load("src/main/lossless-transcoder.ts");
const { installStallRecovery } = require(join(root, "docs/receiver-stall-recovery.js"));
const track = (id) => ({ id, title: id, artist: "Test", castUrl: `http://localhost/${id}.mp3`,
  format: "MP3", durationSeconds: 120 });
const item = (id, itemId) => ({ itemId, media: { customData: { trackId: id } } });
const request = { tracks: [track("a"), track("b")], currentIndex: 0, repeatMode: "off", shuffle: false };

function receiver() {
  const events = [];
  const status = { playerState: "PLAYING", currentTime: 20, currentItemId: 1,
    media: { customData: { trackId: "a" } }, items: [item("a", 1), item("c", 2)], repeatMode: "REPEAT_OFF" };
  let nextId = 3;
  const player = {
    getStatus(callback) { callback(null, structuredClone(status)); },
    queueInsert(items, options, callback) {
      events.push("insert");
      const before = status.items.findIndex((entry) => entry.itemId === options.insertBefore);
      status.items.splice(before < 0 ? status.items.length : before, 0,
        ...items.map((entry) => ({ ...entry, itemId: nextId++ })));
      callback(null);
    },
    queueRemove(ids, _options, callback) {
      events.push("remove");
      status.items = status.items.filter((entry) => !ids.includes(entry.itemId));
      callback(null);
    },
    queueReorder(ids, _options, callback) {
      events.push("reorder");
      status.items = [...status.items.filter((entry) => !ids.includes(entry.itemId)),
        ...ids.map((id) => status.items.find((entry) => entry.itemId === id))];
      callback(null);
    }
  };
  // Skip discovery: exercise the actual controller against a deterministic receiver.
  const controller = Object.create(CastController.prototype);
  Object.assign(controller, { player, state: { connected: true, queueActive: true, currentTrackId: "a" },
    queueMutation: Promise.resolve(), queueGeneration: 0, activeQueueGeneration: 0,
    receiverProfiles: new Map(),
    reportDiagnostic: (event) => events.push(event), lastStatusDiagnosticSignature: "" });
  return { controller, player, status, events };
}

test("late insertion acknowledgement is reconciled without a duplicate insert", async () => {
  const { controller, player, status, events } = receiver();
  const insert = player.queueInsert.bind(player);
  player.queueInsert = (items, options, callback) => insert(items, options,
    () => setTimeout(() => callback(null), 10_100));
  await controller.updateQueue(request);
  assert.equal(events.filter((event) => event === "insert").length, 1);
  assert.ok(events.includes("queue-reconcile"));
  assert.deepEqual(status.items.map((entry) => entry.media.customData.trackId), ["a", "b"]);
});

test("applied insert followed by an error is read back before recomputing the diff", async () => {
  const { controller, player, status, events } = receiver();
  const insert = player.queueInsert.bind(player);
  player.queueInsert = (items, options, callback) => insert(items, options,
    () => callback(new Error("Response lost after applying")));
  await controller.updateQueue(request);
  assert.equal(events.filter((event) => event === "insert").length, 1);
  assert.deepEqual(status.items.map((entry) => entry.media.customData.trackId), ["a", "b"]);
});

test("an unacknowledged command blocks further mutations until it settles", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
  const { controller, player, status, events } = receiver();
  const insert = player.queueInsert.bind(player);
  let acknowledge;
  player.queueInsert = (items, options, callback) => insert(items, options, () => { acknowledge = callback; });
  const first = assert.rejects(controller.updateQueue(request), /still unconfirmed/);
  await flush();
  assert.equal(typeof acknowledge, "function");
  t.mock.timers.tick(10_000);
  await flush();
  t.mock.timers.tick(10_000);
  await first;
  const second = assert.rejects(controller.updateQueue(request), /still unconfirmed/);
  await flush();
  t.mock.timers.tick(10_000);
  await second;
  assert.equal(events.filter((event) => event === "insert").length, 1);
  assert.ok(!events.includes("remove"));
  acknowledge(null);
  await flush();
  await controller.updateQueue(request);
  assert.deepEqual(status.items.map((entry) => entry.media.customData.trackId), ["a", "b"]);
  assert.equal(events.filter((event) => event === "insert").length, 1);
});

test("automatic track transition during insertion stops the old queue update", async () => {
  const { controller, player, status, events } = receiver();
  const insert = player.queueInsert.bind(player);
  player.queueInsert = (items, options, callback) => insert(items, options, () => {
    status.currentItemId = 2;
    status.media.customData.trackId = "c";
    callback(null);
  });
  const result = await controller.updateQueue(request);
  assert.equal(result.currentTrackId, "c");
  assert.ok(!events.includes("remove"));
  assert.ok(!events.includes("reorder"));
});

test("replaces only the future original when its compatible WAV becomes ready", async () => {
  const { controller, status, events } = receiver();
  status.items = [item("a", 1), { ...item("b", 2), media: { ...item("b", 2).media,
    contentId: "http://localhost/b.aif" } }];
  const wav = { ...track("b"), castUrl: "http://localhost/b.wav", fileExtension: ".aif", contentType: "audio/wav",
    castDeliveryMode: "wav-lossless", castDeliveryBits: 16, castDeliverySampleRate: 48000 };
  await controller.updateQueue({ ...request, tracks: [track("a"), wav] });
  assert.deepEqual(status.items.map((entry) => entry.itemId), [1, 3]);
  assert.equal(status.currentItemId, 1);
  assert.equal(status.items[1].media.contentId, wav.castUrl);
  assert.equal(status.items[1].media.contentType, "audio/wav");
  assert.equal(status.items[1].media.customData.deliveryMode, "wav-lossless");
  await controller.updateQueue({ ...request, tracks: [track("a"), wav] });
  assert.equal(events.filter((event) => event === "insert").length, 1);
  assert.equal(events.filter((event) => event === "remove").length, 1);
});

test("a native queue stops before an unprepared track instead of jumping past it", async () => {
  const { controller, status } = receiver();
  const pending = { ...track("b"), castRequiresPreparation: true };
  await controller.updateQueue({ ...request, tracks: [track("a"), pending, track("c")] });
  assert.deepEqual(status.items.map((entry) => entry.itemId), [1]);
  assert.equal(status.currentItemId, 1);
  assert.equal(controller.getState().queuePreparationBlocked, true);
});

test("a truncated native queue cannot wrap past a track waiting for preparation", async () => {
  const { controller } = receiver();
  const player = new EventEmitter();
  controller.player = player;
  controller.queueAllowed = true;
  controller.state = { connected: true, deviceId: "speaker" };
  player.queueLoad = (items, options, callback) => {
    assert.equal(options.repeatMode, "REPEAT_OFF");
    assert.deepEqual(items.map((entry) => entry.media.customData.trackId), ["a"]);
    callback(null, { playerState: "PLAYING", media: items[0].media, repeatMode: "REPEAT_OFF" });
  };
  const result = await controller.castQueue({ ...request, repeatMode: "all",
    tracks: [track("a"), { ...track("b"), castRequiresPreparation: true }, track("c")] });
  assert.equal(result.queuePreparationBlocked, true);
  assert.equal(result.repeatMode, "all");
});

test("queued requests cannot mutate a newer playback generation", async () => {
  const { controller, events } = receiver();
  const operation = controller.updateQueue(request);
  controller.queueGeneration += 1;
  await operation;
  assert.deepEqual(events, []);
});

test("a replaced session cannot receive continuation of an old update", async () => {
  const { controller, player, events } = receiver();
  const insert = player.queueInsert.bind(player);
  player.queueInsert = (items, options, callback) => insert(items, options, () => {
    controller.player = {};
    controller.queueGeneration += 1;
    callback(null);
  });
  await assert.rejects(controller.updateQueue(request), /session or playback request changed/);
  assert.ok(!events.includes("remove"));
});

test("FINISHED remains valid for IDLE, but is not inherited by a playing new track", () => {
  const { controller } = receiver();
  controller.applyStatus({ playerState: "IDLE", idleReason: "FINISHED", media: { customData: { trackId: "b" } } });
  assert.equal(controller.getState().idleReason, "FINISHED");
  controller.applyStatus({ playerState: "PLAYING", idleReason: "FINISHED", media: { customData: { trackId: "c" } } });
  assert.equal(controller.getState().idleReason, undefined);
});

test("direct playback recovery restores the active track identity before retrying", async () => {
  const { controller } = receiver();
  controller.state = { connected: true, deviceId: "speaker", playerState: "IDLE" };
  controller.rememberDelivery = () => {};
  let attempts = 0;
  controller.tryDirectCandidates = async () => {
    attempts += 1;
    if (attempts === 1) return false;
    assert.equal(controller.getState().currentTrackId, "a");
    assert.equal(controller.getState().duration, 120);
    return true;
  };
  controller.recoverCurrentDevice = async () => {
    controller.state = { connected: true, deviceId: "speaker", playerState: "IDLE" };
    return true;
  };

  const result = await controller.castTrack(track("a"));
  assert.equal(attempts, 2);
  assert.equal(result.currentTrackId, "a");
  assert.equal(result.duration, 120);
});

test("queue playback recovery restores the active track identity before retrying", async () => {
  const { controller } = receiver();
  controller.state = { connected: true, deviceId: "speaker", playerState: "IDLE" };
  controller.queueAllowed = true;
  controller.rememberDelivery = () => {};
  let attempts = 0;
  controller.tryQueueLoad = async () => {
    attempts += 1;
    if (attempts === 1) return false;
    assert.equal(controller.getState().currentTrackId, "a");
    assert.equal(controller.getState().duration, 120);
    return true;
  };
  controller.recoverCurrentDevice = async () => {
    controller.state = { connected: true, deviceId: "speaker", playerState: "IDLE" };
    return true;
  };

  const result = await controller.castQueue(request);
  assert.equal(attempts, 2);
  assert.equal(result.currentTrackId, "a");
  assert.equal(result.duration, 120);
});

test("an untried AIFF is sent alone and later tracks with its rejected profile go straight to WAV", async () => {
  const { controller } = receiver();
  const player = new EventEmitter();
  const aiff = { ...track("a"), castUrl: "http://localhost/a.aiff", format: "AIFF", contentType: "audio/aiff" };
  const wav = { ...track("b"), castUrl: "http://localhost/b.wav", format: "WAV", contentType: "audio/wav" };
  const attempts = [];
  const prepared = [];
  controller.player = player;
  controller.queueAllowed = true;
  controller.state = { connected: true, deviceId: "tv", customReceiver: false };
  assert.equal(controller.shouldPrewarmWav(aiff), true);
  controller.recoverCurrentDevice = async () => false;
  controller.createLosslessFallback = async (selected) => {
    prepared.push(selected.id);
    return "http://localhost/a-compat.wav";
  };
  player.queueLoad = () => assert.fail("AIFF must be sent alone on this receiver");
  player.load = (media, _options, callback) => {
    attempts.push(media.contentType);
    callback(null, media.contentType === "audio/aiff"
      ? { playerState: "IDLE", idleReason: "ERROR" }
      : { playerState: "PLAYING" });
  };

  const result = await controller.castQueue({ ...request, tracks: [aiff, wav] });
  assert.deepEqual(attempts, ["audio/aiff", "audio/wav"]);
  assert.deepEqual(prepared, ["a"]);
  assert.equal(result.currentTrackId, "a");
  assert.equal(result.deliveryMode, "wav-lossless");
  assert.equal(result.queueActive, false);
  const nextAiff = { ...aiff, id: "c", castUrl: "http://localhost/c.aiff" };
  assert.equal((await controller.castQueue({ ...request, tracks: [nextAiff, wav] })).currentTrackId, "c");
  assert.deepEqual(attempts, ["audio/aiff", "audio/wav", "audio/wav"]);
  assert.deepEqual(prepared, ["a", "c"]);
  assert.equal(controller.queueAllowed, true);
});

test("AIFF that played as-is can use the native queue on that receiver", async () => {
  const { controller } = receiver();
  const player = new EventEmitter();
  const aiff = { ...track("a"), fileExtension: ".aiff", contentType: "audio/aiff" };
  controller.player = player;
  controller.queueAllowed = true;
  controller.state = { connected: true, deviceId: "tv" };
  controller.tryDirectCandidates = async () => true;
  const singleResult = await controller.castQueue({ ...request, tracks: [aiff, track("b")] });
  assert.equal(singleResult.queueActive, false);
  assert.equal(controller.shouldPrewarmWav(aiff), false);
  player.queueLoad = (items, _options, callback) => callback(null, { playerState: "PLAYING", media: items[0].media });
  const queueResult = await controller.castQueue({ ...request, tracks: [aiff, track("b")] });
  assert.equal(queueResult.queueActive, true);
});

test("a selected prewarmed WAV starts directly in the native queue", async () => {
  const { controller } = receiver();
  const player = new EventEmitter();
  controller.player = player;
  controller.queueAllowed = true;
  controller.state = { connected: true, deviceId: "speaker" };
  controller.createLosslessFallback = async () => assert.fail("must reuse the prepared WAV");
  const wav = { ...track("a"), fileExtension: ".aiff", castUrl: "http://localhost/a.wav", contentType: "audio/wav",
    castOriginalUrl: "http://localhost/a.aiff", castOriginalContentType: "audio/aiff",
    castDeliveryMode: "wav-lossless", castDeliveryBits: 16, castDeliverySampleRate: 48000 };
  player.queueLoad = (items, _options, callback) => {
    assert.equal(items[0].media.contentId, wav.castUrl);
    assert.equal(items[0].media.contentType, "audio/wav");
    callback(null, { playerState: "PLAYING", media: items[0].media });
  };
  const result = await controller.castQueue({ ...request, tracks: [wav, track("b")] });
  assert.equal(result.queueActive, true);
  assert.equal(result.deliveryMode, "wav-lossless");
  assert.equal(result.deliverySampleRate, 48000);
  assert.equal(controller.getPreferredPrewarmDelivery({ ...wav, fileExtension: ".aif", contentType: "audio/aiff" }), "wav");
});

test("a WAV fallback learned for a non-FLAC and non-AIFF format is receiver-specific", () => {
  const { controller } = receiver();
  const ogg = { ...track("a"), fileExtension: ".ogg", sampleRate: 48000 };
  controller.state.deviceId = "speaker";
  assert.equal(controller.shouldPrewarmWav(ogg), false);
  controller.rememberDelivery(ogg, "wav");
  assert.equal(controller.shouldPrewarmWav(ogg), true);
  assert.equal(controller.canQueueOriginal(ogg), false);
  assert.equal(controller.shouldPrewarmWav({ ...ogg, fileExtension: ".mp3" }), false);
  controller.state.deviceId = "other";
  assert.equal(controller.shouldPrewarmWav(ogg), false);
  assert.equal(controller.canQueueOriginal(ogg), true);
});

test("a detected queue skip falls back without reconnecting or disabling healthy queues", async () => {
  const { controller } = receiver();
  const player = new EventEmitter();
  const attempts = [];
  const diagnostics = [];
  controller.player = player;
  controller.queueAllowed = true;
  controller.state = { connected: true, deviceId: "tv", customReceiver: false };
  controller.reportDiagnostic = (event, data) => diagnostics.push({ event, ...data });
  controller.recoverCurrentDevice = () => assert.fail("a detected skip must not reconnect");
  controller.createLosslessFallback = async (selected) => {
    assert.equal(selected.id, "a");
    return "http://localhost/a-compat.wav";
  };
  player.on("status", (status) => controller.applyStatus(status));
  player.queueLoad = (items, options, callback) => {
    attempts.push("queue");
    const selected = items[options.startIndex].media;
    player.emit("status", { playerState: "IDLE", idleReason: "ERROR", currentItemId: 41 });
    const playing = { playerState: "PLAYING", currentItemId: 42,
      items: [{ itemId: 41, media: selected }, { itemId: 42, media: items[1].media }] };
    player.emit("status", playing);
    callback(null, playing);
  };
  player.load = (media, _options, callback) => {
    attempts.push(media.contentType);
    callback(null, media.contentType === "audio/wav"
      ? { playerState: "PLAYING" }
      : { playerState: "IDLE", idleReason: "ERROR" });
  };
  const result = await controller.castQueue({ ...request, tracks: [
    { ...track("a"), contentType: "audio/mpeg" }, { ...track("b"), contentType: "audio/wav" }
  ] });
  assert.deepEqual(attempts, ["queue", "audio/mpeg", "audio/wav"]);
  assert.equal(result.currentTrackId, "a");
  assert.equal(result.queueActive, false);
  assert.equal(controller.queueAllowed, true);
  assert.ok(diagnostics.some((entry) => entry.event === "cast-queue-start-mismatch" && entry.reportedTrackId === "b"));
});

test("QUEUE_LOAD verifies a compact acknowledgement using the receiver's current content URL", async () => {
  const { controller } = receiver();
  const player = new EventEmitter();
  controller.player = player;
  controller.queueAllowed = true;
  let reads = 0;
  player.queueLoad = (_items, _options, callback) => callback(null, { playerState: "PLAYING", currentItemId: 41 });
  player.getStatus = (callback) => {
    reads += 1;
    callback(null, { playerState: "PLAYING", currentItemId: 41, media: { contentId: track("a").castUrl } });
  };
  const result = await controller.castQueue(request);
  assert.equal(reads, 1);
  assert.equal(result.currentTrackId, "a");
  assert.equal(result.queueActive, true);
});

test("QUEUE_LOAD rejects a different item that starts during playback confirmation", async () => {
  const { controller } = receiver();
  const player = new EventEmitter();
  controller.player = player;
  player.on("status", (status) => controller.applyStatus(status));
  player.queueLoad = (_items, _options, callback) => {
    callback(null, { playerState: "PLAYING", currentItemId: 41, media: item("a", 41).media });
    setImmediate(() => player.emit("status", { playerState: "PLAYING", currentItemId: 42 }));
  };
  assert.equal(await controller.tryQueueLoad(request.tracks, 0, track("a").castUrl, "audio/mpeg", "original", request, 0), "skipped");
  assert.equal(controller.getState().queueActive, false);
});

test("QUEUE_LOAD allows a confirmed track to finish and advance naturally", async () => {
  const { controller } = receiver();
  const player = new EventEmitter();
  controller.player = player;
  player.on("status", (status) => controller.applyStatus(status));
  player.queueLoad = (_items, _options, callback) => {
    callback(null, { playerState: "PLAYING", currentItemId: 41, media: item("a", 41).media });
    setImmediate(() => {
      player.emit("status", { playerState: "IDLE", idleReason: "FINISHED", currentItemId: 41 });
      player.emit("status", { playerState: "PLAYING", currentItemId: 42, media: item("b", 42).media });
    });
  };
  assert.equal(await controller.tryQueueLoad(request.tracks, 0, track("a").castUrl, "audio/mpeg", "original", request, 0), true);
  assert.equal(controller.getState().currentTrackId, "b");
  assert.equal(controller.getState().queueActive, true);
});

test("a compact next-track status advances the retained queue current marker", () => {
  const { controller } = receiver();
  controller.state = {
    ...controller.state,
    currentTrackId: "a",
    queueItems: [
      { trackId: "a", current: true, group: "current" },
      { trackId: "b", current: false, group: "scheduled" },
      { trackId: "c", current: false, group: "scheduled" }
    ]
  };
  controller.applyStatus({ playerState: "PLAYING", media: { customData: { trackId: "b" } } });
  assert.deepEqual(controller.getState().queueItems?.map((item) => [item.trackId, item.current]), [
    ["a", false], ["b", true], ["c", false]
  ]);
});

test("stale custom receiver status cannot turn off a pending local queue mode change", () => {
  const { controller } = receiver();
  controller.state = { ...controller.state, customReceiver: true, repeatMode: "all", shuffle: true };
  controller.queueModeIntent = { repeatMode: "all", shuffle: true, protectedUntil: Date.now() + 12_000 };
  controller.applyStatus({
    playerState: "PLAYING",
    repeatMode: "REPEAT_OFF",
    queueData: { repeatMode: "REPEAT_OFF", shuffle: false }
  });
  assert.equal(controller.getState().repeatMode, "all");
  assert.equal(controller.getState().shuffle, true);
  assert.ok(controller.queueModeIntent);
});

test("custom receiver acknowledgement stays protected from a later stale status", () => {
  const { controller } = receiver();
  controller.state = { ...controller.state, customReceiver: true, repeatMode: "all", shuffle: true };
  controller.queueModeIntent = { repeatMode: "all", shuffle: true, protectedUntil: Date.now() + 12_000 };
  controller.applyStatus({
    playerState: "PLAYING",
    customData: { flacCastQueueModes: { repeatMode: "REPEAT_ALL", shuffle: true } }
  });
  assert.equal(controller.getState().repeatMode, "all");
  assert.equal(controller.getState().shuffle, true);
  assert.ok(controller.queueModeIntent);

  controller.applyStatus({
    playerState: "PLAYING",
    customData: { flacCastQueueModes: { repeatMode: "REPEAT_OFF", shuffle: false } }
  });
  assert.equal(controller.getState().repeatMode, "all");
  assert.equal(controller.getState().shuffle, true);
  assert.ok(controller.queueModeIntent);
});

test("a later explicit Google Home queue mode change replaces an unconfirmed local intent", () => {
  const { controller } = receiver();
  controller.state = { ...controller.state, customReceiver: true, repeatMode: "all", shuffle: true };
  controller.queueModeIntent = { repeatMode: "all", shuffle: true, protectedUntil: Date.now() - 1 };
  controller.applyStatus({
    playerState: "PLAYING",
    customData: { flacCastQueueModes: { repeatMode: "REPEAT_OFF", shuffle: false } }
  });
  assert.equal(controller.getState().repeatMode, "off");
  assert.equal(controller.getState().shuffle, false);
  assert.equal(controller.queueModeIntent, undefined);
});

test("volume changes never call a client whose receiver controller has already closed", async () => {
  const controller = Object.create(CastController.prototype);
  let called = 0;
  const events = [];
  const client = { receiver: null, close() {}, setVolume() { called += 1; } };
  Object.assign(controller, { client, player: {}, state: { connected: true, deviceId: "speaker", playerState: "PLAYING" },
    queueAllowed: true, reportDiagnostic: (event) => events.push(event) });
  await assert.rejects(controller.setVolume(.5), /intentará reconectarse/);
  assert.equal(called, 0);
  assert.equal(controller.getState().connected, false);
  assert.match(controller.getState().error, /volumen/);
});

test("a stale volume callback cannot overwrite a replacement Cast session", async () => {
  const controller = Object.create(CastController.prototype);
  let callback;
  const client = { receiver: {}, setVolume(_value, done) { callback = done; } };
  Object.assign(controller, { client, player: {}, state: { connected: true, volumeLevel: .2 }, reportDiagnostic() {} });
  const operation = controller.setVolume(.8);
  controller.client = { receiver: {} };
  callback(null, { level: .8 });
  await assert.rejects(operation, /sesión Cast cambió/);
  assert.equal(controller.getState().volumeLevel, .2);
});

test("a stale playback command cannot overwrite a replacement Cast session", async () => {
  const controller = Object.create(CastController.prototype);
  const events = [];
  let callback;
  const player = { pause(done) { callback = done; } };
  Object.assign(controller, {
    player,
    state: { connected: true, currentTrackId: "a", currentTime: 20, playerState: "PLAYING" },
    reportDiagnostic: (event, data) => events.push({ event, ...data }),
    lastStatusDiagnosticSignature: ""
  });
  const operation = controller.command("pause", "test-control");
  controller.player = { pause() {} };
  callback(null, { playerState: "PAUSED", currentTime: 20 });
  await assert.rejects(operation, /sesión Cast cambió/);
  assert.equal(controller.getState().playerState, "PLAYING");
  assert.ok(events.some((entry) => entry.event === "cast-command-request" && entry.origin === "test-control"));
  assert.ok(events.some((entry) => entry.event === "cast-command-failed"));
  assert.ok(!events.some((entry) => entry.event === "cast-command-ack"));
});

test("seek keeps the requested position when the receiver acknowledgement omits it", async () => {
  const controller = Object.create(CastController.prototype);
  const events = [];
  const player = { seek(target, done) { done(null, { playerState: "PLAYING" }); } };
  Object.assign(controller, {
    player,
    state: { connected: true, currentTrackId: "a", currentTime: 20, duration: 120, playerState: "PLAYING" },
    stateUpdatedAt: Date.now(),
    reportDiagnostic: (event, data) => events.push({ event, ...data }),
    lastStatusDiagnosticSignature: ""
  });
  const state = await controller.seek(100);
  assert.ok(state.currentTime >= 100 && state.currentTime < 100.1);
  assert.ok(events.some((entry) => entry.event === "cast-seek-request" && entry.target === 100));
  assert.ok(events.some((entry) => entry.event === "cast-seek-ack" && entry.currentTime === 100));
});

test("a stale seek callback cannot overwrite a replacement Cast session", async () => {
  const controller = Object.create(CastController.prototype);
  const events = [];
  let callback;
  const player = { seek(_target, done) { callback = done; } };
  Object.assign(controller, {
    player,
    state: { connected: true, currentTrackId: "a", currentTime: 20, duration: 120, playerState: "PLAYING" },
    stateUpdatedAt: Date.now(),
    reportDiagnostic: (event, data) => events.push({ event, ...data }),
    lastStatusDiagnosticSignature: ""
  });
  const operation = controller.seek(100);
  controller.player = { seek() {} };
  callback(null, { playerState: "PLAYING", currentTime: 100 });
  await assert.rejects(operation, /sesión Cast cambió/);
  assert.ok(controller.getState().currentTime >= 20 && controller.getState().currentTime < 20.1);
  assert.ok(events.some((entry) => entry.event === "cast-seek-failed"));
  assert.ok(!events.some((entry) => entry.event === "cast-seek-ack"));
});

test("receiver stall recovery seeks once, preserves pause and resets for new media", () => {
  const EventType = {
    PLAYER_LOAD_COMPLETE: "load-complete",
    TIME_UPDATE: "time-update",
    PLAYING: "playing",
    PAUSE: "pause"
  };
  const listeners = new Map();
  const seeks = [];
  const recoveries = [];
  let clock = 0;
  let position = 0;
  let state = "PLAYING";
  let timer;
  const playerManager = {
    addEventListener(type, listener) { listeners.set(type, listener); },
    getRawCurrentTimeSec() { return position; },
    getPlayerState() { return state; },
    getDurationSec() { return 240; },
    getMediaInformation() { return { contentId: "track" }; },
    seek(target) { seeks.push(target); }
  };
  const recovery = installStallRecovery(playerManager, EventType, {
    now: () => clock,
    setInterval: (callback) => { timer = callback; return 1; },
    clearInterval: () => undefined,
    onRecovery: (details) => recoveries.push(details)
  });

  listeners.get(EventType.PLAYER_LOAD_COMPLETE)();
  clock = 1000;
  position = 2;
  listeners.get(EventType.TIME_UPDATE)();
  clock = 9000;
  timer();
  assert.deepEqual(seeks, [1.75]);
  assert.equal(recoveries.length, 1);

  clock = 20000;
  timer();
  assert.equal(seeks.length, 1, "a stalled item is recovered at most once");

  position = 20;
  listeners.get(EventType.PLAYER_LOAD_COMPLETE)();
  clock = 21000;
  position = 21;
  listeners.get(EventType.TIME_UPDATE)();
  state = "PAUSED";
  clock = 30000;
  timer();
  assert.equal(seeks.length, 1, "a deliberate pause is never recovered");
  recovery.dispose();
});

test("HTTP serves complete open ranges, supports suffixes and reports interrupted transfers", async () => {
  const folder = await mkdtemp(join(tmpdir(), "flac-cast-http-test-"));
  const file = join(folder, "sample.flac");
  const data = Buffer.alloc(20 * 1024 * 1024, 7);
  await writeFile(file, data);
  const events = [];
  const server = new MediaServer((event, payload) => events.push({ event, ...payload }));
  try {
    await server.start();
    assert.equal(server.server.timeout, 0);
    const { localUrl } = server.register(file);
    let response = await fetch(localUrl, { headers: { Range: "bytes=2-5" } });
    assert.equal(response.status, 206);
    assert.equal((await response.arrayBuffer()).byteLength, 4);
    response = await fetch(localUrl, { headers: { Range: "bytes=-3" } });
    assert.equal(response.status, 206);
    assert.equal((await response.arrayBuffer()).byteLength, 3);
    response = await fetch(localUrl, { headers: { Range: "bytes=1024-" } });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get("content-range"), `bytes 1024-${data.length - 1}/${data.length}`);
    assert.equal((await response.arrayBuffer()).byteLength, data.length - 1024);
    response = await fetch(localUrl, { headers: { Range: "bytes=0-2,5-7" } });
    assert.equal(response.status, 200);
    assert.equal((await response.arrayBuffer()).byteLength, data.length);
    response = await fetch(localUrl, { headers: { Range: "bytes=-" } });
    assert.equal(response.status, 416);
    await response.arrayBuffer();
    response = await fetch(localUrl, { headers: { Range: "bytes=999999999-" } });
    assert.equal(response.status, 416);
    await response.arrayBuffer();
    await new Promise((resolve, reject) => {
      const req = get(localUrl, (res) => res.once("data", () => { res.destroy(); resolve(); }));
      req.on("error", reject);
    });
    for (let attempt = 0; attempt < 50 && !events.some((event) => event.outcome === "interrupted"); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(events.some((event) => event.outcome === "interrupted"));
    assert.ok(events.some((event) => event.outcome === "response-finished" && event.status === 206));
    assert.ok(!JSON.stringify(events).includes(file));
    const terminalIds = events.filter((event) => event.event === "media-transfer").map((event) => event.requestId);
    assert.equal(new Set(terminalIds).size, terminalIds.length);
  } finally {
    server.server?.closeAllConnections();
    server.stop();
    await rm(folder, { recursive: true, force: true });
  }
});

test("streamed FLAC removes pictures/padding, preserves audio, supports every range boundary and decodes identically", async () => {
  const folder = await mkdtemp(join(tmpdir(), "flac-stream-test-"));
  const server = new MediaServer();
  try {
    const ffmpeg = require("ffmpeg-static");
    const exec = promisify(execFile);
    const original = join(folder, "original.flac");
    await exec(ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
      "-ar", "192000", "-sample_fmt", "s32", "-c:a", "flac", original], { windowsHide: true });
    const raw = await readFile(original);
    let offset = 4;
    const retained = [];
    while (true) {
      const type = raw[offset] & 127;
      const length = raw.readUIntBE(offset + 1, 3);
      const last = Boolean(raw[offset] & 128);
      if (type !== 1 && type !== 6) {
        const block = Buffer.from(raw.subarray(offset, offset + 4 + length));
        block[0] = type;
        retained.push(block);
      }
      offset += 4 + length;
      if (last) break;
    }
    const audio = raw.subarray(offset);
    const padding = Buffer.alloc(512 * 1024 + 4);
    padding[0] = 0x81;
    padding.writeUIntBE(padding.length - 4, 1, 3);
    const picture = Buffer.alloc(1028); picture[0] = 6; picture.writeUIntBE(1024, 1, 3);
    const source = join(folder, "padded.flac");
    await writeFile(source, Buffer.concat([Buffer.from("fLaC"), ...retained, picture, padding, audio]));
    const canonical = retained.map((block) => Buffer.from(block));
    canonical.at(-1)[0] |= 128;
    const prefix = Buffer.concat([Buffer.from("fLaC"), ...canonical]);
    const expected = Buffer.concat([prefix, audio]);
    await server.start();
    const { localUrl } = await server.registerFlacStream(source);
    const full = await fetch(localUrl);
    assert.equal(Number(full.headers.get("content-length")), expected.length);
    const actual = Buffer.from(await full.arrayBuffer());
    assert.deepEqual(actual, expected);
    for (const [start, end] of [[0,3],[0,prefix.length - 1],[prefix.length - 2,prefix.length + 8],
      [prefix.length,prefix.length + 1024],[expected.length - 5,expected.length - 1]]) {
      const res = await fetch(localUrl, { headers: { Range: `bytes=${start}-${end}` } });
      assert.equal(res.status, 206);
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), expected.subarray(start,end + 1));
    }
    const head = await fetch(localUrl, {method: "HEAD"});
    assert.equal(Number(head.headers.get("content-length")), expected.length);
    const suffix = await fetch(localUrl, {headers:{Range:"bytes=-19"}});
    assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), expected.subarray(-19));
    const output = join(folder, "streamed.flac");
    await writeFile(output, actual);
    const decodeHash = async (file) => (await exec(ffmpeg, ["-v","error","-i",file,"-map","0:a:0","-f","hash","-hash","sha256","-"], {windowsHide:true})).stdout;
    assert.equal(await decodeHash(original), await decodeHash(output));
    // The same original source URL must not retain obsolete layout metadata.
    await writeFile(source, raw);
    await utimes(source, new Date(), new Date(Date.now() + 2000));
    const changed = await fetch(localUrl);
    assert.deepEqual(Buffer.from(await changed.arrayBuffer()), expected);
  } finally {
    server.server?.closeAllConnections(); server.stop();
    await rm(folder, {recursive:true,force:true});
  }
});

test("eviction protects active, leased and upcoming files, skips temporary outputs and reports removed entries", async () => {
  const folder = await mkdtemp(join(tmpdir(), "flac-cache-test-"));
  const removed = [];
  const cache = new LosslessTranscoder((path) => removed.push(path));
  cache.cacheFolder = folder;
  try {
    const paths = Array.from({length:12}, (_,index) => join(folder, `${index}.flac`));
    for (const path of paths) await writeFile(path, Buffer.alloc(100));
    const temporary = join(folder, "in-progress.tmp.flac");
    await writeFile(temporary, Buffer.alloc(100));
    cache.setActiveFile(paths[0]);
    const release = cache.holdFile(paths[1]);
    cache.setUpcomingFiles([paths[2]]);
    await Promise.all([cache.pruneCache(paths[3]), cache.pruneCache(paths[3])]);
    for (const path of [temporary,...paths.slice(0,4)]) assert.ok((await stat(path)).isFile());
    assert.equal(removed.length, 4);
    for (const path of removed) await assert.rejects(stat(path), {code:"ENOENT"});
    release(); release();
    assert.equal(cache.heldFiles.size, 0);
  } finally { await rm(folder, {recursive:true,force:true}); }
});

test("prewarming a 32-bit 96 kHz AIFF shares the conversion with playback and reuses the WAV", async () => {
  const folder = await mkdtemp(join(tmpdir(), "flac-cast-aiff-prewarm-"));
  const source = join(folder, "sample.aiff");
  const directory = join(folder, "cache");
  const cache = new LosslessTranscoder();
  cache.cacheFolder = directory;
  try {
    const ffmpeg = require("ffmpeg-static");
    await promisify(execFile)(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
      "-ar", "96000", "-c:a", "pcm_s32be", source], { windowsHide: true });
    let conversions = 0;
    const convert = cache.convertToWav.bind(cache);
    cache.convertToWav = (...args) => { conversions += 1; return convert(...args); };
    const [prewarmed, selected] = await Promise.all([
      cache.toWav(source, 16, 96000, 48000), cache.toWav(source, 16, 96000, 48000)
    ]);
    assert.equal(selected, prewarmed);
    assert.equal(await cache.toWav(source, 16, 96000, 48000), prewarmed);
    assert.equal(conversions, 1);
    const wav = await readFile(prewarmed);
    assert.equal(wav.toString("ascii", 8, 12), "WAVE");
    assert.equal(wav.readUInt32LE(24), 48000);
    assert.equal(wav.readUInt16LE(34), 16);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("an evicted immutable HTTP entry returns 404 before audio headers rather than a false 206", async () => {
  const folder = await mkdtemp(join(tmpdir(), "flac-missing-test-"));
  const server = new MediaServer();
  try {
    const path = join(folder,"cached.flac"); await writeFile(path,Buffer.alloc(100));
    await server.start();
    const { localUrl } = server.register(path,undefined,{immutable:true});
    await (await fetch(localUrl)).arrayBuffer();
    await rm(path);
    const missing = await fetch(localUrl,{headers:{Range:"bytes=0-20"}});
    assert.equal(missing.status,404);
  } finally {
    server.server?.closeAllConnections();server.stop();
    await rm(folder,{recursive:true,force:true});
  }
});
