import ts from "typescript";
import { didKeyFromEd25519PublicKey, didSignerFromCryptoKey, type DidSigner } from "../identity/didKey.js";
import { base64ToBytes, fromBase64Url } from "../identity/bytes.js";

/** Synced from protocol by scripts/sync-vectors.mjs. (ts.sys instead of node:fs: this repo has no @types/node.) */
export function loadVectors<T>(name: string): T {
  const text = ts.sys.readFile(ts.sys.resolvePath(`src/__tests__/vectors/${name}`), "utf8");
  if (text === undefined) throw new Error(`Missing ${name}; run npm run sync-vectors`);
  return JSON.parse(text) as T;
}

/** The vectors' dummy keys: one byte repeated 32 times as the Ed25519 seed. */
export async function dummySigner(byte: number): Promise<DidSigner> {
  const pkcs8 = new Uint8Array([0x30, 0x2e, 2, 1, 0, 0x30, 5, 6, 3, 0x2b, 0x65, 0x70, 4, 0x22, 4, 0x20, ...new Uint8Array(32).fill(byte)]);
  const key = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"]);
  const { x } = await crypto.subtle.exportKey("jwk", key);
  return didSignerFromCryptoKey(didKeyFromEd25519PublicKey(base64ToBytes(fromBase64Url(x!))), key);
}
