// One room wired up: sessions, grants, state records and the state of this device. Apps only ask peer.person and peer.can.
import { AuthError, check, isDid } from "./common.js";
import { deviceStatus, rootOfDevice, type DeviceStatus } from "./device.js";
import { createAuthGossip, type AuthLink } from "./gossip.js";
import { readSavedGrants, saveGrants, subscribeGrants } from "./grant-store.js";
import { checkGrant, type GrantPurpose, type GrantV1 } from "./grant.js";
import {
  createPeer, createPersonMemory, createSessionMemory, nodeIdsForDid,
  type Peer, type PeerPolicy, type PersonMemory, type SessionMemory, type SessionPurpose,
} from "./peer.js";
import type { AuthState } from "./state-db.js";

/** One message or event of an authenticated session. `did` is what the peer proved in it. */
export interface RoomSession { readonly node: string; readonly purpose: SessionPurpose; readonly did: string }

export interface RoomSessionListener {
  /** A peer that can open sessions is in the room. */
  joined?(node: string): void;
  left?(node: string): void;
  /** A session was set up, by either side. Again after a renewal. */
  established?(session: RoomSession): void;
  /** Decrypted data, in the order the peer sent it. */
  message?(session: RoomSession, data: Uint8Array): void;
}

/**
 * The authenticated sessions of one room, as mistseed needs them. The session library supplies this.
 * Everything it reports must come from inside an established session, never from a hello or a `from`.
 */
export interface RoomSessions {
  subscribe(listener: RoomSessionListener): () => void;
  /** The DID proved in the current session with `node` for exactly this purpose. */
  did(node: string, purpose: SessionPurpose): string | undefined;
  /** Sets a session up unless there is one. Rejects when the peer does not answer. */
  open(node: string, purpose: SessionPurpose): Promise<unknown>;
  /** Sends inside the session for `purpose`, never in plain text. */
  send(node: string, purpose: SessionPurpose, data: Uint8Array): void;
}

export interface AuthRoomOptions extends Pick<PeerPolicy, "allow" | "deny" | "trustedRoots" | "withinLimits" | "now"> {
  room: string;
  /** This device's own DID. */
  self: string;
  sessions: RoomSessions;
  /** From `openAuthState()`. */
  state: AuthState;
  /** Persons whose revocations matter although they are not here: contacts and everyone in your allow rules. */
  contacts?: Iterable<string>;
  /** Purposes the app needs from this device's root, for `status`. Defaults to `chat` and `profile`. */
  uses?: readonly GrantPurpose[];
  /** A message of the app. Ask `peer.can(purpose)` before acting on it. */
  onMessage?(peer: Peer, node: string, purpose: Exclude<SessionPurpose, "capability">, data: Uint8Array): void;
  /** Permission that somebody in the room gave to this device (`guest`). Not saved; its signature is checked. */
  onGuestGrant?(grant: GrantV1): void;
  /** A root signed two contradicting records. Tell the person; never choose one for them. */
  onConflict?(root: string): void;
  onError?(error: unknown): void;
  persons?: PersonMemory;
  memory?: SessionMemory;
}

export interface AuthRoom {
  /** Who is at a transport ID and what they may do. Look it up again after the peer left and came back. */
  peer(node: string): Peer;
  /**
   * Sends in a session for `purpose`. The first messages to a peer wait until this device's grants were presented to it,
   * at most 5 seconds; otherwise the peer would take them for a stranger's.
   */
  send(node: string, purpose: Exclude<SessionPurpose, "capability">, data: Uint8Array): void;
  /** True when unauthenticated messages in the name of `node` must be dropped. */
  requiresSession(node: string, purpose: SessionPurpose): boolean;
  /** Whether this device still counts as its person's. */
  status(): DeviceStatus;
  /** Calls back when a person, a permission or the status may have changed. */
  subscribe(cb: () => void): () => void;
  /**
   * Looks for the root in this room and waits for it to renew the grants. False when it is not here or did not renew them
   * in time: then offer pairing. A renewal that comes later still counts.
   */
  reconnect(options?: { timeoutMs?: number }): Promise<boolean>;
  close(): void;
}

const TICK_MS = 60_000;
const RECONNECT_MS = 15_000;
/** Messages waiting for the checks of earlier ones, per peer. */
const MAX_WAITING = 1_024;
/** Grants kept until the record of their issuer arrives, per peer. */
const MAX_EARLY = 16;
/** For a peer that sets up no `capability` session. */
const PRESENT_WAIT_MS = 5_000;

export function createAuthRoom(options: AuthRoomOptions): AuthRoom {
  const { room, self, sessions, state, uses } = options;
  check(isDid(self), "schema");
  const { store } = state;
  const now = () => options.now?.() ?? Date.now();
  const persons = options.persons ?? createPersonMemory(), memory = options.memory ?? createSessionMemory();
  const policy: PeerPolicy = {
    self, store, persons, now, allow: options.allow, deny: options.deny, trustedRoots: options.trustedRoots, withinLimits: options.withinLimits,
  };
  const contacts = [...options.contacts ?? []];
  /** `roots` are the issuers this peer presented, whose records both sides need. */
  type Node = {
    peer: Peer; roots: Set<string>; link?: AuthLink; linked?: string; queue: Promise<void>; waiting: number;
    /** Messages held back until the own grants were presented. Undefined before the first one and once `ready`. */
    held?: (() => void)[]; ready: boolean;
    /** Checked grants for this device from a DID whose state record is not here yet. It may be the successor of the own root. */
    early: GrantV1[];
  };
  /** Checked grants for this device from the message at hand, saved together so that peers are told once. */
  const granted: GrantV1[] = [];
  const nodes = new Map<string, Node>(), listeners = new Set<() => void>();
  let closed = false;

  const failed = (error: unknown) => { if (options.onError) options.onError(error); else console.warn("mistseed: auth room", error); };
  function emit(): void { for (const cb of [...listeners]) try { cb(); } catch (error) { failed(error); } }
  const newPeer = (node: string): Peer => createPeer(room, { did: use => closed ? undefined : sessions.did(node, use) }, policy);
  function nodeOf(id: string): Node {
    let node = nodes.get(id);
    if (!node) nodes.set(id, node = { peer: newPeer(id), roots: new Set(), queue: Promise.resolve(), waiting: 0, ready: false, early: [] });
    return node;
  }

  /** The own device grants that peers can use. Signatures and agreements do not travel in sessions. */
  const ownGrants = () => readSavedGrants().filter(g => g.aud === self && g.rel === "device" && g.exp > now() && g.use !== "file-sign" && g.use !== "agreement");
  const ownRoots = () => new Set(readSavedGrants().filter(g => g.aud === self && g.rel === "device").map(g => g.iss));
  function trackRoots(): void { for (const did of [self, ...ownRoots(), ...contacts]) store.addKnownRoot(did); }

  const gossip = createAuthGossip({
    store, now,
    relevantRoots: did => new Set([self, did, ...ownRoots(), ...[...nodes.values()].filter(n => n.linked === did).flatMap(n => [...n.roots])]),
    async save() {
      persons.forgetRevoked(store);
      try { await state.save(); } finally { takeEarly(); emit(); }
    },
    onConflict: root => options.onConflict?.(root),
    onGrant: takeGrant,
  });

  /** Whether `did` may name this device as its own: a root it was paired with, or the proven successor of one. */
  function isRoot(did: string): boolean {
    const removed = (root: string) => !!store.get(root)?.revokedDevices.has(self), roots = [...ownRoots()];
    return !removed(did) && store.succession(did).retiredAt === null &&
      (roots.includes(did) || roots.some(old => !removed(old) && store.isSoleSuccessor(did, old)));
  }
  /** The record that proves a succession can arrive after the grant, which the root sends only once. */
  function takeEarly(): void {
    for (const node of nodes.values()) {
      if (!node.early.length || !node.linked || !store.get(node.linked)) continue;
      const early = node.early.splice(0);
      if (isRoot(node.linked)) granted.push(...early.filter(g => g.exp > now()));
    }
    saveGranted();
  }

  async function takeGrant(did: string, raw: string): Promise<void> {
    const { chain, signed } = await checkGrant(raw), first = chain[0]!;
    if (first.aud === did) {
      const roots = chain.map(link => link.iss);
      for (const node of nodes.values()) {
        if (node.linked !== did) continue;
        await node.peer.present(raw);
        const added = roots.filter(root => !node.roots.has(root));
        for (const root of added) node.roots.add(root);
        if (added.length) node.link?.refresh(); // their revocations matter from now on
      }
      emit();
      return;
    }
    check(first.iss === did && first.aud === self, "audience");
    check(signed.every(Boolean), "signature");
    check(first.exp > now(), "time");
    if (first.rel === "guest") { options.onGuestGrant?.(first); return; }
    // Anyone can name this device as theirs. Only a pairing, or the spare key of that root, decides whose it is.
    check(chain.length === 1, "untrusted-root");
    if (isRoot(did)) { granted.push(first); return; }
    if (!store.get(did)) for (const node of nodes.values()) if (node.linked === did) node.early = [...node.early, first].slice(-MAX_EARLY);
    throw new AuthError("untrusted-root");
  }
  function saveGranted(): void {
    if (granted.length) saveGrants(granted.splice(0), now()); // tells grantsChanged
  }

  function release(node: Node): void {
    if (node.ready) return;
    node.ready = true;
    for (const run of node.held?.splice(0) ?? []) try { run(); } catch (error) { failed(error); }
    node.held = undefined;
  }
  function send(id: string, purpose: Exclude<SessionPurpose, "capability">, data: Uint8Array): void {
    if (closed) return;
    const node = nodeOf(id), run = () => sessions.send(id, purpose, data);
    if (node.ready || (!node.held && !ownGrants().length)) { run(); return; }
    if (node.held) { if (node.held.length < MAX_WAITING) node.held.push(run); else failed(new Error("too many messages are waiting")); return; }
    node.held = [run];
    const timer = setTimeout(() => release(node), PRESENT_WAIT_MS);
    // Usually `connect` releases them. This is for a peer that has no such sessions.
    void sessions.open(id, "capability").catch(() => undefined).then(() => { clearTimeout(timer); release(node); });
  }

  function connect(id: string, did: string): void {
    const node = nodeOf(id);
    node.link?.close();
    if (node.linked !== did) { node.roots.clear(); node.early = []; }
    node.linked = did;
    node.link = gossip.connect({ did, send: data => sessions.send(id, "capability", data) });
    node.link.presentGrants(ownGrants());
    release(node);
  }
  function grantsChanged(): void {
    if (closed) return;
    trackRoots();
    for (const node of nodes.values()) { node.link?.refresh(); node.link?.presentGrants(ownGrants()); }
    emit();
  }

  function receive({ node: id, purpose, did }: RoomSession, data: Uint8Array): void {
    if (purpose === "capability" && nodeOf(id).linked !== did) connect(id, did);
    const node = nodeOf(id);
    if (node.waiting >= MAX_WAITING) return;
    node.waiting++;
    // In order, because a message may rely on the grant sent right before it.
    node.queue = node.queue.then(async () => {
      if (closed || nodes.get(id) !== node || sessions.did(id, purpose) !== did) return;
      if (purpose === "capability") try { await node.link?.receive(data); } finally { saveGranted(); }
      else options.onMessage?.(node.peer, id, purpose, data);
    }).catch(failed).finally(() => { node.waiting--; });
  }

  trackRoots();
  const stops = [
    subscribeGrants(grantsChanged),
    sessions.subscribe({
      joined(id) { void sessions.open(id, "capability").catch(() => undefined); }, // a peer without it is judged by its own DID
      left(id) { nodes.get(id)?.link?.close(); nodes.delete(id); emit(); },
      established({ node, purpose, did }) {
        if (purpose === "capability") connect(node, did);
        void memory.remember(did, purpose).catch(failed);
        emit();
      },
      message: receive,
    }),
  ];
  const timer = setInterval(() => {
    gossip.tick();
    void state.save().catch(failed); // also brings in what other tabs learned
    emit(); // expiry needs no message
  }, TICK_MS);

  const rootReachable = () => {
    const root = rootOfDevice(self);
    return root !== undefined && [...nodes].some(([id, node]) => node.linked === root && sessions.did(id, "capability") === root);
  };
  const status = () => deviceStatus(self, { uses, store, rootReachable: rootReachable(), now: now() });
  function subscribe(cb: () => void): () => void { listeners.add(cb); return () => { listeners.delete(cb); }; }

  return {
    peer: id => nodeOf(id).peer,
    send,
    requiresSession: (id, purpose) => memory.requires(id, purpose),
    status, subscribe,
    async reconnect({ timeoutMs = RECONNECT_MS } = {}) {
      const { root, state: before } = status();
      if (!root || closed || before === "revoked" || before === "replaced") return false;
      if (before === "active") return true;
      const usable = () => { const { state } = status(); return state === "active" || state === "expiring"; };
      let stop = () => {}, timer: ReturnType<typeof setTimeout> | undefined;
      const renewed = new Promise<boolean>(resolve => {
        stop = subscribe(() => { if (usable()) resolve(true); });
        timer = setTimeout(() => resolve(false), timeoutMs);
      });
      try {
        const { legacy, k1 } = await nodeIdsForDid(root);
        const opened = Promise.allSettled([legacy, k1].map(id => sessions.open(id, "capability")));
        const absent = opened.then(async results => results.some(r => r.status === "fulfilled") || rootReachable() ? await renewed : usable());
        return await Promise.race([renewed, absent]);
      } finally { stop(); clearTimeout(timer); }
    },
    close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      for (const stop of stops) stop();
      for (const node of nodes.values()) { node.link?.close(); node.held = undefined; }
      nodes.clear();
      listeners.clear();
    },
  };
}
