import type { MediaEventPayload, MistNode, MistNodeOptions } from "@tik-choco/mistlib-web";
import { assertAppName } from "./app-name.js";
import { nodeIdFromDid } from "./node-id.js";
import { mistSignalingConfig } from "./signaling.js";

/**
 * - `"tab"` (default): random, kept in sessionStorage, so a reload keeps it.
 * - `"page"`: random for every page load; nothing is stored.
 * - `{ did }`: derived from an Ed25519 `did:key`, as mistai's `peerAuth` requires. Two pages open at the
 *   same time must not use the same DID.
 */
export type NodeIdMode = "tab" | "page" | { did: string };

export interface NodeOptions {
  app: string;
  /** How the page gets its node id. Default `"tab"`. */
  nodeId?: NodeIdMode;
  /** sessionStorage key of the `"tab"` mode. Default `${app}:node-id`. */
  nodeIdKey?: string;
  config?: MistNodeOptions;
  onReady?: (node: MistNode) => void | Promise<void>;
  onError?: (error: unknown) => void;
}

let options: NodeOptions | undefined;
let locked = false;
let pageNodeId: string | null = null;
let derivedNodeId: string | null = null;

/** Configure once before resolving the page's node or node id. */
export function configureNode(input: NodeOptions): void {
  if (locked) throw new Error("Node configuration is already in use");
  assertAppName(input.app);
  if (input.nodeIdKey !== undefined && !input.nodeIdKey) throw new Error("nodeIdKey must not be empty");
  const { nodeId = "tab" } = input;
  if (nodeId !== "tab") {
    if (input.nodeIdKey !== undefined) throw new Error('nodeIdKey is only used with nodeId "tab"');
    if (nodeId !== "page" && typeof nodeId?.did !== "string") throw new TypeError('nodeId must be "tab", "page" or { did }');
  }
  // Derived here so that a bad DID fails at the call that supplied it.
  const derived = typeof nodeId === "object" ? nodeIdFromDid(nodeId.did) : null;
  options = { ...input };
  derivedNodeId = derived;
}

function nodeOptions(): NodeOptions {
  if (!options) throw new Error("Call configureNode() first");
  locked = true;
  return options;
}

export function currentNodeId(): string {
  const { app, nodeId = "tab", nodeIdKey = `${app}:node-id` } = nodeOptions();
  if (!pageNodeId && nodeId !== "tab") pageNodeId = derivedNodeId ?? crypto.randomUUID();
  if (!pageNodeId) {
    // A localStorage id would collide with every other tab on the origin.
    let id: string | null = null;
    try { id = sessionStorage.getItem(nodeIdKey); } catch { /* storage unavailable */ }
    if (!id) {
      id = crypto.randomUUID();
      try { sessionStorage.setItem(nodeIdKey, id); } catch { /* still stable within this page */ }
    }
    pageNodeId = id;
  }
  return pageNodeId;
}

// mistlib supports exactly one active browser node and one event callback per page.
let node: MistNode | null = null;
let initPromise: Promise<MistNode> | null = null;
let generation = 0;
let initGeneration = 0;
let enabled = true;
const disabled = new Set<() => void>();

function initialized(value: MistNode): boolean {
  // The runtime property is not yet exposed in mistlib-web's declarations.
  return (value as MistNode & { initialized: boolean }).initialized;
}

export function networkEnabled(): boolean { return enabled; }

function assertNetwork(): void {
  if (!enabled) throw new Error("Networking is disabled");
}

export function onNetworkDisabled(callback: () => void): () => void {
  disabled.add(callback);
  return () => { disabled.delete(callback); };
}

export function setNetworkEnabled(value: boolean): void {
  if (enabled === value) return;
  enabled = value;
  if (enabled) return;
  generation++;
  const errors: unknown[] = [];
  roomPeers.clear();
  remoteTracks.clear();
  // Release higher-level handles first, but always decommission the node.
  for (const stop of [...disabled].reverse()) {
    try { stop(); } catch (error) { errors.push(error); }
  }
  if (node) {
    extraRooms.delete(node);
    if (initialized(node)) node.leaveAllRooms();
  }
  if (errors.length) throw errors[0];
}

function assertGeneration(started: number): void {
  if (started !== generation) throw new Error("Networking session changed");
  assertNetwork();
}

export async function ensureNode(): Promise<MistNode> {
  assertNetwork();
  const settings = nodeOptions();
  if (initPromise) {
    if (initGeneration === generation) return initPromise;
    await initPromise.catch(() => {});
    return ensureNode();
  }
  if (node && initialized(node)) return node;
  const started = initGeneration = generation;
  const pending = (async () => {
    const { MistNode } = await import("@tik-choco/mistlib-web");
    assertGeneration(started);
    const config = { ...mistSignalingConfig(), ...settings.config };
    node ??= new MistNode(currentNodeId(), config);
    try {
      await node.init();
      assertGeneration(started);
      node.setConfig(config);
      await settings.onReady?.(node);
      assertGeneration(started);
      return node;
    } catch (error) {
      // A stale init may have finished after the disable callback saw an uninitialized node.
      if (initialized(node)) {
        extraRooms.delete(node);
        node.leaveAllRooms();
      }
      if (started === generation && enabled) {
        try { settings.onError?.(error); } catch { /* preserve the initialization error */ }
      }
      throw error;
    }
  })();
  initPromise = pending;
  const clear = () => { if (initPromise === pending) initPromise = null; };
  pending.then(clear, clear);
  return pending;
}

export type RoomEventHandler = (eventType: number, fromId: string, payload: unknown) => void;
const roomSubscribers = new Map<string, Set<RoomEventHandler>>();
let dispatchInstalledOn: MistNode | null = null;

function dispatchRoomEvent(eventType: number, fromId: string, payload: unknown, roomId: string): void {
  if (roomId) {
    trackRoomPeers(eventType, fromId, roomId);
    try {
      for (const handler of roomSubscribers.get(roomId) ?? []) handler(eventType, fromId, payload);
    } finally {
      // After the handlers, so that an app knows the peer before its tracks.
      if (eventType === 2) deliverTracks();
    }
    return;
  }
  // Unattributed topology hints only request a room-local refresh; never fan out data.
  if (![2, 3, 4, 5, 6, 8, 9].includes(eventType)) return;
  for (const subs of roomSubscribers.values()) for (const handler of subs) handler(4, "", null);
}

function installRoomDispatch(target: MistNode): void {
  if (dispatchInstalledOn === target) return;
  target.onEvent(dispatchRoomEvent);
  dispatchInstalledOn = target;
}

export function subscribeRoom(roomId: string, handler: RoomEventHandler): () => void {
  if (!node || !initialized(node)) throw new Error("subscribeRoom() called before ensureNode() resolved");
  installRoomDispatch(node);
  let subs = roomSubscribers.get(roomId);
  if (!subs) { subs = new Set(); roomSubscribers.set(roomId, subs); }
  subs.add(handler);
  return () => {
    const current = roomSubscribers.get(roomId);
    if (!current) return;
    current.delete(handler);
    if (!current.size) roomSubscribers.delete(roomId);
  };
}

export type RoomMediaHandler = (eventType: number, payload: MediaEventPayload) => void;
interface MediaSubscription { roomId: string; handler: RoomMediaHandler }
interface RemoteTrack { payload: MediaEventPayload; seen: Set<MediaSubscription> }
const mediaSubscriptions = new Set<MediaSubscription>();
const remoteTracks = new Set<RemoteTrack>();
const roomPeers = new Map<string, Set<string>>();
let mediaInstalledOn: MistNode | null = null;

// mistlib reports a track without its room, and before the peer counts as connected in that room. So a
// track waits here until its sender is connected in a subscribed room, and goes to every such room.
function trackRoomPeers(eventType: number, peer: string, roomId: string): void {
  if (eventType === 2) {
    let peers = roomPeers.get(roomId);
    if (!peers) { peers = new Set(); roomPeers.set(roomId, peers); }
    peers.add(peer);
    return;
  }
  // 3: one peer left the room. 12: this page left it.
  if (eventType !== 3 && eventType !== 12) return;
  const gone = (id: string) => eventType === 12 || id === peer;
  if (eventType === 12) roomPeers.delete(roomId);
  else roomPeers.get(roomId)?.delete(peer);
  // A track that is still live may belong to a new connection, so it is offered again after a reconnect.
  for (const track of remoteTracks) {
    if (gone(track.payload.fromId)) for (const sub of track.seen) if (sub.roomId === roomId) track.seen.delete(sub);
  }
  dropEndedTracks();
}

// Closing a connection ends its tracks without an event.
function dropEndedTracks(): void {
  for (const track of remoteTracks) if (track.payload.track?.readyState === "ended") remoteTracks.delete(track);
}

function callMediaHandler(sub: MediaSubscription, eventType: number, payload: MediaEventPayload): void {
  if (!mediaSubscriptions.has(sub)) return;
  // One failing subscriber must not keep the event from the others; the error still surfaces as uncaught.
  try { sub.handler(eventType, payload); } catch (error) { queueMicrotask(() => { throw error; }); }
}

function deliverTracks(): void {
  dropEndedTracks();
  for (const track of [...remoteTracks]) {
    for (const sub of [...mediaSubscriptions]) {
      if (track.seen.has(sub) || !roomPeers.get(sub.roomId)?.has(track.payload.fromId)) continue;
      track.seen.add(sub);
      callMediaHandler(sub, 100, track.payload);
    }
  }
}

function dispatchMediaEvent(eventType: number, payload: MediaEventPayload): void {
  if (eventType === 100) {
    remoteTracks.add({ payload, seen: new Set() });
    deliverTracks();
  } else if (eventType === 101) {
    // The same track can arrive once per shared room; the one that ended is meant.
    const same = [...remoteTracks].filter(({ payload: known }) => known.fromId === payload.fromId && known.trackId === payload.trackId);
    const removed = same.find(({ payload: known }) => known.track?.readyState === "ended") ?? same[0];
    if (!removed) return;
    remoteTracks.delete(removed);
    for (const sub of removed.seen) callMediaHandler(sub, 101, { ...payload, track: removed.payload.track });
  }
}

/**
 * Track events (100 added, 101 removed) of peers connected in this room, for any number of subscribers.
 * Subscribe before `acquireRoom()`: tracks that arrived before the page's first call are lost. Later
 * subscribers get the tracks that are already there, right after this call returns.
 */
export function subscribeRoomMedia(roomId: string, handler: RoomMediaHandler): () => void {
  if (!node || !initialized(node)) throw new Error("subscribeRoomMedia() called before ensureNode() resolved");
  installRoomDispatch(node);
  if (mediaInstalledOn !== node) {
    node.onMediaEvent(dispatchMediaEvent);
    mediaInstalledOn = node;
  }
  const sub = { roomId, handler };
  mediaSubscriptions.add(sub);
  queueMicrotask(deliverTracks);
  return () => {
    mediaSubscriptions.delete(sub);
    for (const track of remoteTracks) track.seen.delete(sub);
  };
}

export function toBytes(payload: unknown): Uint8Array | null {
  if (payload instanceof Uint8Array) return payload;
  if (payload instanceof ArrayBuffer) return new Uint8Array(payload);
  if (ArrayBuffer.isView(payload)) return new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
  if (Array.isArray(payload) && payload.every(v => Number.isInteger(v) && v >= 0 && v <= 255)) return Uint8Array.from(payload);
  return null;
}

export interface RoomLease { ready: Promise<void> | null; release(): void }
export interface RoomLeaseOptions {
  /**
   * Join deadline for this lease, in milliseconds. When an owned asynchronous join has not settled in
   * time, `ready` rejects with `RoomJoinTimeoutError` and the lease releases itself. Once no lease is
   * waiting, the abandoned join is left so a later acquire starts a fresh one.
   */
  timeoutMs?: number;
}
export class RoomJoinTimeoutError extends Error {
  readonly room: string;
  constructor(room: string, timeoutMs: number) {
    super(`Joining room ${room} did not complete within ${timeoutMs} ms`);
    this.name = "RoomJoinTimeoutError";
    this.room = room;
  }
}
export interface ExtraRoomNode {
  joinRoom(room: string): void;
  joinRoomAsync?: (room: string) => Promise<unknown>;
  isRoomJoined?: (room: string) => boolean;
  leaveRoom(room: string): void;
}
interface ExtraRoom { refs: number; owned: boolean; settled: boolean; abandoned: boolean; ready: Promise<void> | null }
const extraRooms = new WeakMap<ExtraRoomNode, Map<string, ExtraRoom>>();

function assertTimeout(timeoutMs: number | undefined): void {
  if (timeoutMs !== undefined && !(Number.isFinite(timeoutMs) && timeoutMs > 0)) {
    throw new RangeError("timeoutMs must be a positive finite number");
  }
}

export function acquireRoom(roomId: string, options: RoomLeaseOptions = {}): RoomLease {
  assertNetwork();
  if (!node || !initialized(node)) throw new Error("acquireRoom() called before ensureNode() resolved");
  return acquireExtraRoom(node, roomId, options);
}

/** Lower-level lease helper for an explicitly supplied node. */
export function acquireExtraRoom(node: ExtraRoomNode, room: string, options: RoomLeaseOptions = {}): RoomLease {
  const { timeoutMs } = options;
  assertTimeout(timeoutMs);
  let rooms = extraRooms.get(node);
  if (!rooms) { rooms = new Map(); extraRooms.set(node, rooms); }
  let shared = rooms.get(room);
  const current = (entry: ExtraRoom) => extraRooms.get(node) === rooms && rooms.get(room) === entry;
  // Map/entry identity fences late joins from a previous networking generation.
  const cleanup = (entry: ExtraRoom) => {
    if (entry.refs || !current(entry)) return;
    if (!entry.settled) {
      // Released leases wait for an ordinary pending join; a timed-out one is abandoned now.
      if (!entry.abandoned) return;
      rooms.delete(room);
      node.leaveRoom(room);
      return;
    }
    rooms.delete(room);
    if (entry.owned) node.leaveRoom(room);
  };
  if (!shared) {
    const owned = !node.isRoomJoined?.(room);
    shared = { refs: 0, owned, settled: true, abandoned: false, ready: null };
    rooms.set(room, shared);
    if (owned && node.joinRoomAsync) {
      shared.settled = false;
      const entry = shared;
      try {
        entry.ready = node.joinRoomAsync(room).then(() => {
          entry.settled = true;
          // A join that completes after being abandoned may have outlived the earlier leave.
          if (entry.abandoned) {
            if (extraRooms.get(node) === rooms && !rooms.has(room)) node.leaveRoom(room);
            return;
          }
          cleanup(entry);
        }, error => {
          entry.settled = true;
          if (current(entry)) {
            rooms.delete(room);
            if (entry.owned) node.leaveRoom(room);
          }
          throw error;
        });
        void entry.ready.catch(() => {});
      } catch (error) { rooms.delete(room); node.leaveRoom(room); throw error; }
    } else if (owned) {
      try { node.joinRoom(room); } catch (error) { rooms.delete(room); throw error; }
    }
  }
  shared.refs++;
  const entry = shared;
  let active = true;
  const release = () => { if (!active) return; active = false; entry.refs--; cleanup(entry); };
  if (!entry.ready || entry.settled || timeoutMs === undefined) return { ready: entry.ready, release };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      if (entry.settled || !active) return;
      entry.abandoned = true;
      reject(new RoomJoinTimeoutError(room, timeoutMs));
      release();
    }, timeoutMs);
  });
  const ready = Promise.race([entry.ready, deadline]).finally(() => clearTimeout(timer));
  void ready.catch(() => {});
  return { ready, release: () => { clearTimeout(timer); release(); } };
}
