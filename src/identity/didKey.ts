// Ed25519 did:key per did-identity.md; byte-compatible with tc-storage, mistai and mistl.
import { base64ToBytes, bytesToBase64, fromBase64Url, hexLower, toArrayBuffer, toBase64Url } from "./bytes.js";

export type PublicDidIdentity = {
  did: string;
  method: "did:key";
  keyType: "Ed25519";
  publicKeyMultibase: string;
  createdAt: string;
};
export type DidIdentity = PublicDidIdentity & { privateKeyPkcs8: string };

/** External Ed25519 signer (e.g. a non-extractable CryptoKey). */
export interface DidSigner {
  did: string;
  /** Returns the raw 64-byte Ed25519 signature over `payload`. */
  sign(payload: Uint8Array): Promise<Uint8Array>;
}

/** Compatible with the peer identity signer interface. */
export type PeerIdentitySigner = DidSigner;

const ed25519Algorithm = { name: "Ed25519" };
const ed25519PublicKeyMulticodec = new Uint8Array([0xed, 0x01]);
const base58Alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const encoder = new TextEncoder();

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { output.set(part, offset); offset += part.length; }
  return output;
}

/** For a record without a date. Not the current time, which would make an old key look new in every copy written from it. */
const UNKNOWN_CREATED_AT = "1970-01-01T00:00:00.000Z";

/** Defensive parse of a raw stored identity payload; never throws. */
export function parseStoredDidIdentity(raw: string | null | undefined): DidIdentity | undefined {
  try {
    const parsed = JSON.parse(raw ?? "") as Partial<DidIdentity>;
    if (parsed.method === "did:key" && parsed.keyType === "Ed25519" && typeof parsed.did === "string" &&
      typeof parsed.publicKeyMultibase === "string" && typeof parsed.privateKeyPkcs8 === "string" &&
      parsed.did === didKeyFromPublicKeyMultibase(parsed.publicKeyMultibase)) {
      return {
        did: parsed.did,
        method: parsed.method,
        keyType: parsed.keyType,
        publicKeyMultibase: parsed.publicKeyMultibase,
        privateKeyPkcs8: parsed.privateKeyPkcs8,
        createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : UNKNOWN_CREATED_AT,
      };
    }
  } catch { /* invalid or older payload */ }
  return undefined;
}

export async function createDidIdentity(): Promise<DidIdentity> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("Web Crypto Ed25519 is not available");
  const keyPair = (await subtle.generateKey(ed25519Algorithm, true, ["sign", "verify"])) as CryptoKeyPair;
  const publicKeyRaw = new Uint8Array(await subtle.exportKey("raw", keyPair.publicKey));
  const privateKeyPkcs8 = new Uint8Array(await subtle.exportKey("pkcs8", keyPair.privateKey));
  const publicKeyMultibase = publicKeyMultibaseFromEd25519(publicKeyRaw);
  return {
    did: didKeyFromPublicKeyMultibase(publicKeyMultibase),
    method: "did:key",
    keyType: "Ed25519",
    publicKeyMultibase,
    privateKeyPkcs8: bytesToBase64(privateKeyPkcs8),
    createdAt: new Date().toISOString(),
  };
}

export function publicDidIdentity(identity: DidIdentity): PublicDidIdentity {
  return { did: identity.did, method: identity.method, keyType: identity.keyType, publicKeyMultibase: identity.publicKeyMultibase, createdAt: identity.createdAt };
}

/** Wraps an existing Ed25519 private key without exporting it. `did` must identify its public key. */
export function didSignerFromCryptoKey(did: string, privateKey: CryptoKey): DidSigner {
  return {
    did,
    async sign(payload) {
      return new Uint8Array(await globalThis.crypto.subtle.sign(ed25519Algorithm, privateKey, toArrayBuffer(payload)));
    },
  };
}

// Cache in-flight imports too, without keeping discarded identities alive.
const importedKeys = new WeakMap<DidIdentity, { pkcs8: string; key: Promise<CryptoKey> }>();

/** Imports the legacy private key once per identity object, as non-extractable. */
export async function didSignerFromIdentity(identity: DidIdentity): Promise<DidSigner> {
  const { did, privateKeyPkcs8: pkcs8 } = identity;
  let cached = importedKeys.get(identity);
  if (!cached || cached.pkcs8 !== pkcs8) {
    const key = globalThis.crypto.subtle.importKey("pkcs8", toArrayBuffer(base64ToBytes(pkcs8)), ed25519Algorithm, false, ["sign"]);
    cached = { pkcs8, key };
    importedKeys.set(identity, cached);
  }
  try {
    return didSignerFromCryptoKey(did, await cached.key);
  } catch (error) {
    // Allow retry after an unsuccessful import, but don't evict a replacement key.
    if (importedKeys.get(identity) === cached) importedKeys.delete(identity);
    throw error;
  }
}

/** Signs UTF-8 payload bytes, returning the original unpadded base64url format. */
export async function signStringWithDidIdentity(identity: DidIdentity | DidSigner, payload: string): Promise<string> {
  const signer = isDidSigner(identity) ? identity : await didSignerFromIdentity(identity);
  const signature = await signer.sign(encoder.encode(payload));
  if (!(signature instanceof Uint8Array) || signature.length !== 64) throw new TypeError("DidSigner must return a 64-byte Ed25519 signature as a Uint8Array");
  return toBase64Url(bytesToBase64(signature));
}

function isDidSigner(identity: DidIdentity | DidSigner): identity is DidSigner {
  if (typeof identity === "object" && identity !== null) {
    // Legacy identities may have unrelated methods; their PKCS8 key takes precedence.
    if ("privateKeyPkcs8" in identity && typeof identity.privateKeyPkcs8 === "string") return false;
    if (typeof identity.did === "string" && "sign" in identity && typeof identity.sign === "function") return true;
  }
  throw new TypeError("Expected a DidIdentity or DidSigner");
}

export async function verifyStringWithDid(did: string, payload: string, signature: string): Promise<boolean> {
  const publicKeyRaw = ed25519PublicKeyFromDidKey(did);
  if (!publicKeyRaw) return false;
  const publicKey = await globalThis.crypto.subtle.importKey("raw", toArrayBuffer(publicKeyRaw), ed25519Algorithm, false, ["verify"]);
  return globalThis.crypto.subtle.verify(ed25519Algorithm, publicKey, toArrayBuffer(base64ToBytes(fromBase64Url(signature))), encoder.encode(payload));
}

export function publicKeyMultibaseFromEd25519(publicKeyRaw: Uint8Array): string {
  if (publicKeyRaw.length !== 32) throw new Error("Ed25519 public key must be 32 bytes");
  return `z${encodeBase58(concatBytes(ed25519PublicKeyMulticodec, publicKeyRaw))}`;
}

export function didKeyFromEd25519PublicKey(publicKeyRaw: Uint8Array): string {
  return didKeyFromPublicKeyMultibase(publicKeyMultibaseFromEd25519(publicKeyRaw));
}

export function didKeyFromPublicKeyMultibase(publicKeyMultibase: string): string {
  ed25519PublicKeyFromMultibase(publicKeyMultibase);
  return `did:key:${publicKeyMultibase}`;
}

export function ed25519PublicKeyFromDidKey(did: string): Uint8Array | undefined {
  if (!did.startsWith("did:key:")) return undefined;
  try { return ed25519PublicKeyFromMultibase(did.slice("did:key:".length)); } catch { return undefined; }
}

export function isEd25519DidKey(did: string): boolean {
  return ed25519PublicKeyFromDidKey(did) !== undefined;
}

function ed25519PublicKeyFromMultibase(publicKeyMultibase: string): Uint8Array {
  if (!publicKeyMultibase.startsWith("z")) throw new Error("DID key must use base58btc multibase");
  const bytes = decodeBase58(publicKeyMultibase.slice(1));
  if (bytes.length !== 34 || bytes[0] !== ed25519PublicKeyMulticodec[0] || bytes[1] !== ed25519PublicKeyMulticodec[1]) {
    throw new Error("DID key is not an Ed25519 public key");
  }
  const publicKeyRaw = bytes.slice(2);
  assertStrongEd25519PublicKey(publicKeyRaw);
  return publicKeyRaw;
}

// Little-endian y coordinates of the points whose order divides 8, sign bit cleared.
const smallOrderY = new Set([
  "0000000000000000000000000000000000000000000000000000000000000000",
  "0100000000000000000000000000000000000000000000000000000000000000",
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
  "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
]);

/** Rejects y >= 2^255-19 and small-order points, for either sign bit (which also covers x = 0 with the sign set). */
function assertStrongEd25519PublicKey(publicKeyRaw: Uint8Array): void {
  const y = publicKeyRaw.slice();
  y[31] &= 0x7f;
  if (y[0] >= 0xed && y[31] === 0x7f && y.subarray(1, 31).every(byte => byte === 0xff)) {
    throw new Error("Ed25519 public key is not canonically encoded");
  }
  if (smallOrderY.has(hexLower(y))) throw new Error("Ed25519 public key has a small order");
}

function encodeBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let leadingZeroCount = 0;
  while (leadingZeroCount < bytes.length && bytes[leadingZeroCount] === 0) leadingZeroCount += 1;
  if (leadingZeroCount === bytes.length) return base58Alphabet[0].repeat(leadingZeroCount);
  const digits = [0];
  for (let byteIndex = leadingZeroCount; byteIndex < bytes.length; byteIndex += 1) {
    let carry = bytes[byteIndex];
    for (let index = 0; index < digits.length; index += 1) {
      const value = digits[index] * 256 + carry;
      digits[index] = value % 58;
      carry = Math.floor(value / 58);
    }
    while (carry > 0) { digits.push(carry % 58); carry = Math.floor(carry / 58); }
  }
  return base58Alphabet[0].repeat(leadingZeroCount) + digits.reverse().map(digit => base58Alphabet[digit]).join("");
}

function decodeBase58(value: string): Uint8Array {
  if (!value) return new Uint8Array();
  let leadingZeroCount = 0;
  while (leadingZeroCount < value.length && value[leadingZeroCount] === base58Alphabet[0]) leadingZeroCount += 1;
  if (leadingZeroCount === value.length) return new Uint8Array(leadingZeroCount);
  const bytes = [0];
  for (let charIndex = leadingZeroCount; charIndex < value.length; charIndex += 1) {
    const digit = base58Alphabet.indexOf(value[charIndex]);
    if (digit < 0) throw new Error("Invalid base58btc character");
    let carry = digit;
    for (let index = 0; index < bytes.length; index += 1) {
      const next = bytes[index] * 58 + carry;
      bytes[index] = next & 0xff;
      carry = next >> 8;
    }
    while (carry > 0) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  return new Uint8Array([...new Uint8Array(leadingZeroCount), ...bytes.reverse()]);
}
