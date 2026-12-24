// Shared checks of the auth records (protocol docs/plans/auth/README.md, "共通の規則").
import { base64ToBytes, bytesToBase64, fromBase64Url, hexLower, toArrayBuffer, toBase64Url } from "../identity/bytes.js";
import { isEd25519DidKey, signStringWithDidIdentity, verifyStringWithDid, type DidIdentity, type DidSigner } from "../identity/didKey.js";
import { canonicalJson, parseStrictJson, StrictJsonError, type JsonObject, type JsonValue } from "../envelope/json.js";

/** `reason` is for logs and tests. Never tell a remote peer which check failed. */
export class AuthError extends Error {
  readonly reason: string;
  constructor(reason: string, message = `Not accepted: ${reason}`) {
    super(message);
    this.name = "AuthError";
    this.reason = reason;
  }
}

export function check(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new AuthError(reason);
}

const encoder = new TextEncoder();
export const DAY_MS = 86_400_000;

export const isObject = (v: unknown): v is JsonObject => v !== null && typeof v === "object" && !Array.isArray(v);
export const isTime = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && !Object.is(v, -0);
export const isHex = (v: unknown, length: number): v is string => typeof v === "string" && v.length === length && /^[0-9a-f]+$/.test(v);
export const isDid = (v: unknown): v is string => typeof v === "string" && v.length === 56 && v.startsWith("did:key:z") && isEd25519DidKey(v);

/** Exact field set: an unknown field may be a restriction we would otherwise ignore. */
export function hasFields(value: JsonObject, required: readonly string[], optional: readonly string[] = []): boolean {
  return required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

/** Strictly ascending, which also excludes duplicates. */
export const isSorted = (keys: readonly string[]): boolean => keys.every((key, i) => i === 0 || keys[i - 1]! < key);

export function isSignature(value: unknown): value is string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(value)) return false;
  const bytes = base64ToBytes(fromBase64Url(value));
  return bytes.length === 64 && toBase64Url(bytesToBase64(bytes)) === value;
}

/** Size and strict parse. An object is measured by its canonical JSON. */
export function parseBounded(input: string | Uint8Array | object, maxBytes: number): JsonValue {
  try {
    const raw = typeof input === "string" || input instanceof Uint8Array ? input : canonicalJson(input);
    const size = typeof raw !== "string" ? raw.length : raw.length > maxBytes ? Infinity : encoder.encode(raw).length;
    check(size <= maxBytes, "size");
    return parseStrictJson(raw);
  } catch (error) {
    if (error instanceof StrictJsonError) throw new AuthError(error.reason);
    throw error;
  }
}

function signingString(domain: string, record: object): string {
  const { sig: _sig, ...body } = record as { sig?: unknown };
  return domain + canonicalJson(body);
}

export const signRecord = (signer: DidIdentity | DidSigner, domain: string, body: object): Promise<string> =>
  signStringWithDidIdentity(signer, signingString(domain, body));

export async function verifyRecord(did: string, domain: string, record: { sig: string }): Promise<boolean> {
  try { return await verifyStringWithDid(did, signingString(domain, record), record.sig); } catch { return false; }
}

export async function sha256Hex(text: string): Promise<string> {
  return hexLower(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", toArrayBuffer(encoder.encode(text)))));
}

export const randomHex = (bytes: number): string => hexLower(globalThis.crypto.getRandomValues(new Uint8Array(bytes)));
