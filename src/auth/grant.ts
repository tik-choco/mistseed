// Grant v1 (protocol docs/plans/auth/grant.md). Mistlib-free.
import type { DidIdentity, DidSigner } from "../identity/didKey.js";
import {
  AuthError, check, DAY_MS, hasFields, isDid, isHex, isObject, isSignature, isSorted, isTime, parseBounded, randomHex, signRecord, verifyRecord,
} from "./common.js";
import type { StateStore } from "./state.js";

export const GRANT_DOMAIN = "mist-grant/v1\n";
export const GRANT_MAX_BYTES = 8_192;
export const GRANT_MAX_LINKS = 3;
/** A grant may be used this long before `nbf`, for clock differences. Never after `exp`. */
export const GRANT_START_SKEW_MS = 120_000;
const STATE_SKEW_MS = 300_000;

export type GrantPurpose = "chat" | "profile" | "ai" | "escrow" | "tunnel" | "file-sign" | "agreement";
export interface GrantPurposeRule {
  readonly actions: readonly string[];
  /** Whether it can be given to another person (`rel: "guest"`). */
  readonly guest: boolean;
  readonly maxMs: number;
  readonly defaultMs: number;
  /** Whether a browser gets it without the person choosing it. */
  readonly browserDefault: boolean;
  /**
   * What the root needs before it issues an expired device grant again, within GRANT_RESTORE_MS: nothing
   * (`auto`), the person's confirmation (`confirm`), or a new pairing (`pair`). An expired grant itself stays invalid.
   */
  readonly restore: GrantRestore;
}
export type GrantRestore = "auto" | "confirm" | "pair";
/** Counted from the `exp` of the last grant. */
export const GRANT_RESTORE_MS = 30 * DAY_MS;

const light = (actions: string[], guest: boolean, browserDefault: boolean, days = 7, restore: GrantRestore = "pair"): GrantPurposeRule =>
  ({ actions, guest, browserDefault, maxMs: 14 * DAY_MS, defaultMs: days * DAY_MS, restore });
const heavy = (actions: string[], guest: boolean, restore: GrantRestore): GrantPurposeRule =>
  ({ actions, guest, browserDefault: false, maxMs: DAY_MS, defaultMs: DAY_MS, restore });

export const GRANT_PURPOSES: Readonly<Record<GrantPurpose, GrantPurposeRule>> = {
  chat: light(["post"], false, true, 14, "auto"),
  profile: light(["publish"], false, true, 14, "auto"),
  ai: light(["infer"], true, true),
  escrow: light(["read", "write"], true, true, 7, "auto"),
  tunnel: heavy(["connect", "stdio"], true, "confirm"),
  "file-sign": light(["sign"], false, false),
  agreement: heavy(["accept"], false, "pair"),
};
/** The purposes to give a browser when the person did not choose any. */
export const BROWSER_DEFAULT_PURPOSES: readonly GrantPurpose[] =
  (Object.keys(GRANT_PURPOSES) as GrantPurpose[]).filter(use => GRANT_PURPOSES[use].browserDefault);

export const isGrantPurpose = (value: unknown): value is GrantPurpose => typeof value === "string" && Object.hasOwn(GRANT_PURPOSES, value);

const LIMIT_KEYS = ["max_requests", "max_output_chars", "max_stored_bytes"] as const;
export type GrantLimit = { period: "day" | "month" | "total" } & Partial<Record<(typeof LIMIT_KEYS)[number], number>>;

export type GrantV1 = {
  t: "mist-grant";
  v: 1;
  id: string;
  iss: string;
  aud: string;
  /** `device`: the issuer's own device, acting as the issuer. `guest`: another person, acting as themselves. */
  rel: "device" | "guest";
  use: GrantPurpose;
  act: string[];
  res: string;
  nbf: number;
  exp: number;
  par: GrantV1 | null;
  /** Verifiers that may accept it. Anyone when absent. */
  to?: string[];
  lim?: GrantLimit;
  sig: string;
};

const PLAIN = /^[A-Za-z0-9._~:-]$/;

/** One resource segment, e.g. a room name; everything but `A-Z a-z 0-9 . _ ~ : -` becomes `%XX`. */
export function encodeResourceSegment(text: string): string {
  // encodeURIComponent throws on lone surrogates, which have no UTF-8 form.
  const encoded = encodeURIComponent(text).replace(/%3A/g, ":").replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  if (!encoded) throw new AuthError("schema", "A resource segment must not be empty");
  return encoded;
}
/** Joins literal segments, e.g. `grantResource(room, slot)`. */
export const grantResource = (...segments: string[]): string => segments.map(encodeResourceSegment).join("/");

function isResource(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 512) return false;
  const segments = value.split("/");
  return segments.length <= 8 && segments.every((segment, i) => {
    if (segment === "*") return i === segments.length - 1;
    if (!/^(?:[A-Za-z0-9._~:-]|%[0-9A-F]{2})+$/.test(segment)) return false;
    for (const [, hex] of segment.matchAll(/%(..)/g)) if (PLAIN.test(String.fromCharCode(parseInt(hex!, 16)))) return false;
    try { decodeURIComponent(segment); return true; } catch { return false; } // not UTF-8
  });
}

export const resourceContains = (parent: string, child: string): boolean =>
  parent === "*" || parent === child || (parent.endsWith("/*") && child.startsWith(parent.slice(0, -1)));

const isSet = (value: unknown, valid: (item: unknown) => boolean): value is string[] =>
  Array.isArray(value) && value.length >= 1 && value.length <= 8 && value.every(valid) && isSorted(value);

const isLimit = (value: unknown): value is GrantLimit => isObject(value) && hasFields(value, ["period"], LIMIT_KEYS) &&
  (value.period === "day" || value.period === "month" || value.period === "total") && Object.keys(value).length > 1 &&
  LIMIT_KEYS.every(key => !Object.hasOwn(value, key) || isTime(value[key]));

const FIELDS = ["t", "v", "id", "iss", "aud", "rel", "use", "act", "res", "nbf", "exp", "par", "sig"];

/** Checks the form only, not signatures. Returns the presented grant first and the root's grant last. */
export function parseGrant(input: string | Uint8Array | GrantV1): GrantV1[] {
  let node: unknown = parseBounded(input, GRANT_MAX_BYTES);
  const chain: GrantV1[] = [];
  do {
    check(chain.length < GRANT_MAX_LINKS, "depth");
    check(isObject(node) && hasFields(node, FIELDS, ["to", "lim"]), "schema");
    const g: Record<string, unknown> = node, { par } = g;
    check(g.t === "mist-grant" && g.v === 1 && isHex(g.id, 32) && isDid(g.iss) && isDid(g.aud) && g.iss !== g.aud &&
      (g.rel === "device" || g.rel === "guest") && typeof g.use === "string" && isSet(g.act, a => typeof a === "string") &&
      isResource(g.res) && isTime(g.nbf) && isTime(g.exp) && g.nbf < g.exp && (par === null || isObject(par)) && isSignature(g.sig) &&
      (!Object.hasOwn(g, "to") || isSet(g.to, isDid)) && (!Object.hasOwn(g, "lim") || isLimit(g.lim)), "schema");
    check(isGrantPurpose(g.use), "unknown-purpose");
    const rule = GRANT_PURPOSES[g.use];
    check(g.act.every(action => rule.actions.includes(action)), "unknown-action");
    check(g.rel === "guest" ? rule.guest : par === null || (par as Record<string, unknown>).rel !== "device", "rel");
    check(g.exp - g.nbf <= rule.maxMs, "lifetime");
    chain.push(node as unknown as GrantV1);
    node = par;
  } while (node !== null);
  return chain;
}

function attenuates(child: GrantV1, parent: GrantV1): boolean {
  return child.iss === parent.aud && child.nbf >= parent.nbf && child.exp <= parent.exp && grantScopeContains(parent, child);
}

/** Compares purpose, actions, resource, verifiers and limits independently of identity and lifetime. */
export function grantScopeContains(parent: GrantV1, child: GrantV1): boolean {
  if (child.use !== parent.use || !child.act.every(a => parent.act.includes(a)) || !resourceContains(parent.res, child.res)) return false;
  if (parent.to && !child.to?.every(did => parent.to!.includes(did))) return false;
  if (!parent.lim) return true;
  const { lim } = child;
  return lim?.period === parent.lim.period &&
    LIMIT_KEYS.every(key => parent.lim![key] === undefined || (lim[key] ?? Infinity) <= parent.lim![key]!);
}

export interface GrantRequest {
  /** The DID the channel or signature proved. Never one looked up by a transport ID. */
  holder: string;
  /** The verifier's own DID. Needed by grants that name their verifiers. */
  verifier?: string;
  use: GrantPurpose;
  act: string;
  res: string;
  /** Epoch ms. Defaults to now. */
  at?: number;
  /** Whether `at` is proven by a time-stamp token. Never for sessions. */
  timeProven?: boolean;
  /** DIDs whose permissions count: usually your own. Needed for `guest` grants. */
  trustedRoots?: readonly string[];
}

/** Do not cache a decision: check again for every operation, because grants expire and get revoked. */
export interface GrantIdentity {
  holder: string;
  /** Who acts. */
  person: string;
  /** Who permitted it. A device-only chain says who acts and permits nothing by itself. */
  authority: string;
  /** Presented grant first. Charge `lim` of every link by `(iss, id)`; the check here does not count usage. */
  chain: readonly GrantV1[];
}

/** A chain whose signatures were checked, so the remaining rules can run without waiting. */
export interface CheckedGrant { readonly chain: readonly GrantV1[]; readonly signed: readonly boolean[] }

/** Checks form and signatures. A bad signature is reported by evaluateGrant, after the rules that come before it. */
export async function checkGrant(input: string | Uint8Array | GrantV1): Promise<CheckedGrant> {
  const chain = parseGrant(input);
  return { chain, signed: await Promise.all(chain.map(link => verifyRecord(link.iss, GRANT_DOMAIN, link))) };
}

function isRevoked(link: GrantV1, issuers: readonly GrantV1[], at: number, timeProven: boolean, store: StateStore): boolean {
  let first = Infinity;
  for (const { iss } of issuers) {
    const state = store.get(iss);
    if (!state) continue;
    if (state.overflow) return true;
    first = Math.min(first, state.revokedDevices.get(link.aud) ?? Infinity, state.revokedGrants.get(link.id) ?? Infinity,
      store.succession(iss).retiredAt ?? Infinity);
  }
  return first !== Infinity && !(timeProven && (link.use === "file-sign" || link.use === "agreement") && at < first);
}

/** Applies every rule except the form. Synchronous, so the store cannot change half way. Throws AuthError. */
export function evaluateGrant({ chain, signed }: CheckedGrant, request: GrantRequest, store: StateStore): GrantIdentity {
  const { holder, verifier, use, act, res, at = Date.now(), timeProven = false, trustedRoots = [] } = request;
  chain.forEach((link, i) => {
    const parent = chain[i + 1];
    check(link.nbf - GRANT_START_SKEW_MS <= at && at < link.exp, "time");
    check(link.aud === (i === 0 ? holder : chain[i - 1]!.iss), "audience");
    check(link.use === use, "purpose");
    check(link.act.includes(act), "action");
    check(resourceContains(link.res, res), "resource");
    check(!link.to || (verifier !== undefined && link.to.includes(verifier)), "verifier");
    check(!isRevoked(link, chain.slice(i), at, timeProven, store), "revoked");
    check(!parent || attenuates(link, parent), "attenuation");
    check(signed[i] === true, "signature");
  });

  const rootFirst = [...chain].reverse();
  const authority = rootFirst[0]!.iss;
  const person = rootFirst.reduce((who, link) => link.rel === "guest" ? link.aud : who, authority);
  check(!chain.some(link => link.rel === "guest") || trustedRoots.includes(authority), "untrusted-root");

  const needsFresh = use === "tunnel" || use === "agreement";
  if (needsFresh || use === "file-sign") {
    for (const issuer of new Set([authority, ...rootFirst.filter(link => link.rel === "device").map(link => link.iss)])) {
      const record = needsFresh ? store.recordAt(issuer, at + STATE_SKEW_MS) : undefined;
      check(record || !needsFresh, "state-unavailable");
      check(!store.get(issuer)?.evidence, "state-conflict");
      if (!record) continue;
      check(record.ts >= at - DAY_MS, "state-stale");
      check(chain.every(link => link.iss !== issuer || link.rel !== "device" || record.devices.some(d => d.did === link.aud)), "device-unlisted");
    }
  }
  return { holder, person, authority, chain };
}

/** Verifies a grant as received. Throws AuthError when it must not be used; then it proves nothing at all. */
export async function verifyGrant(input: string | Uint8Array | GrantV1, request: GrantRequest, store: StateStore): Promise<GrantIdentity> {
  return evaluateGrant(await checkGrant(input), request, store);
}

export interface IssueGrantOptions {
  aud: string;
  rel: "device" | "guest";
  use: GrantPurpose;
  /** Defaults to every action of the purpose. */
  act?: readonly string[];
  res: string;
  /** Epoch ms. Defaults to now. */
  nbf?: number;
  /** Defaults to the purpose's default lifetime, shortened to the parent's `exp`. */
  ttlMs?: number;
  /** The grant this one passes on; its receiver must be the signer. */
  par?: GrantV1 | null;
  to?: readonly string[];
  lim?: GrantLimit;
}

const sortedSet = (items: readonly string[]) => [...new Set(items)].sort();

/** Signs a grant. Throws AuthError instead of signing anything a receiver would refuse or broader than `par`. */
export async function issueGrant(signer: DidIdentity | DidSigner, options: IssueGrantOptions): Promise<GrantV1> {
  const { aud, rel, use, res, par = null, to, lim } = options;
  check(isGrantPurpose(use), "unknown-purpose");
  const rule = GRANT_PURPOSES[use];
  const nbf = options.nbf ?? Date.now();
  const end = nbf + (options.ttlMs ?? rule.defaultMs);
  const body = {
    t: "mist-grant" as const, v: 1 as const, id: randomHex(16), iss: signer.did, aud, rel, use,
    act: sortedSet(options.act ?? rule.actions), res, nbf, exp: par && options.ttlMs === undefined ? Math.min(end, par.exp) : end, par,
    ...(to ? { to: sortedSet(to) } : {}), ...(lim ? { lim: { ...lim } } : {}),
  };
  const [draft] = parseGrant({ ...body, sig: "A".repeat(86) });
  check(!par || attenuates(draft!, par), "attenuation");
  return { ...draft!, sig: await signRecord(signer, GRANT_DOMAIN, body) };
}

/** True once less than half of its life remains. Do not renew the grant of a revoked receiver. */
export const grantNeedsRenewal = (grant: Pick<GrantV1, "nbf" | "exp">, now = Date.now()): boolean => now > grant.nbf + (grant.exp - grant.nbf) / 2;
