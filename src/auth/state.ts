// State record v1: devices, revocations and root succession (protocol docs/plans/auth/state.md). Mistlib-free.
import { canonicalJson, type JsonValue } from "../envelope/json.js";
import {
  AuthError, check, hasFields, isDid, isHex, isObject, isSignature, isSorted, isTime, parseBounded, sha256Hex, verifyRecord,
} from "./common.js";
import type { GrantV1 } from "./grant.js";

export const STATE_DOMAIN = "mist-state/v1\n";
export const STATE_MAX_BYTES = 49_152;
export const STATE_MAX_DEVICES = 64;
export const STATE_MAX_REVOKED_DEVICES = 256;
export const STATE_MAX_REVOKED_GRANTS = 128;
export const STATE_CLOCK_SKEW_MS = 300_000;
const MAX_ROOTS = 1_024;
const MAX_TEMPORARY_ROOTS = 256;
const MAX_HISTORY = 16;
const MAX_SEEN = 1_024;
const MAX_DISMISSED = 64;

export type StateDevice = { did: string; kind: "browser" | "native"; added: number };
export type StateV1 = {
  t: "mist-state";
  v: 1;
  root: string;
  seq: number;
  ts: number;
  prev: string | null;
  next: string | null;
  pred: { root: string; at: number } | null;
  devices: StateDevice[];
  revoked: { devices: { did: string; at: number }[]; grants: { id: string; at: number }[] };
  sig: string;
};

const FIELDS = ["t", "v", "root", "seq", "ts", "prev", "next", "pred", "devices", "revoked", "sig"];

function isList(value: unknown, max: number, key: string, valid: (item: Record<string, JsonValue>) => boolean): value is Record<string, JsonValue>[] {
  return Array.isArray(value) && value.length <= max && value.every(item => isObject(item) && valid(item)) && isSorted(value.map(item => item[key]));
}

/** Checks the form only, not the signature. */
export function parseState(input: string | Uint8Array | StateV1): StateV1 {
  const r = parseBounded(input, STATE_MAX_BYTES);
  check(isObject(r) && hasFields(r, FIELDS), "schema");
  const { root, seq, ts, prev, next, pred, devices, revoked } = r;
  check(r.t === "mist-state" && r.v === 1 && isDid(root) && isTime(seq) && seq >= 1 && isTime(ts) &&
    (seq === 1 ? prev === null : isHex(prev, 64)) && (next === null || isHex(next, 64)) &&
    (pred === null || (isObject(pred) && hasFields(pred, ["root", "at"]) && isDid(pred.root) && pred.root !== root && isTime(pred.at))) &&
    isSignature(r.sig), "schema");
  const other = (did: unknown) => did !== root && isDid(did);
  const time = (at: unknown) => isTime(at) && at - ts <= STATE_CLOCK_SKEW_MS;
  check(isList(devices, STATE_MAX_DEVICES, "did", d => hasFields(d, ["did", "kind", "added"]) && other(d.did) &&
    (d.kind === "browser" || d.kind === "native") && time(d.added)), "schema");
  check(isObject(revoked) && hasFields(revoked, ["devices", "grants"]) &&
    isList(revoked.devices, STATE_MAX_REVOKED_DEVICES, "did", d => hasFields(d, ["did", "at"]) && other(d.did) && time(d.at)) &&
    isList(revoked.grants, STATE_MAX_REVOKED_GRANTS, "id", g => hasFields(g, ["id", "at"]) && isHex(g.id, 32) && time(g.at)), "schema");
  const gone = new Set(revoked.devices.map(d => d.did));
  check(!devices.some(d => gone.has(d.did!)), "schema");
  return r as unknown as StateV1;
}

/** SHA-256 of the canonical JSON, signature included. */
export const stateDigest = (record: StateV1): Promise<string> => sha256Hex(canonicalJson(record));
/** The value of `next` for a prepared root key: only its hash becomes public. */
export const nextRootCommitment = (did: string): Promise<string> => sha256Hex(did);

export interface StateEntry { readonly record: StateV1; readonly digest: string }
export interface RootState {
  /** The record with the highest number. */
  readonly latest: StateEntry;
  /** Two records that contradict each other: the key leaked, or two devices sign with it. */
  readonly evidence?: readonly [StateEntry, StateEntry];
  /** More revocations than can be remembered, so every grant of this root is refused. */
  readonly overflow: boolean;
  readonly revokedDevices: ReadonlyMap<string, number>;
  readonly revokedGrants: ReadonlyMap<string, number>;
}
interface MutableRoot {
  latest: StateEntry;
  commitment: string;
  history: Map<number, StateEntry>;
  evidence?: [StateEntry, StateEntry];
  /** Digests the person ruled out when clearing a conflict. */
  dismissed: Set<string>;
  seenNext: Set<string>;
  seenPred: Map<string, number>;
  overflow: boolean;
  revokedDevices: Map<string, number>;
  revokedGrants: Map<string, number>;
}

export interface StateOutcome {
  outcome: "updated" | "stale" | "duplicate" | "conflict";
  digest: string;
  root: string;
  /** Worth passing on: a new latest record, the first conflict, or an old record with an unseen revocation. */
  news: boolean;
}
export interface CheckedState extends StateEntry { readonly commitment: string }

/** Keeps the earliest time. True when it changed something. */
function keepEarliest(map: Map<string, number>, key: string, at: number): boolean {
  const known = map.get(key);
  if (known !== undefined && known <= at) return false;
  map.set(key, at);
  return true;
}

/** Drops entries by key order, so that the arrival order does not decide what remains. */
function capped(entries: Map<string, number> | Set<string>): boolean {
  if (entries.size <= MAX_SEEN) return false;
  for (const key of [...entries.keys()].sort().slice(MAX_SEEN)) entries.delete(key);
  return true;
}

function contradicts(a: StateEntry, b: StateEntry): boolean {
  const [low, high] = a.record.seq <= b.record.seq ? [a, b] : [b, a];
  const x = low.record, y = high.record;
  return (x.seq === y.seq && low.digest !== high.digest) || (y.seq === x.seq + 1 && y.prev !== low.digest) ||
    (x.next !== null && x.next !== y.next) || x.pred?.root !== y.pred?.root || x.pred?.at !== y.pred?.at;
}

const byKey = <T>(map: ReadonlyMap<string, T>): [string, T][] => [...map].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);

/** What a StateStore saves. Opaque: restore it with StateStore.restore only. */
export type StateStoreSnapshot = {
  v: 1;
  known: string[];
  temporary: [string, number][];
  roots: {
    root: string; history: StateV1[]; evidence: [StateV1, StateV1] | null; dismissed: string[]; next: string[];
    pred: [string, number][]; overflow: boolean; devices: [string, number][]; grants: [string, number][];
  }[];
};

/**
 * The state records of the roots you care about: yourself, contacts, and DIDs in your rules.
 * Records of other roots are refused. Seen revocations are never forgotten.
 */
export class StateStore {
  #roots = new Map<string, MutableRoot>();
  #known: Set<string>;
  #temporary = new Map<string, number>();

  constructor(knownRoots: Iterable<string> = []) { this.#known = new Set(knownRoots); }

  addKnownRoot(did: string): void { check(isDid(did), "schema"); this.#known.add(did); }
  /** Also forgets its revocations. Only for a root that no rule, contact or live grant uses any more. */
  forgetRoot(did: string): void { this.#known.delete(did); this.#temporary.delete(did); this.#roots.delete(did); }

  isKnown(did: string): boolean { return this.#known.has(did) || this.#temporary.has(did) || this.#roots.has(did); }
  roots(): string[] { return [...this.#roots.keys()]; }
  get(root: string): RootState | undefined { return this.#roots.get(root); }

  /**
   * Accepts state records of a presented grant's issuers until the grant expires. False when there is no
   * room; then refuse the grant, since its revocations could not be remembered. Pass checked signatures only.
   */
  trackGrant(chain: readonly GrantV1[], now = Date.now()): boolean {
    this.prune(now);
    const until = Math.max(...chain.map(link => link.exp));
    const issuers = [...new Set(chain.map(link => link.iss))].filter(did => !this.#known.has(did));
    const added = issuers.filter(did => !this.#temporary.has(did)).length;
    if (this.#temporary.size + added > MAX_TEMPORARY_ROOTS) return false;
    for (const did of issuers) this.#temporary.set(did, Math.max(until, this.#temporary.get(did) ?? 0));
    return true;
  }

  /** Forgets temporary roots whose grants have all expired. */
  prune(now = Date.now()): void {
    for (const [did, until] of this.#temporary) {
      if (now < until) continue;
      this.#temporary.delete(did);
      const commitment = this.#roots.get(did)?.commitment;
      // A successor stays: it is what keeps the grants of the root before it invalid.
      const succeeds = commitment !== undefined && [...this.#roots.values()].some(state => state.seenNext.has(commitment));
      if (!this.#known.has(did) && !succeeds) this.#roots.delete(did);
    }
  }

  /** What a peer needs to reach the same view: the latest, both sides of a conflict, and records with revocations the latest lacks. */
  recordsToShare(root: string): StateV1[] {
    const state = this.#roots.get(root);
    if (!state) return [];
    const { latest, evidence, history } = state;
    const covered = new Set([...latest.record.revoked.devices.map(d => d.did), ...latest.record.revoked.grants.map(g => g.id)]);
    const others = [...history.values()].reverse().filter(({ record: { revoked } }) => {
      const missing = [...revoked.devices.map(d => d.did), ...revoked.grants.map(g => g.id)].filter(id => !covered.has(id));
      for (const id of missing) covered.add(id);
      return missing.length > 0;
    });
    return [...new Map([latest, ...evidence ?? [], ...others].map(e => [e.digest, e.record])).values()];
  }

  /** The newest record issued no later than `until`. */
  recordAt(root: string, until: number): StateV1 | undefined {
    let found: StateV1 | undefined;
    for (const { record } of this.#roots.get(root)?.history.values() ?? []) {
      if (record.ts <= until && (!found || record.seq > found.seq)) found = record;
    }
    return found;
  }

  /**
   * Who took over from `root`. With any successor, stop trusting `root` at once; but let the person confirm
   * through another channel before treating a successor as them.
   */
  succession(root: string): { successors: string[]; retiredAt: number | null } {
    const seen = this.#roots.get(root)?.seenNext;
    const successors: string[] = [];
    let retiredAt: number | null = null;
    if (seen?.size) {
      for (const [did, state] of this.#roots) {
        const at = state.seenPred.get(root);
        if (at === undefined || !seen.has(state.commitment)) continue;
        successors.push(did);
        retiredAt = Math.min(retiredAt ?? Infinity, at);
      }
    }
    return { successors: successors.sort(), retiredAt };
  }

  /** The roots that `did` took over from: those whose `succession` names it. */
  predecessors(did: string): string[] {
    const state = this.#roots.get(did);
    return state ? [...state.seenPred.keys()].filter(root => this.#roots.get(root)?.seenNext.has(state.commitment)) : [];
  }

  /**
   * Whether `did` is beyond doubt the one that took over from `root`: the only successor, without contradicting
   * records on either side. Enough for a device of `root` to follow it, not to move a permission given to `root`.
   */
  isSoleSuccessor(did: string, root: string): boolean {
    const { successors } = this.succession(root);
    return successors.length === 1 && successors[0] === did && !this.#roots.get(root)?.evidence && !this.#roots.get(did)?.evidence;
  }

  #admits(record: StateV1, commitment: string): void {
    if (this.isKnown(record.root)) return;
    const before = record.pred && this.#roots.get(record.pred.root);
    check(before, "unknown-root");
    check(before.seenNext.has(commitment), "succession");
  }

  /** All checks before merging. Throws AuthError. */
  async check(input: string | Uint8Array | StateV1, now = Date.now()): Promise<CheckedState> {
    const record = parseState(input);
    const commitment = await nextRootCommitment(record.root);
    this.#admits(record, commitment);
    check(await verifyRecord(record.root, STATE_DOMAIN, record), "signature");
    check(record.ts - now <= STATE_CLOCK_SKEW_MS, "future-ts");
    return { record, digest: await stateDigest(record), commitment };
  }

  has(root: string, digest: string): boolean {
    const state = this.#roots.get(root);
    return !!state && (state.dismissed.has(digest) || !!state.evidence?.some(e => e.digest === digest) ||
      [...state.history.values()].some(e => e.digest === digest));
  }

  /** Merges a record that `check` returned. Synchronous, so concurrent records cannot interleave. */
  merge({ record, digest, commitment }: CheckedState): StateOutcome {
    const { root, seq, next, pred, revoked } = record, entry = { record, digest };
    this.#admits(record, commitment); // the root may have been forgotten since the check
    if (this.has(root, digest)) return { outcome: "duplicate", digest, root, news: false };
    let state = this.#roots.get(root);
    if (!state) {
      check(this.#roots.size < MAX_ROOTS, "capacity");
      state = {
        latest: entry, commitment, history: new Map(), dismissed: new Set(), seenNext: new Set(), seenPred: new Map(),
        overflow: false, revokedDevices: new Map(), revokedGrants: new Map(),
      };
      this.#roots.set(root, state);
    }
    let news = false;
    for (const d of revoked.devices) news = keepEarliest(state.revokedDevices, d.did, d.at) || news;
    for (const g of revoked.grants) news = keepEarliest(state.revokedGrants, g.id, g.at) || news;
    if (next !== null) state.seenNext.add(next);
    if (pred) keepEarliest(state.seenPred, pred.root, pred.at);
    for (const seen of [state.revokedDevices, state.revokedGrants, state.seenNext, state.seenPred]) if (capped(seen)) state.overflow = true;

    const against = [...state.history.values()].find(held => contradicts(held, entry));
    if (against) {
      news ||= !state.evidence;
      state.evidence ??= [against, entry];
      return { outcome: "conflict", digest, root, news };
    }
    const updated = state.history.size === 0 || seq > state.latest.record.seq;
    this.#keep(state, entry);
    return { outcome: updated ? "updated" : "stale", digest, root, news: news || updated };
  }

  #keep(state: MutableRoot, entry: StateEntry): void {
    state.history.set(entry.record.seq, entry);
    while (state.history.size > MAX_HISTORY) state.history.delete(Math.min(...state.history.keys()));
    state.latest = state.history.get(Math.max(...state.history.keys()))!;
  }

  /** `check` and `merge`. Throws AuthError when the record is refused. */
  async add(input: string | Uint8Array | StateV1, now = Date.now()): Promise<StateOutcome> {
    return this.merge(await this.check(input, now));
  }

  /**
   * Ends a conflict after the person confirmed, through another channel, which of the two records in
   * `evidence` is theirs. Revocations of both stay.
   */
  clearConflict(root: string, keepDigest: string): void {
    const state = this.#roots.get(root), kept = state?.evidence?.find(e => e.digest === keepDigest);
    if (!state?.evidence || !kept) throw new AuthError("no-conflict", "That record is not part of a conflict");
    const drop = state.evidence.filter(e => e !== kept).map(e => e.digest);
    for (const [seq, held] of state.history) {
      if (held.digest !== kept.digest && contradicts(held, kept)) { state.history.delete(seq); drop.push(held.digest); }
    }
    state.dismissed = new Set([...state.dismissed, ...drop].slice(-MAX_DISMISSED));
    state.evidence = undefined;
    this.#keep(state, kept);
  }

  /**
   * Takes over everything another store has seen, such as the one another tab saved. Only for a store that
   * `restore` checked. Never forgets a revocation of either; throws AuthError("capacity") when there is no room.
   */
  absorb(other: StateStore): void {
    for (const did of other.#known) this.#known.add(did);
    for (const [did, until] of other.#temporary) this.#temporary.set(did, Math.max(until, this.#temporary.get(did) ?? 0));
    for (const [root, theirs] of other.#roots) {
      const known = this.#known.has(root);
      this.#known.add(root); // a successor would otherwise need its predecessor first
      try {
        const mine = this.#roots.get(root);
        if (mine) mine.dismissed = new Set([...mine.dismissed, ...theirs.dismissed].slice(-MAX_DISMISSED));
        const { commitment } = theirs;
        for (const entry of [...theirs.history.values(), ...theirs.evidence ?? []]) this.merge({ ...entry, commitment });
        const state = this.#roots.get(root)!;
        for (const digest of theirs.dismissed) state.dismissed.add(digest);
        for (const next of theirs.seenNext) state.seenNext.add(next);
        for (const [did, at] of theirs.seenPred) keepEarliest(state.seenPred, did, at);
        for (const [did, at] of theirs.revokedDevices) keepEarliest(state.revokedDevices, did, at);
        for (const [id, at] of theirs.revokedGrants) keepEarliest(state.revokedGrants, id, at);
        state.overflow ||= theirs.overflow;
        for (const seen of [state.revokedDevices, state.revokedGrants, state.seenNext, state.seenPred]) if (capped(seen)) state.overflow = true;
        const kept = !theirs.evidence && state.evidence?.filter(e => !theirs.dismissed.has(e.digest));
        if (kept && kept.length === 1) this.clearConflict(root, kept[0]!.digest); // the person decided this in the other tab
      } finally { if (!known) this.#known.delete(root); }
    }
  }

  /** Save this after every change: a lost revocation would let a revoked device back in. */
  toJSON(): StateStoreSnapshot {
    return {
      // In a fixed order, so that tabs with the same content save the same text.
      v: 1, known: [...this.#known].sort(), temporary: byKey(this.#temporary),
      roots: byKey(this.#roots).map(([root, s]) => ({
        root, history: [...s.history.values()].map(e => e.record).sort((a, b) => a.seq - b.seq), evidence: s.evidence ? [s.evidence[0].record, s.evidence[1].record] : null,
        dismissed: [...s.dismissed].sort(), next: [...s.seenNext].sort(), pred: byKey(s.seenPred), overflow: s.overflow,
        devices: byKey(s.revokedDevices), grants: byKey(s.revokedGrants),
      })),
    };
  }

  /**
   * Reads what toJSON saved. Throws AuthError("store-damaged") rather than starting empty: do not replace
   * a damaged store with a new one without telling the person that revocations are lost.
   */
  static async restore(saved: unknown): Promise<StateStore> {
    const bad = (): never => { throw new AuthError("store-damaged"); };
    const strings = (v: unknown, valid: (s: unknown) => boolean): string[] => Array.isArray(v) && v.every(valid) ? v as string[] : bad();
    const times = (v: unknown, valid: (s: unknown) => boolean): Map<string, number> =>
      Array.isArray(v) && v.every(p => Array.isArray(p) && p.length === 2 && valid(p[0]) && isTime(p[1])) ? new Map(v as [string, number][]) : bad();
    const hex = (length: number) => (v: unknown) => isHex(v, length);
    const entry = async (value: unknown, root: string): Promise<StateEntry> => {
      const record = parseState(value as StateV1);
      if (record.root !== root || !await verifyRecord(root, STATE_DOMAIN, record)) bad();
      return { record, digest: await stateDigest(record) };
    };
    try {
      if (!isObject(saved) || saved.v !== 1 || !Array.isArray(saved.roots) || saved.roots.length > MAX_ROOTS) return bad();
      const store = new StateStore(strings(saved.known, isDid));
      store.#temporary = times(saved.temporary, isDid);
      for (const s of saved.roots as unknown[]) {
        if (!isObject(s) || !isDid(s.root) || store.#roots.has(s.root) || typeof s.overflow !== "boolean" ||
          !Array.isArray(s.history) || s.history.length < 1 || s.history.length > MAX_HISTORY) return bad();
        const root = s.root, history = new Map<number, StateEntry>();
        for (const value of s.history) { const e = await entry(value, root); history.set(e.record.seq, e); }
        const held = [...history.values()];
        if (held.length !== s.history.length || held.some(a => held.some(b => contradicts(a, b)))) return bad();
        let evidence: [StateEntry, StateEntry] | undefined;
        if (s.evidence !== null) {
          if (!Array.isArray(s.evidence) || s.evidence.length !== 2) return bad();
          evidence = [await entry(s.evidence[0], root), await entry(s.evidence[1], root)];
          if (!contradicts(...evidence)) return bad();
        }
        const state: MutableRoot = {
          latest: history.get(Math.max(...history.keys()))!, commitment: await nextRootCommitment(root), history, evidence,
          dismissed: new Set(strings(s.dismissed, hex(64))), seenNext: new Set(strings(s.next, hex(64))), seenPred: times(s.pred, isDid),
          overflow: s.overflow, revokedDevices: times(s.devices, isDid), revokedGrants: times(s.grants, hex(32)),
        };
        // The records we hold must be covered by what was remembered from them.
        for (const { record } of [...held, ...evidence ?? []]) {
          if (!state.overflow && (record.revoked.devices.some(d => (state.revokedDevices.get(d.did) ?? Infinity) > d.at) ||
            record.revoked.grants.some(g => (state.revokedGrants.get(g.id) ?? Infinity) > g.at) ||
            (record.next !== null && !state.seenNext.has(record.next)) ||
            (record.pred && (state.seenPred.get(record.pred.root) ?? Infinity) > record.pred.at))) return bad();
        }
        store.#roots.set(root, state);
      }
      return store;
    } catch (error) {
      if (error instanceof AuthError) return bad();
      throw error;
    }
  }
}
