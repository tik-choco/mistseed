// Public room list and seat holding for games. Contract and limits: docs/lobby.md.
import { assertAppName } from "../app-name.js";
import { encodeResourceSegment } from "../auth/grant.js";
import { StateStore } from "../auth/state.js";
import {
  createEnvelopeNonce, createNonceCache, signEnvelope, verifyEnvelope, ENVELOPE_ID_MAX_BYTES, PEER_ENVELOPE_MAX_BYTES, PEER_FRESHNESS_MS,
  type DidIdentity, type DidSigner, type GrantV1, type JsonObject,
} from "../envelope/index.js";
import { DELIVERY_RELIABLE, DELIVERY_UNRELIABLE, EVENT_PEER_CONNECTED, EVENT_RAW, type MistDelivery } from "../mist-node.js";
import { toBytes } from "../node.js";
import {
  ANNOUNCE_TYPE, CLOSE_TYPE, REPLY_TYPE, REQUEST_TYPE, LOBBY_CAPACITY_MAX, LOBBY_HOLD_MAX_MS,
  isLobbyCapacity, isLobbyHold, isLobbyMode, isLobbyTitle, parseClose, parseListing, parseReply, parseRequest,
  type LobbyListing, type LobbyRefusal, type LobbyReply,
} from "./messages.js";
import { SeatTable, type LobbyPlayer, type LobbySeat } from "./seats.js";
import { sharedLobbyTransport, type LobbyConnection, type LobbyTransport } from "./transport.js";

export { LOBBY_CAPACITY_MAX, LOBBY_HOLD_MAX_MS, LOBBY_MODE_MAX_LENGTH, LOBBY_TITLE_MAX_LENGTH } from "./messages.js";
export type { LobbyListing, LobbyRefusal } from "./messages.js";
export type { LobbyPlayer, LobbySeat } from "./seats.js";
export { sharedLobbyTransport } from "./transport.js";
export type { LobbyConnection, LobbyTransport } from "./transport.js";

export const LOBBY_ANNOUNCE_MS = 10_000;
/** A room that has not been announced for this long leaves the list. */
export const LOBBY_ROOM_TTL_MS = 35_000;
export const LOBBY_MAX_ROOMS = 64;
const ANNOUNCE_MIN_GAP_MS = 2_000;
const DEFAULT_HOLD_MS = 30_000;
const DEFAULT_JOIN_TIMEOUT_MS = 15_000;
// Messages one peer may send per window, counted before any signature is checked.
const RATE_WINDOW_MS = 10_000;
const RATE_MAX = 10;
const MAX_SENDERS = 512;
const SENDER_TTL_MS = 2 * PEER_FRESHNESS_MS;
const EVENT_NEIGHBORS = 4;

/** A public room of someone else, as its host announced it. `title` is untrusted text. */
export interface LobbyRoom extends LobbyListing {
  /** Verified DID of the host. */
  host: string;
  hostPeerId: string;
  /** Local receive time, epoch ms. */
  lastSeenAt: number;
}

export type LobbyJoinResult =
  | { ok: true; roomId: string; host: string; hostPeerId: string; holdMs: number }
  | { ok: false; reason: LobbyRefusal | "timeout" | "lobby-closed" };

export interface HostRoomOptions {
  /** Seats including the host, 2 to 64. */
  capacity: number;
  mode?: string;
  title?: string;
  /** How long a seat waits for its guest to be claimed. Default 30 seconds. */
  holdMs?: number;
}

export interface HostedRoom {
  readonly id: string;
  /** The match room to join yourself. Guests learn it when they get a seat. */
  readonly roomId: string;
  /** Guests with a held or claimed seat; the host is not included. */
  seats(): LobbySeat[];
  /**
   * Confirms a guest that arrived in the match room. Pass the transport's sender ID and the DID that
   * verifyPeerProof returned for it. False: no seat, so do not let the peer play.
   */
  claim(player: LobbyPlayer): boolean;
  /** Frees the seat of a guest that left. */
  release(peerId: string): void;
  /** Takes the room off the list and stops handing out seats. Existing seats can still be claimed. */
  close(): void;
}

export interface LobbyOptions {
  /** The game, at most 64 characters. */
  app: string;
  /** Version of the game's own protocol, at most 16 characters. Players with another version are not listed. Default "1". */
  version?: string;
  signer: DidIdentity | DidSigner;
  /** The person's `profile` device grant for the signer. Without it you appear as the device. */
  grant?: GrantV1;
  /** State records to check other people's grants against. Defaults to an empty store. */
  store?: StateStore;
  /** Hides the rooms and refuses the requests of these DIDs. Called for every message. */
  isBlocked?: (person: string) => boolean;
  onChange?: () => void;
  /** Defaults to sharedLobbyTransport(). */
  transport?: LobbyTransport;
}

export interface Lobby {
  /** Rooms of other peers that are currently announced, newest first. */
  rooms(): LobbyRoom[];
  /** Announces a public room. Nothing is announced until this is called; one room at a time. */
  host(options: HostRoomOptions): HostedRoom;
  /** Asks the host of a listed room for a seat. */
  join(room: Pick<LobbyRoom, "id" | "host" | "hostPeerId">, options?: { timeoutMs?: number }): Promise<LobbyJoinResult>;
  /** Leaves the lobby and closes the hosted room. Match rooms are not affected. */
  close(): void;
}

interface Sender { windowStart: number; count: number; lastSeenAt: number; listingTs: number }
interface PendingJoin { id: string; host: string; hostPeerId: string; settle(result: LobbyJoinResult): void }
interface Hosting { listing: Omit<LobbyListing, "open">; roomId: string; seats: SeatTable; holdMs: number }

/**
 * Joins the game's public lobby. This connects to strangers, who can then learn the person's IP
 * address, so call it only after the person chose to look for public rooms.
 */
export async function openLobby(options: LobbyOptions): Promise<Lobby> {
  const { app, version = "1", signer, grant, store = new StateStore(), isBlocked, onChange } = options;
  assertAppName(app);
  if (app.length > 64) throw new RangeError("app must be at most 64 characters");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,15}$/.test(version)) throw new RangeError("version must be 1-16 letters, digits, dots, hyphens or underscores");
  const transport = options.transport ?? await sharedLobbyTransport();
  const lobbyRoom = `mistseed/lobby/v1/${app}/${version}/${transport.engine}`;
  if (new TextEncoder().encode(lobbyRoom).length > ENVELOPE_ID_MAX_BYTES) throw new RangeError("app, version and engine are too long together");
  const lobbyResource = encodeResourceSegment(lobbyRoom);
  const grants = { store, verifier: signer.did, request: () => ({ use: "profile" as const, act: "publish", res: lobbyResource }) };
  const matchPrefix = `mistseed/match/v1/${app}/`;

  const listed = new Map<string, LobbyRoom>(); // by host peer ID: one room per peer
  const senders = new Map<string, Sender>();
  const pending = new Map<string, PendingJoin>();
  const nonces = createNonceCache({ capacity: 8192 });
  let connection: LobbyConnection | undefined;
  let hosting: Hosting | undefined;
  let closed = false;
  let lastAnnounceAt = -Infinity;
  let announceTimer: ReturnType<typeof setTimeout> | undefined;
  let lastTs = 0;

  const changed = () => { if (!closed) onChange?.(); };
  const blocked = (person: string) => isBlocked?.(person) === true;

  /** Never rejects: a lost message is covered by the next announcement or the join timeout. */
  async function send(type: string, body: JsonObject, toPeerId: string | null, delivery: MistDelivery): Promise<void> {
    // Strictly increasing, so receivers can order a close against a late announcement.
    const ts = lastTs = Math.max(Date.now(), lastTs + 1);
    try {
      const envelope = await signEnvelope(signer, { kind: "peer", type, body, ts, ...(grant ? { grant } : {}), roomId: lobbyRoom, peerId: transport.selfId, toPeerId });
      connection?.send(toPeerId, new TextEncoder().encode(JSON.stringify(envelope)), delivery);
    } catch (error) { console.debug("mistseed lobby: send failed", error); }
  }

  /** Sends now, or once the minimum gap has passed. */
  function announce(): void {
    if (!hosting || closed || announceTimer !== undefined) return;
    const wait = lastAnnounceAt + ANNOUNCE_MIN_GAP_MS - Date.now();
    if (wait > 0) {
      announceTimer = setTimeout(() => { announceTimer = undefined; announce(); }, wait);
      return;
    }
    lastAnnounceAt = Date.now();
    void send(ANNOUNCE_TYPE, { ...hosting.listing, open: hosting.seats.open(Date.now()) }, null, DELIVERY_UNRELIABLE);
  }

  function pruneRooms(): boolean {
    const cutoff = Date.now() - LOBBY_ROOM_TTL_MS, before = listed.size;
    for (const [peerId, room] of listed) if (room.lastSeenAt <= cutoff) listed.delete(peerId);
    return listed.size !== before;
  }

  function admitSender(peerId: string, now: number): Sender | null {
    let sender = senders.get(peerId);
    if (!sender) {
      if (senders.size >= MAX_SENDERS) {
        for (const [id, entry] of senders) if (now - entry.lastSeenAt > SENDER_TTL_MS) senders.delete(id);
        if (senders.size >= MAX_SENDERS) return null;
      }
      sender = { windowStart: now, count: 0, lastSeenAt: now, listingTs: 0 };
      senders.set(peerId, sender);
    }
    sender.lastSeenAt = now;
    if (now - sender.windowStart >= RATE_WINDOW_MS) { sender.windowStart = now; sender.count = 0; }
    return ++sender.count <= RATE_MAX ? sender : null;
  }

  function answer(player: LobbyPlayer, { id, req }: { id: string; req: string }): void {
    const now = Date.now();
    let reply: LobbyReply;
    if (blocked(player.person)) reply = { id, req, ok: false, reason: "refused" };
    else if (hosting?.listing.id !== id) reply = { id, req, ok: false, reason: "closed" };
    else if (!hosting.seats.hold(player, now)) reply = { id, req, ok: false, reason: "full" };
    else reply = { id, req, ok: true, roomId: hosting.roomId, holdMs: hosting.holdMs };
    void send(REPLY_TYPE, reply, player.peerId, DELIVERY_RELIABLE);
    if (reply.ok) { announce(); changed(); }
  }

  async function receive(fromId: string, bytes: Uint8Array): Promise<void> {
    if (bytes.length > PEER_ENVELOPE_MAX_BYTES) return;
    const sender = admitSender(fromId, Date.now());
    if (!sender) return;
    const result = await verifyEnvelope(bytes, { channel: "peer", roomId: lobbyRoom, senderPeerId: fromId, selfPeerId: transport.selfId, nonces, grants });
    if (!result.ok || closed) return;
    const { envelope, person } = result;
    const { type, body, ts } = envelope;
    const direct = envelope.toPeerId === transport.selfId;
    // Registers the nonce only for messages that will be applied.
    const accept = () => nonces.admit(envelope) === "admitted";

    if (type === ANNOUNCE_TYPE || type === CLOSE_TYPE) {
      if (direct || ts <= sender.listingTs) return;
      const existing = listed.get(fromId);
      if (type === CLOSE_TYPE) {
        const close = parseClose(body);
        if (!close || !accept()) return;
        sender.listingTs = ts;
        if (existing?.id === close.id && existing.host === person) { listed.delete(fromId); changed(); }
        return;
      }
      const listing = parseListing(body);
      if (!listing || blocked(person)) return;
      pruneRooms();
      // A flood of new rooms must not push out the ones already listed.
      if (!listed.has(fromId) && listed.size >= LOBBY_MAX_ROOMS) return;
      if (!accept()) return;
      sender.listingTs = ts;
      listed.set(fromId, { ...listing, host: person, hostPeerId: fromId, lastSeenAt: Date.now() });
      changed();
    } else if (type === REQUEST_TYPE && direct) {
      const request = parseRequest(body);
      if (request && accept()) answer({ peerId: fromId, person }, request);
    } else if (type === REPLY_TYPE && direct) {
      const reply = parseReply(body, matchPrefix);
      const waiting = reply && pending.get(reply.req);
      if (!waiting || waiting.id !== reply.id || waiting.hostPeerId !== fromId || waiting.host !== person || !accept()) return;
      waiting.settle(reply.ok
        ? { ok: true, roomId: reply.roomId, host: person, hostPeerId: fromId, holdMs: reply.holdMs }
        : { ok: false, reason: reply.reason });
    }
  }

  function onEvent(eventType: number, fromId: string, payload: unknown): void {
    if (closed) return;
    if (eventType === EVENT_PEER_CONNECTED || eventType === EVENT_NEIGHBORS) announce();
    if (eventType !== EVENT_RAW || !fromId || fromId === transport.selfId) return;
    const bytes = toBytes(payload);
    if (bytes) receive(fromId, bytes).catch(error => console.debug("mistseed lobby: message dropped", error));
  }

  function closeRoom(target: Hosting): void {
    if (hosting !== target) return;
    hosting = undefined;
    clearTimeout(announceTimer);
    announceTimer = undefined;
    void send(CLOSE_TYPE, { id: target.listing.id }, null, DELIVERY_RELIABLE);
    changed();
  }

  let timer: ReturnType<typeof setInterval> | undefined;
  function close(): void {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    clearTimeout(announceTimer);
    for (const { settle } of [...pending.values()]) settle({ ok: false, reason: "lobby-closed" });
    listed.clear();
    const leaving = connection;
    const target = hosting;
    hosting = undefined;
    // The close notice is signed asynchronously, so leave after it.
    if (target) void send(CLOSE_TYPE, { id: target.listing.id }, null, DELIVERY_RELIABLE).finally(() => leaving?.leave());
    else leaving?.leave();
  }
  function onDisabled(): void {
    const leaving = connection;
    connection = undefined; // the node is going away; nothing can be sent
    close();
    leaving?.leave();
  }

  connection = await transport.join(lobbyRoom, onEvent, onDisabled);
  if (closed) { connection.leave(); throw new Error("Networking was disabled while joining the lobby"); }
  timer = setInterval(() => {
    const roomsChanged = pruneRooms(), seatsChanged = hosting?.seats.prune(Date.now());
    announce();
    if (roomsChanged || seatsChanged) changed();
  }, LOBBY_ANNOUNCE_MS);

  return {
    rooms() {
      pruneRooms();
      return [...listed.values()].filter(room => !blocked(room.host)).sort((a, b) => b.lastSeenAt - a.lastSeenAt).map(room => ({ ...room }));
    },
    host({ capacity, mode = "default", title = "", holdMs = DEFAULT_HOLD_MS }) {
      if (closed) throw new Error("The lobby is closed");
      if (hosting) throw new Error("Already hosting a room; close it first");
      if (!isLobbyCapacity(capacity)) throw new RangeError(`capacity must be an integer from 2 to ${LOBBY_CAPACITY_MAX}`);
      if (!isLobbyMode(mode)) throw new TypeError("Invalid mode");
      if (!isLobbyTitle(title)) throw new TypeError("Invalid title");
      if (!isLobbyHold(holdMs)) throw new RangeError(`holdMs must be an integer from 1 to ${LOBBY_HOLD_MAX_MS}`);
      const seats = new SeatTable(capacity - 1, holdMs);
      const room: Hosting = { listing: { id: createEnvelopeNonce(), mode, title, capacity }, roomId: matchPrefix + createEnvelopeNonce(), seats, holdMs };
      hosting = room;
      announce();
      return {
        id: room.listing.id,
        roomId: room.roomId,
        seats: () => seats.list(Date.now()),
        claim: player => seats.claim(player, Date.now()),
        release: peerId => { if (seats.release(peerId) && hosting === room) { announce(); changed(); } },
        close: () => closeRoom(room),
      };
    },
    join({ id, host, hostPeerId }, { timeoutMs = DEFAULT_JOIN_TIMEOUT_MS } = {}) {
      if (closed) return Promise.resolve({ ok: false, reason: "lobby-closed" });
      const req = createEnvelopeNonce();
      return new Promise(resolve => {
        const settle = (result: LobbyJoinResult) => { clearTimeout(deadline); pending.delete(req); resolve(result); };
        const deadline = setTimeout(() => settle({ ok: false, reason: "timeout" }), timeoutMs);
        pending.set(req, { id, host, hostPeerId, settle });
        void send(REQUEST_TYPE, { id, req }, hostPeerId, DELIVERY_RELIABLE);
      });
    },
    close,
  };
}
