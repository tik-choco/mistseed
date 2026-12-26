// Messages of `capability` sessions (protocol docs/plans/auth/state.md, "`capability` のメッセージ").
import type { JsonValue } from "../envelope/json.js";
import { check, hasFields, isDid, isHex, isObject, isTime, parseBounded } from "./common.js";

export const AUTH_MESSAGE_TAG = "mist-auth";
const MAX_MESSAGE_BYTES = 512 * 1024;
export const MAX_ENTRIES = 64;
export const MAX_ITEMS = 8;

export type HaveEntry = { root: string; seq: number; digest: string; conflict: string[] };
export type AuthMessage =
  | { type: "have"; states: HaveEntry[] }
  | { type: "want"; roots: string[] }
  | { type: "state"; records: string[] }
  | { type: "grant"; grants: string[] };

const listOf = (v: unknown, max: number, valid: (item: JsonValue) => boolean): boolean => Array.isArray(v) && v.length <= max && v.every(valid);

/** Throws AuthError: `size`, a reason of the strict JSON parser, or `schema`. The records and grants inside are not checked. */
export function parseAuthMessage(bytes: string | Uint8Array): AuthMessage {
  const m = parseBounded(bytes, MAX_MESSAGE_BYTES);
  check(isObject(m) && m.t === AUTH_MESSAGE_TAG && m.v === 1 && typeof m.type === "string", "schema");
  const text = (v: JsonValue) => typeof v === "string";
  const key = ({ have: "states", want: "roots", state: "records", grant: "grants" } as Record<string, string>)[m.type];
  check(key && hasFields(m, ["t", "v", "type", key]), "schema");
  const ok = m.type === "have" ? listOf(m.states, MAX_ENTRIES, e => isObject(e) && hasFields(e, ["root", "seq", "digest", "conflict"]) &&
      isDid(e.root) && isTime(e.seq) && isHex(e.digest, 64) && listOf(e.conflict, 2, d => isHex(d, 64)))
    : m.type === "want" ? listOf(m.roots, MAX_ENTRIES, isDid) : listOf(m[key], MAX_ITEMS, text);
  check(ok, "schema");
  return m as unknown as AuthMessage;
}

// Separate from mist-auth. Approval arrives as a regular signed grant.
export const REOPEN_REQUEST = { t: "mist-reopen", type: "request", use: "tunnel", v: 1 } as const;
export type ReopenState = "pending" | "denied" | "unavailable";
type ReopenMessage = { type: "request" } | { type: "result"; state: ReopenState };

export function parseReopenMessage(bytes: string | Uint8Array): ReopenMessage {
  const m = parseBounded(bytes, 1024);
  check(isObject(m) && m.t === REOPEN_REQUEST.t && m.v === 1 && m.use === "tunnel", "schema");
  const fields = ["t", "v", "type", "use"];
  if (m.type === "request" && hasFields(m, fields)) return { type: "request" };
  check(m.type === "result" && hasFields(m, [...fields, "state"]) &&
    (m.state === "pending" || m.state === "denied" || m.state === "unavailable"), "schema");
  return { type: "result", state: m.state };
}
