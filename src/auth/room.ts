// One room wired up: sessions, grants, state records and the state of this device. Apps only ask peer.person and peer.can.
import { AuthError, check, isDid } from "./common.js";
import { deviceStatus, rootOfDevice, type DeviceStatus } from "./device.js";
import { createAuthGossip, type AuthLink } from "./gossip.js";
import { readSavedGrants, saveGrants, subscribeGrants } from "./grant-store.js";
import { parseReopenMessage, REOPEN_REQUEST, type ReopenState } from "./message.js";
import { checkGrant, grantScopeContains, GRANT_RESTORE_MS, GRANT_START_SKEW_MS, type GrantPurpose, type GrantV1 } from "./grant.js";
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
   * Looks for the root and waits for new grants. For an expired tunnel with restore "confirm", requests
   * approval once. See status().reopen for the reply. timeoutMs overrides both default waiting periods.
   */
  reconnect(options?: { timeoutMs?: number }): Promise<boolean>;
  close(): void;
}

const TICK_MS = 60_000;
const RECONNECT_MS = 15_000;
const APPROVAL_MS = 120_000;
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
  type Reopen = {
    root: string; node?: string; done: Promise<boolean>;
    reply(state: ReopenState): void;
    finish(ok: boolean): void;
  };
  let reopen: Reopen | undefined;
  let lastReply: { root: string; exp?: number; state: ReopenState } | undefined;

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

  // A capability session can renew an existing tunnel. Pairing establishes its initial scope.
  async function acceptsTunnel(next: GrantV1): Promise<boolean> {
    for (const old of readSavedGrants()) {
      if (old.iss !== next.iss || old.aud !== self || old.rel !== "device" || old.par || !grantScopeContains(old, next)) continue;
      if (!(await checkGrant(old)).signed[0]) continue;
      const at = now(), record = store.get(next.iss);
      if (closed || next.nbf > at + GRANT_START_SKEW_MS || next.exp <= at || record?.overflow || record?.evidence || record?.revokedGrants.has(next.id)) return false;
      if (record?.revokedGrants.has(old.id) || at - old.exp > GRANT_RESTORE_MS) continue;
      if (old.exp > at || (reopen?.root === next.iss && reopen.node && status().restore === "confirm")) return true;
    }
    return false;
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
    if (first.use === "tunnel") {
      check(await acceptsTunnel(first) && isRoot(did), "untrusted-root");
      granted.push(first);
      return;
    }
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
      if (purpose === "capability" && reopen?.root === did && reopen.node === id && data.length <= 1024) {
        let reply;
        try { reply = parseReopenMessage(data); } catch (error) { if (!(error instanceof AuthError)) throw error; }
        if (reply?.type === "result") {
          reopen.reply(reply.state);
          return;
        }
      }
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

  const rootNode = (root: string) => [...nodes].find(([id, node]) => node.linked === root && sessions.did(id, "capability") === root)?.[0];
  function status(): DeviceStatus {
    const root = rootOfDevice(self);
    const current = deviceStatus(self, { uses, store, rootReachable: !!root && rootNode(root) !== undefined, now: now() });
    if (lastReply && current.restore === "confirm" && lastReply.root === root &&
      (lastReply.state === "pending" || lastReply.exp === current.exp)) {
      return { ...current, reopen: lastReply.state };
    }
    return current;
  }
  function subscribe(cb: () => void): () => void { listeners.add(cb); return () => { listeners.delete(cb); }; }

  function requestTunnel(root: string, timeoutMs?: number): Promise<boolean> {
    if (reopen) return reopen.done;
    let resolve!: (ok: boolean) => void;
    const done = new Promise<boolean>(accept => { resolve = accept; });
    const attempt: Reopen = { root, done, reply, finish };
    reopen = attempt;
    lastReply = undefined;
    let timer = setTimeout(() => finish(false), timeoutMs ?? RECONNECT_MS);
    const stop = subscribe(update);
    function reply(state: ReopenState): void {
      const current = status();
      if (current.restore !== "confirm" || current.root !== root || lastReply?.state === state) return;
      lastReply = { root, exp: current.exp, state };
      if (state !== "pending") return finish(false);
      if (timeoutMs === undefined) {
        clearTimeout(timer);
        timer = setTimeout(() => finish(false), APPROVAL_MS);
      }
      emit();
    }
    function finish(ok: boolean): void {
      if (reopen !== attempt) return;
      stop();
      clearTimeout(timer);
      reopen = undefined;
      if (ok || lastReply?.state === "pending") lastReply = undefined;
      resolve(ok);
      emit();
    }
    function update(): void {
      if (reopen !== attempt) return;
      const current = status();
      if (current.root !== root || closed) return finish(false);
      if (current.state === "active" || current.state === "expiring") {
        // Saving another purpose can also prune a tunnel that just passed the 30-day cutoff.
        const tunnel = deviceStatus(self, { uses: ["tunnel"], store, rootReachable: true, now: now() });
        return finish(tunnel.state === "active");
      }
      if (current.restore === "auto") return; // tunnel arrived first, still waiting for another purpose
      if (current.restore !== "confirm") return finish(false);
      if (attempt.node !== undefined) {
        if (sessions.did(attempt.node, "capability") !== root) return finish(false);
        return;
      }
      const id = rootNode(root);
      if (id === undefined) return;
      attempt.node = id;
      try { sessions.send(id, "capability", new TextEncoder().encode(JSON.stringify(REOPEN_REQUEST))); }
      catch { finish(false); }
    }
    update();
    if (reopen === attempt && attempt.node === undefined) {
      void nodeIdsForDid(root).then(async ({ legacy, k1 }) => {
        if (reopen !== attempt) return;
        await Promise.allSettled([legacy, k1].map(id => sessions.open(id, "capability")));
        update();
        if (attempt.node === undefined) finish(false);
      }).catch(() => finish(false));
    }
    return done;
  }

  return {
    peer: id => nodeOf(id).peer,
    send,
    requiresSession: (id, purpose) => memory.requires(id, purpose),
    status, subscribe,
    async reconnect({ timeoutMs } = {}) {
      const { root, state: before, restore } = status();
      if (!root || closed || before === "revoked" || before === "replaced") return false;
      if (before === "active") return true;
      if (restore === "confirm") return requestTunnel(root, timeoutMs);
      const usable = () => { const { state } = status(); return state === "active" || state === "expiring"; };
      let stop = () => {}, timer: ReturnType<typeof setTimeout> | undefined;
      const renewed = new Promise<boolean>(resolve => {
        stop = subscribe(() => { if (usable()) resolve(true); });
        timer = setTimeout(() => resolve(false), timeoutMs ?? RECONNECT_MS);
      });
      try {
        const { legacy, k1 } = await nodeIdsForDid(root);
        const opened = Promise.allSettled([legacy, k1].map(id => sessions.open(id, "capability")));
        const absent = opened.then(async results => results.some(r => r.status === "fulfilled") || rootNode(root) !== undefined ? await renewed : usable());
        return await Promise.race([renewed, absent]);
      } finally { stop(); clearTimeout(timer); }
    },
    close() {
      if (closed) return;
      closed = true;
      reopen?.finish(false);
      clearInterval(timer);
      for (const stop of stops) stop();
      for (const node of nodes.values()) { node.link?.close(); node.held = undefined; }
      nodes.clear();
      listeners.clear();
    },
  };
}
