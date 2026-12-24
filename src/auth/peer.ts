// peer.person / peer.can: who a peer is and what it may do, from authenticated sessions, grants and local rules.
import { hexLower, toArrayBuffer } from "../identity/bytes.js";
import { ed25519PublicKeyFromDidKey } from "../identity/didKey.js";
import { AuthError, check, isDid, isObject, sha256Hex } from "./common.js";
import {
  checkGrant, encodeResourceSegment, evaluateGrant, GRANT_PURPOSES, isGrantPurpose,
  type CheckedGrant, type GrantIdentity, type GrantPurpose, type GrantV1,
} from "./grant.js";
import type { StateStore } from "./state.js";

/** Purposes that a peer session can carry. `capability` only transports grants and state records. */
export type SessionPurpose = "chat" | "profile" | "ai" | "escrow" | "tunnel" | "capability";

/**
 * Where the authenticated sessions come from. Return the DID that the peer proved inside an established
 * session of exactly this purpose, and undefined once the session is over. A DID from a hello message, a
 * transport ID or an app message is not that.
 */
export interface PeerSessions { did(purpose: SessionPurpose): string | undefined }

export interface AccessRequest { use: GrantPurpose; act: string; res: string }

export interface PeerPolicy {
  /** This device's own DID, for grants that name their verifiers. */
  self: string;
  store: StateStore;
  /** Local allow rule for a person. Nothing is allowed without one or a guest grant. */
  allow?(person: string, request: AccessRequest): boolean;
  /** Local deny rule. Applies to the holder, the person and every DID in the presented grants. */
  deny?(did: string): boolean;
  /** Whose guest grants count. Defaults to `self` only. */
  trustedRoots?: readonly string[];
  /** Whether there is allowance left for every `lim` in the chain. Grants with `lim` are refused without it. */
  withinLimits?(chain: readonly GrantV1[], request: AccessRequest): boolean;
  now?(): number;
}

const MAX_PRESENTED = 16;
const SESSION_PURPOSES = ["chat", "profile", "ai", "escrow", "tunnel", "capability"] as const satisfies readonly SessionPurpose[];

export interface Peer {
  /** The DID the peer proved in a session. Undefined without a session. */
  readonly holder: string | undefined;
  /** The person behind the device. Undefined without a session, so never fall back to a claimed ID. */
  readonly person: string | undefined;
  /**
   * Whether the peer may do this now. Ask every time instead of keeping the answer. Needs a session of the
   * same purpose. `act` may be left out for purposes with one action, and `res` for `ai` (everything), `chat`
   * and `profile` (this room); otherwise the answer is false.
   */
  can(use: GrantPurpose, act?: string, res?: string): boolean;
  /**
   * Takes a grant received from this peer in its `capability` session. Throws AuthError when it is not
   * usable by this peer at all; do not tell the peer why.
   */
  present(grant: string | Uint8Array): Promise<void>;
}

export function createPeer(room: string, sessions: PeerSessions, policy: PeerPolicy): Peer {
  const { store } = policy;
  const now = () => policy.now?.() ?? Date.now();
  const roomResource = encodeResourceSegment(room);
  const trustedRoots = policy.trustedRoots ?? [policy.self];
  let presented: CheckedGrant[] = [];

  const holderOf = (use: SessionPurpose) => { const did = sessions.did(use); return isDid(did) ? did : undefined; };
  function holder(): string | undefined {
    const dids = new Set(SESSION_PURPOSES.map(holderOf).filter(did => did !== undefined));
    return dids.size === 1 ? [...dids][0] : undefined; // two keys on one transport ID: nobody in particular
  }
  function evaluate(grant: CheckedGrant, who: string, request: AccessRequest): GrantIdentity | undefined {
    try {
      return evaluateGrant(grant, { holder: who, verifier: policy.self, ...request, at: now(), trustedRoots }, store);
    } catch (error) {
      if (error instanceof AuthError) return undefined;
      throw error;
    }
  }
  const grantsOf = (who: string) => presented.filter(({ chain }) => chain[0]!.aud === who);
  /** A key that was replaced proves nothing; after a conflict it is not enough for the heavy purposes. */
  const trusted = (did: string, use: GrantPurpose) => store.succession(did).retiredAt === null &&
    !(store.get(did)?.evidence && (use === "tunnel" || use === "file-sign" || use === "agreement"));

  return {
    get holder() { return holder(); },
    get person() {
      const who = holder();
      if (!who) return undefined;
      const persons = new Set<string>();
      for (const grant of grantsOf(who)) {
        const { use, act, res } = grant.chain[0]!;
        if (use === "file-sign" || use === "agreement" || holderOf(use) !== who) continue;
        const result = evaluate(grant, who, { use, act: act[0]!, res: use === "chat" || use === "profile" ? roomResource : res });
        if (result && result.person !== who) persons.add(result.person);
      }
      return persons.size === 1 ? [...persons][0] : who;
    },
    can(use, act, res) {
      if (!isGrantPurpose(use) || use === "file-sign" || use === "agreement") return false; // signatures, not sessions
      const who = holderOf(use);
      if (!who || who !== holder() || !trusted(who, use)) return false;
      const { actions } = GRANT_PURPOSES[use];
      act ??= actions.length === 1 ? actions[0] : undefined;
      res ??= use === "ai" ? "*" : use === "chat" || use === "profile" ? roomResource : undefined;
      if (act === undefined || res === undefined || !actions.includes(act)) return false;
      const request: AccessRequest = { use, act, res }, grants = grantsOf(who);
      if (policy.deny && [who, ...grants.flatMap(g => g.chain.flatMap(link => [link.iss, link.aud]))].some(did => policy.deny!(did))) return false;
      if (policy.allow?.(who, request)) return true;
      return grants.some(grant => {
        const result = evaluate(grant, who, request);
        if (!result || !trusted(result.person, use)) return false;
        if (result.chain.some(link => link.lim) && !policy.withinLimits?.(result.chain, request)) return false;
        return result.chain.some(link => link.rel === "guest") || policy.allow?.(result.person, request) === true;
      });
    },
    async present(raw) {
      const grant = await checkGrant(raw), who = holderOf("capability"), first = grant.chain[0]!;
      check(who && first.aud === who, "audience");
      check(grant.signed.every(Boolean), "signature");
      check(grant.chain.every((link, i) => i === 0 || link.aud === grant.chain[i - 1]!.iss), "audience");
      check(first.exp > now(), "time");
      const rest = presented.filter(({ chain }) => chain[0]!.exp > now() && !(chain[0]!.id === first.id && chain[0]!.iss === first.iss));
      check(rest.length < MAX_PRESENTED, "capacity");
      check(store.trackGrant(grant.chain, now()), "capacity");
      presented = [...rest, grant];
    },
  };
}

/** Both transport IDs a DID may use: the 64-bit one and the key-bound `k1` one. */
export async function nodeIdsForDid(did: string): Promise<{ legacy: string; k1: string }> {
  const key = ed25519PublicKeyFromDidKey(did);
  if (!key) throw new TypeError("Expected an Ed25519 did:key");
  const domain = new TextEncoder().encode("mistlib/node-id/v1\0"), bytes = new Uint8Array(domain.length + key.length);
  bytes.set(domain);
  bytes.set(key, domain.length);
  const digest = hexLower(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", toArrayBuffer(bytes))));
  return { legacy: (await sha256Hex(did)).slice(0, 16), k1: `k1${digest.slice(0, 32)}` };
}

export const SESSION_MEMORY_KEY = "mistseed-auth-sessions-v1";
const MAX_REMEMBERED = 4_096;

/**
 * Remembers which peers use sessions for which purposes, so that nobody can speak for them without one.
 * Drop unauthenticated messages of a purpose when `requires` is true.
 */
export interface SessionMemory {
  /** Call when a session is established. False: no room or not saved, so it may not survive a reload. */
  remember(did: string, purpose: SessionPurpose): Promise<boolean>;
  requires(nodeId: string, purpose: SessionPurpose): boolean;
  /** What was saved could not be read. `requires` is then true for everyone until `reset`. */
  readonly damaged: boolean;
  reset(): void;
}

type MemoryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
function pageStorage(): MemoryStorage | undefined { try { return globalThis.localStorage; } catch { return undefined; } }

export function createSessionMemory(storage: MemoryStorage | undefined = pageStorage()): SessionMemory {
  type Saved = Map<string, Set<string>>; // by node ID
  function read(): Saved | null {
    const raw = storage?.getItem(SESSION_MEMORY_KEY) ?? null;
    if (raw === null) return new Map();
    try {
      const saved: unknown = JSON.parse(raw);
      if (!isObject(saved) || saved.v !== 1 || !isObject(saved.peers)) return null;
      const entries = Object.entries(saved.peers);
      if (!entries.every(([, uses]) => Array.isArray(uses) && uses.every(use => typeof use === "string"))) return null;
      return new Map(entries.map(([id, uses]) => [id, new Set(uses as string[])]));
    } catch { return null; }
  }
  let peers = read();
  return {
    get damaged() { return peers === null; },
    requires: (nodeId, purpose) => peers === null || peers.get(nodeId)?.has(purpose) === true,
    async remember(did, purpose) {
      const ids = Object.values(await nodeIdsForDid(did));
      if (peers === null) return false;
      // Another tab may have saved since; losing its entries would reopen those peers.
      for (const [id, uses] of read() ?? []) peers.set(id, new Set([...uses, ...peers.get(id) ?? []]));
      if (ids.every(id => peers!.get(id)?.has(purpose))) return true;
      if (peers.size + ids.filter(id => !peers!.has(id)).length > MAX_REMEMBERED) return false;
      for (const id of ids) peers.set(id, new Set([...peers.get(id) ?? [], purpose]));
      try {
        if (!storage) return false;
        storage.setItem(SESSION_MEMORY_KEY, JSON.stringify({ v: 1, peers: Object.fromEntries([...peers].map(([id, uses]) => [id, [...uses]])) }));
        return true;
      } catch { return false; }
    },
    reset() { peers = new Map(); storage?.removeItem(SESSION_MEMORY_KEY); },
  };
}
