// Messages of pairing version 2 (protocol docs/data-contracts/docs/did-delegation.md, "経路A").
import { isObject } from "../auth/common.js";
import { checkGrant, GRANT_START_SKEW_MS, type GrantPurpose, type GrantV1 } from "../auth/grant.js";
import { bytesToBase64, toArrayBuffer, toBase64Url } from "./bytes.js";
import { stableStringify } from "./stableStringify.js";

export type PairRequest = { v: 2; type: "tc-did-pair:request"; leaf: string; nonce: string; app: string; use: GrantPurpose[]; mac: string };
export type PairResponse = { v: 2; type: "tc-did-pair:response"; nonce: string; grants: GrantV1[]; mac: string };
export type PairError = { v: 2; type: "tc-did-pair:error"; nonce: string; code: "expired" | "rejected" | "internal"; message: string; mac: string };

/** base64url_nopad(HMAC-SHA256(macKey, stableStringify(msg without `mac`))); produces and verifies. */
export async function computePairingMac(msg: Record<string, unknown>, macKey: Uint8Array): Promise<string> {
  const { mac: _mac, ...unsigned } = msg;
  const payload = new TextEncoder().encode(stableStringify(unsigned));
  const key = await crypto.subtle.importKey("raw", toArrayBuffer(macKey), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toBase64Url(bytesToBase64(new Uint8Array(await crypto.subtle.sign("HMAC", key, payload))));
}

function decodeRawJson(payload: unknown): Record<string, unknown> | undefined {
  let bytes: Uint8Array | string | null;
  if (payload instanceof Uint8Array) bytes = payload;
  else if (typeof payload === "string") bytes = payload;
  else if (payload instanceof ArrayBuffer) bytes = new Uint8Array(payload);
  else if (ArrayBuffer.isView(payload)) bytes = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
  else {
    try { bytes = new Uint8Array(payload as ArrayLike<number>); } catch { bytes = null; }
  }
  if (bytes === null) return undefined;
  try {
    const parsed: unknown = JSON.parse(typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes));
    return typeof parsed === "object" && parsed !== null ? parsed as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

/**
 * One root's direct device grants for `leaf`, at most one per requested purpose and valid now. The root may
 * grant fewer purposes than requested, never others.
 */
async function acceptGrants(value: unknown, leaf: string, use: readonly GrantPurpose[], now: number): Promise<GrantV1[] | undefined> {
  if (!Array.isArray(value) || value.length < 1 || value.length > use.length) return undefined;
  const grants: GrantV1[] = [];
  for (const item of value as unknown[]) {
    if (!isObject(item)) return undefined; // checkGrant would also read JSON text
    try {
      const { chain, signed } = await checkGrant(item as unknown as GrantV1), grant = chain[0]!;
      if (chain.length !== 1 || !signed[0] || grant.rel !== "device" || grant.aud !== leaf || !use.includes(grant.use)) return undefined;
      if (now < grant.nbf - GRANT_START_SKEW_MS || now >= grant.exp) return undefined;
      if (grants.some(other => other.iss !== grant.iss || other.use === grant.use)) return undefined;
      grants.push(grant);
    } catch { return undefined; }
  }
  return grants;
}

/** `message`, `nonce` and `mac` are dropped silently and waiting goes on; `grants` ends the pairing. */
export type PairingAnswer =
  | { reason: "message" | "nonce" | "mac" | "grants" }
  | { grants: GrantV1[] }
  | { error: string; message: string };

/** Reads one message of the room as the answer to the request with `nonce`. */
export async function readPairingAnswer(
  payload: unknown,
  { macKey, leaf, nonce, use, now }: { macKey: Uint8Array; leaf: string; nonce: string; use: readonly GrantPurpose[]; now: number },
): Promise<PairingAnswer> {
  const msg = decodeRawJson(payload);
  if (!msg || msg.v !== 2 || (msg.type !== "tc-did-pair:response" && msg.type !== "tc-did-pair:error") || typeof msg.mac !== "string") return { reason: "message" };
  if (msg.nonce !== nonce) return { reason: "nonce" };
  if (await computePairingMac(msg, macKey) !== msg.mac) return { reason: "mac" };
  if (msg.type === "tc-did-pair:error") {
    return { error: typeof msg.code === "string" ? msg.code : "internal", message: typeof msg.message === "string" ? msg.message : "" };
  }
  const grants = await acceptGrants(msg.grants, leaf, use, now);
  return grants ? { grants } : { reason: "grants" };
}
