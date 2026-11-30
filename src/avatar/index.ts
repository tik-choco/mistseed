// TCAV v1 is the stored envelope; a bare CID still refers to legacy plaintext.
// A peer with the ref can decrypt. Sealing protects stored transfers, not DRM.
import { base64ToBytes, bytesToBase64, fromBase64Url, toBase64Url } from "../identity/bytes.js";

export const SEALED_AVATAR_NAME = "avatar.tcav";
const MAGIC = [0x54, 0x43, 0x41, 0x56], VERSION = 1, HEADER = 5, IV_BYTES = 12, KEY_CHARS = 43;
const MAX_REF = 128;
const SEALED_REF = /^([A-Za-z0-9:_-]{1,84})\.([A-Za-z0-9_-]{43})$/;
const BARE_REF = /^[A-Za-z0-9:_-]{1,128}$/;

export interface AvatarRef { cid: string; key?: string }
export interface SealedAvatar { bytes: Uint8Array; key: string }

const encodeKey = (bytes: Uint8Array): string => toBase64Url(bytesToBase64(bytes));
function decodeKey(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid base64url");
  const bytes = base64ToBytes(fromBase64Url(value));
  if (encodeKey(bytes) !== value) throw new Error("Noncanonical base64url");
  return bytes;
}

/** Parses a wire/saved avatar ref; null for anything malformed. */
export function parseAvatarRef(value: unknown): AvatarRef | null {
  if (typeof value !== "string") return null;
  const ref = value.trim();
  if (!ref || ref.length > MAX_REF) return null;
  const sealed = SEALED_REF.exec(ref);
  if (sealed) {
    try { if (decodeKey(sealed[2]).length === 32) return { cid: sealed[1], key: sealed[2] }; } catch { /* invalid key */ }
    return null;
  }
  return BARE_REF.test(ref) ? { cid: ref } : null;
}

export function formatAvatarRef(cid: string, key?: string): string {
  return key ? `${cid}.${key}` : cid;
}

/** The content-store CID behind a ref (fetch, pin and cache key). */
export function avatarRefCid(ref: string): string {
  return parseAvatarRef(ref)?.cid ?? ref.trim();
}

export function isSealedAvatar(bytes: Uint8Array): boolean {
  return bytes.length > HEADER + IV_BYTES && MAGIC.every((b, i) => bytes[i] === b);
}

const importKey = (raw: Uint8Array<ArrayBuffer>, usage: KeyUsage) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, [usage]);

/** Encrypts plaintext VRM bytes under a fresh key. The five header bytes are AAD. */
export async function sealAvatar(plain: Uint8Array): Promise<SealedAvatar> {
  const raw = crypto.getRandomValues(new Uint8Array(32)), iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  try {
    const header = new Uint8Array([...MAGIC, VERSION]);
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: header }, await importKey(raw, "encrypt"), new Uint8Array(plain)));
    const bytes = new Uint8Array(HEADER + IV_BYTES + cipher.length);
    bytes.set(header); bytes.set(iv, HEADER); bytes.set(cipher, HEADER + IV_BYTES);
    return { bytes, key: encodeKey(raw) };
  } finally { raw.fill(0); }
}

/** Returns plaintext VRM bytes, rejecting mismatched formats or failed authentication. */
export async function unsealAvatar(bytes: Uint8Array, key?: string): Promise<Uint8Array> {
  const sealed = isSealedAvatar(bytes);
  if (!key) {
    if (sealed) throw new Error("Sealed avatar without a key");
    return bytes;
  }
  if (!sealed || key.length !== KEY_CHARS || bytes[4] !== VERSION) throw new Error("Not a sealed avatar");
  const raw = decodeKey(key);
  try {
    const iv = bytes.slice(HEADER, HEADER + IV_BYTES), header = bytes.slice(0, HEADER);
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: header }, await importKey(raw, "decrypt"), bytes.slice(HEADER + IV_BYTES)));
  } finally { raw.fill(0); }
}

export * from "./timeout.js";
