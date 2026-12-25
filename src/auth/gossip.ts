// Exchange of grants and state records inside `capability` sessions.
import { canonicalJson, parseStrictJson, type JsonObject } from "../envelope/json.js";
import type { DidIdentity, DidSigner } from "../identity/didKey.js";
import { AuthError, check, isDid } from "./common.js";
import type { GrantV1 } from "./grant.js";
import { AUTH_MESSAGE_TAG, MAX_ENTRIES, MAX_ITEMS, parseAuthMessage, type AuthMessage, type HaveEntry } from "./message.js";
import { issueState, type StateChanges } from "./state-issue.js";
import type { CheckedState, StateOutcome, StateStore, StateV1 } from "./state.js";

const MINUTE = 60_000;
/** mistl drops a grant message that comes within a second of the last one from the same DID, without telling. */
const GRANT_GAP_MS = 1_100;

/** `burst` at once, then one per `intervalMs`. */
class Bucket {
  #tokens: number;
  #at: number;
  readonly #burst: number;
  readonly #intervalMs: number;
  constructor(burst: number, intervalMs: number, now: number) { this.#tokens = this.#burst = burst; this.#intervalMs = intervalMs; this.#at = now; }
  #refill(now: number): number {
    this.#tokens = Math.min(this.#burst, this.#tokens + Math.max(0, now - this.#at) / this.#intervalMs);
    this.#at = now;
    return this.#tokens;
  }
  take(now: number): boolean { if (this.#refill(now) < 1) return false; this.#tokens -= 1; return true; }
  full(now: number): boolean { return this.#refill(now) >= this.#burst; }
}

export interface AuthGossipOptions {
  store: StateStore;
  /**
   * Roots to discuss with this peer: your own, the peer's, and those either side needs to judge the other.
   * Every root named here becomes visible to the peer, so do not return your whole contact list.
   */
  relevantRoots(peerDid: string): Iterable<string>;
  /** Saves the store. Called after it changed and before anyone is told. */
  save(store: StateStore): Promise<void> | void;
  /** A grant from this peer, usually passed to `peer.present`. */
  onGrant?(peerDid: string, grant: string): Promise<void> | void;
  /** A root signed two contradicting records. Tell the person; never choose one for them. */
  onConflict?(root: string): void;
  now?(): number;
}

export interface AuthLink {
  /** A decrypted message of this session. Never rejects because of what the peer sent. */
  receive(bytes: string | Uint8Array): Promise<void>;
  /** Sends all of `grants` at once, and again a second later what the peer may have dropped for coming too fast. */
  presentGrants(grants: readonly GrantV1[]): void;
  /** Says again what we have and lack. Call when `relevantRoots` of this peer grew. */
  refresh(): void;
  close(): void;
}
export interface AuthGossip {
  /** Call for each established `capability` session, with the DID it proved. */
  connect(session: { did: string; send(bytes: Uint8Array): void }): AuthLink;
  /** Adds an own record and sends it on. True when at least one peer was sent it. */
  publish(record: StateV1): Promise<boolean>;
  /** Asks again for records that arrived too fast. Call about once a minute. */
  tick(): void;
}

export function createAuthGossip(options: AuthGossipOptions): AuthGossip {
  const { store } = options;
  const now = () => options.now?.() ?? Date.now();
  type Link = { did: string; send(message: AuthMessage): boolean; retry: Set<string> };
  const links = new Set<Link>();
  // Kept across reconnects, so that reconnecting does not reset a limit.
  const peerBuckets = new Map<string, Bucket>(), rootBuckets = new Map<string, Bucket>();
  function bucket(map: Map<string, Bucket>, key: string, burst: number, intervalMs: number): Bucket {
    let found = map.get(key);
    if (!found) {
      if (map.size >= 1_024) for (const [k, b] of map) if (b.full(now())) map.delete(k);
      map.set(key, found = new Bucket(burst, intervalMs, now()));
    }
    return found;
  }
  /** Grant messages to repeat per DID, while its last second lasts. Kept across reconnects, as the peer's limit is. */
  const repeats = new Map<string, (() => boolean)[]>();
  function pace(did: string): void {
    setTimeout(() => {
      const waiting = repeats.get(did)!;
      let run = waiting.shift();
      while (run && !run()) run = waiting.shift();
      if (run) pace(did); else repeats.delete(did);
    }, GRANT_GAP_MS);
  }
  // A successor may not have the records of the root it took over from. Only the session's DID counts, since anyone can relay its record.
  const relevant = (did: string) => new Set([...options.relevantRoots(did), ...store.predecessors(did)]);

  function sendState(link: Link, root: string): boolean {
    let sent = false;
    // One record per message keeps a large one from holding back the others.
    for (const record of store.recordsToShare(root)) sent = link.send({ type: "state", records: [canonicalJson(record)] }) || sent;
    return sent;
  }
  function spread(root: string, except?: Link): boolean {
    let sent = false;
    for (const link of links) if (link !== except && relevant(link.did).has(root)) sent = sendState(link, root) || sent;
    return sent;
  }
  function sendHave(link: Link): void {
    const states: HaveEntry[] = [];
    for (const root of relevant(link.did)) {
      const state = store.get(root);
      if (state && states.length < MAX_ENTRIES) {
        states.push({ root, seq: state.latest.record.seq, digest: state.latest.digest, conflict: state.evidence?.map(e => e.digest) ?? [] });
      }
    }
    link.send({ type: "have", states });
    // Also what we know nothing about yet: the peer may be the only one who has it.
    const roots = [...relevant(link.did)].filter(root => !store.get(root)).slice(0, MAX_ENTRIES);
    if (roots.length) link.send({ type: "want", roots });
  }

  async function merge(checked: CheckedState): Promise<StateOutcome> {
    const { root } = checked.record, before = store.get(root)?.evidence, outcome = store.merge(checked);
    await options.save(store);
    if (!before && store.get(root)?.evidence) options.onConflict?.(root);
    return outcome;
  }
  async function takeRecord(link: Link, raw: string): Promise<void> {
    if (!bucket(peerBuckets, link.did, 10, MINUTE / 10).take(now())) { dropped(link, raw); return; }
    const checked = await store.check(raw, now());
    const { root } = checked.record;
    if (store.has(root, checked.digest)) return;
    // Counted after the signature, so that others cannot use up a root's allowance.
    if (!bucket(rootBuckets, root, 5, MINUTE).take(now())) { link.retry.add(root); return; }
    const before = new Set(store.predecessors(root));
    if ((await merge(checked)).news) spread(root, link);
    const taken = store.predecessors(root).filter(old => !before.has(old));
    for (const other of links) if (other.did === root) for (const old of taken) sendState(other, old);
  }
  /** Remembers whose record was dropped, since it may have held a revocation. */
  function dropped(link: Link, raw: string): void {
    try {
      const root = (parseStrictJson(raw) as JsonObject | null)?.root;
      if (typeof root === "string" && link.retry.size < MAX_ENTRIES) link.retry.add(root);
    } catch { /* not a record */ }
  }

  async function handle(link: Link, message: AuthMessage): Promise<void> {
    if (message.type === "grant") {
      for (const grant of message.grants) {
        try { await options.onGrant?.(link.did, grant); } catch (error) { if (!(error instanceof AuthError)) throw error; }
      }
    } else if (message.type === "state") {
      for (const raw of message.records) {
        try { await takeRecord(link, raw); } catch (error) { if (!(error instanceof AuthError)) throw error; }
      }
    } else {
      const shared = relevant(link.did);
      if (message.type === "want") {
        for (const root of new Set(message.roots)) if (shared.has(root)) sendState(link, root);
        return;
      }
      const roots: string[] = [];
      for (const { root, seq, digest, conflict } of message.states) {
        if (!shared.has(root)) continue; // asking for it would tell the peer that we know this root
        const mine = store.get(root);
        const behind = !mine || (seq >= mine.latest.record.seq && !store.has(root, digest)) ||
          (!mine.evidence && conflict.some(d => !store.has(root, d)));
        if (behind) roots.push(root);
        if (mine && (mine.latest.record.seq > seq || (mine.evidence && conflict.length === 0) ||
          (mine.latest.record.seq === seq && mine.latest.digest !== digest && !conflict.includes(mine.latest.digest)))) sendState(link, root);
      }
      if (roots.length) link.send({ type: "want", roots });
    }
  }

  return {
    connect({ did, send }) {
      check(isDid(did), "schema");
      const link: Link = {
        did, retry: new Set(),
        send(message) {
          try { send(new TextEncoder().encode(JSON.stringify({ t: AUTH_MESSAGE_TAG, v: 1, ...message }))); return true; } catch { return false; }
        },
      };
      links.add(link);
      for (const old of store.predecessors(did)) sendState(link, old); // before `have`, so that it is not asked for again
      sendHave(link);
      let queue = Promise.resolve();
      return {
        receive(bytes) {
          if (!links.has(link)) return Promise.resolve();
          let message: AuthMessage;
          try { message = parseAuthMessage(bytes); } catch (error) {
            if (error instanceof AuthError) return Promise.resolve();
            throw error;
          }
          const done = queue.then(() => links.has(link) ? handle(link, message) : undefined);
          queue = done.catch(() => undefined);
          return done;
        },
        presentGrants(grants) {
          const runs: (() => boolean)[] = [];
          for (let i = 0; i < grants.length; i += MAX_ITEMS) {
            const batch = grants.slice(i, i + MAX_ITEMS).map(g => canonicalJson(g));
            runs.push(() => links.has(link) && link.send({ type: "grant", grants: batch }));
          }
          for (const run of runs) run();
          if (repeats.has(did)) repeats.set(did, runs);
          else if (runs.length) { repeats.set(did, runs.slice(1)); pace(did); }
        },
        refresh() { if (links.has(link)) sendHave(link); },
        close: () => { links.delete(link); },
      };
    },
    async publish(record) {
      store.addKnownRoot(record.root);
      await merge(await store.check(record, now()));
      return spread(record.root);
    },
    tick() {
      for (const link of links) {
        const shared = relevant(link.did), roots = [...link.retry].filter(root => shared.has(root));
        if (!roots.length || link.send({ type: "want", roots })) link.retry.clear();
      }
    },
  };
}

export const STATE_RENEW_MS = 6 * 60 * MINUTE;
export const STATE_RETRY_MS = 15 * MINUTE;
export const STATE_MIN_GAP_MS = MINUTE;

export interface StatePublisherOptions {
  signer: DidIdentity | DidSigner;
  gossip: AuthGossip;
  /**
   * The person was told that everyone who receives the record sees the list of their devices, and that a
   * published record cannot be taken back.
   */
  deviceListDisclosed: true;
  /** The last own record. Must not swallow a read error: an empty answer starts again at number 1, which looks like a stolen key. */
  load(): Promise<StateV1 | undefined>;
  /** Must have finished saving when it resolves. */
  save(record: StateV1): Promise<void>;
  /** Runs one issuer at a time across tabs. Defaults to the Web Locks API, and is required where that is missing. */
  lock?<T>(run: () => Promise<T>): Promise<T>;
  now?(): number;
}

export interface StatePublisher {
  /** Signs, saves and sends the next record. Throws AuthError("too-soon") within a minute of the last one. */
  update(changes?: StateChanges): Promise<StateV1>;
  /** Signs again every 6 hours and resends undelivered records every 15 minutes. Call about once a minute. */
  tick(): Promise<void>;
  /** No next root key is prepared, so a lost or stolen key could not be replaced. Warn the person. */
  needsNextRoot(): Promise<boolean>;
}

export function createStatePublisher(options: StatePublisherOptions): StatePublisher {
  const { signer, gossip, load, save } = options;
  if (options.deviceListDisclosed !== true) throw new TypeError("Tell the person that the device list becomes visible first");
  const now = () => options.now?.() ?? Date.now();
  const locks = globalThis.navigator?.locks;
  const lock = options.lock ?? (locks && (<T>(run: () => Promise<T>) => locks.request(`mistseed-auth-state:${signer.did}`, run) as Promise<T>));
  if (!lock) throw new TypeError("lock is required where the Web Locks API is missing");
  let undelivered = true, sentAt = -Infinity;

  async function send(record: StateV1): Promise<void> {
    sentAt = now();
    undelivered = !await gossip.publish(record);
  }
  const issue = (changes: StateChanges, due: (last: StateV1 | undefined) => boolean) => lock(async () => {
    const last = await load();
    if (!due(last)) return undefined;
    if (last && now() - last.ts < STATE_MIN_GAP_MS) throw new AuthError("too-soon");
    const record = await issueState(signer, last, changes, now());
    await save(record);
    return record;
  });
  return {
    async update(changes = {}) {
      const record = await issue(changes, () => true);
      await send(record!);
      return record!;
    },
    async tick() {
      const renewed = await issue({}, last => last !== undefined && now() - last.ts >= STATE_RENEW_MS);
      if (renewed) return send(renewed);
      if (!undelivered || now() - sentAt < STATE_RETRY_MS) return;
      const last = await load();
      if (last) await send(last);
    },
    needsNextRoot: async () => ((await load())?.next ?? null) === null,
  };
}
