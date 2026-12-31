// Reads and deletes files that mistlib stored on this origin, on this device only. mistlib itself has no such call.
import { OLD_CIDS_KEY, SHARED_IDENTITY_CID_KEY, storageKeys } from "./identity-storage.js";

const BLOCK_DIR = "mistlib-blocks";
const CID = /^baf[a-z2-7]{20,80}$/;
/** A CIDv1 of raw bytes with SHA-256, as a manifest lists its chunks. */
const CHUNK_CID = /bafkrei[a-z2-7]{52}/g;

/** Undefined only when there is no such entry. A failed read throws, so that nobody takes it for an empty store. */
async function found<T>(entry: Promise<T>): Promise<T | undefined> {
  try { return await entry; } catch (error) {
    if ((error as Error | undefined)?.name === "NotFoundError") return undefined;
    throw error;
  }
}
async function openBlocks(): Promise<FileSystemDirectoryHandle | undefined> {
  const storage = globalThis.navigator?.storage;
  return storage?.getDirectory && found((await storage.getDirectory()).getDirectoryHandle(BLOCK_DIR));
}
async function readBlock(dir: FileSystemDirectoryHandle, cid: string): Promise<Uint8Array | undefined> {
  const file = await found(dir.getFileHandle(cid));
  return file && new Uint8Array(await (await file.getFile()).arrayBuffer());
}
/** Only for small files: the only chunk that the manifest `cid` lists. */
async function findChunk(dir: FileSystemDirectoryHandle, cid: string): Promise<string | undefined> {
  const manifest = CID.test(cid) ? await readBlock(dir, cid) : undefined;
  const chunks = manifest && new TextDecoder("latin1").decode(manifest).match(CHUNK_CID);
  return chunks?.length === 1 ? chunks[0] : undefined;
}

/** The content of a stored file of one chunk. Undefined when a block of it is not on this device. */
export async function readLocalFile(cid: string): Promise<Uint8Array | undefined> {
  const dir = await openBlocks(), chunk = dir && await findChunk(dir, cid);
  return chunk ? readBlock(dir, chunk) : undefined;
}

/** The names under which the apps of the origin stored the shared identity record. */
const RECORD_NAMES = ["tc-shared", "did-identity.json"];
const META_DIR = "mistlib-meta";
/** mistlib's file for its key-value entry "pins". */
const PINS_FILE = "m_70696e73";
/** mistlib writes a chunk first, then its manifest and its pin, and the app its reference after that. */
const SETTLED_MS = 10_000;
const PARALLEL = 16, SLICE = 1 << 20, DATABASE_MS = 5_000;
const latin1 = (bytes: AllowSharedBufferSource) => new TextDecoder("latin1").decode(bytes);

async function forEachFile(dir: FileSystemDirectoryHandle, work: (name: string, file: File) => Promise<void>): Promise<void> {
  const names: string[] = [];
  for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name);
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    for (let name = names.pop(); name !== undefined; name = names.pop()) {
      const handle = await found(dir.getFileHandle(name)), file = handle && await found(handle.getFile());
      if (file) await work(name, file);
    }
  }));
}

/** Whether a text names one of `cids`. Looks for each half, since a CID may continue in the next chunk of a file. */
const mentionOf = (cids: string[]) => {
  const halves = cids.flatMap(cid => [cid.slice(0, 30), cid.slice(30)]);
  return (text: string) => halves.some(half => text.includes(half));
};
async function blobMentions(blob: Blob, mentions: (text: string) => boolean): Promise<boolean> {
  for (let at = 0; at < blob.size; at += SLICE) if (mentions(latin1(await blob.slice(at, at + SLICE).arrayBuffer()))) return true;
  return false;
}

/** Every manifest that lists the record's chunk, `root` last. Undefined when one of them is not a copy of the record. Throws while a copy may still be being stored. */
async function recordManifests(dir: FileSystemDirectoryHandle, root: string, chunk: string): Promise<string[] | undefined> {
  const heads = RECORD_NAMES.map(name => latin1(new Uint8Array([0xa3, ...cborText("name"), ...cborText(name)])));
  const bytes = await readBlock(dir, root), text = bytes && latin1(bytes), head = heads.find(head => text?.startsWith(head));
  if (!text || !head) return undefined;
  const copies = new Set(heads.map(other => other + text.slice(head.length))), mentions = mentionOf([chunk, root]), others: string[] = [];
  let foreign = false, recent = false;
  await forEachFile(dir, async (name, file) => {
    if (foreign || name === root || name.startsWith("bafkrei")) return;
    const content = latin1(await file.arrayBuffer());
    if (copies.has(content)) { if (Date.now() - file.lastModified >= SETTLED_MS) others.push(name); else recent = true; }
    else if (mentions(content)) foreign = true;
  });
  if (foreign) return undefined;
  if (recent) throw new Error("A copy of the record was stored just now");
  return [...others.sort(), root];
}

/** Whether localStorage, a pin or another key-value entry names one of `cids`. A pin of `root` itself does not count, nor with `released` the shared pointer to it. */
async function isReferenced(cids: string[], root: string, released: boolean): Promise<boolean> {
  const mentions = mentionOf(cids), storage = globalThis.localStorage;
  for (const key of storageKeys(storage)) {
    if (key === OLD_CIDS_KEY) continue;
    const value = storage.getItem(key) ?? "";
    if (released && key === SHARED_IDENTITY_CID_KEY && value.trim() === root) continue;
    if (mentions(key) || mentions(value)) return true;
  }
  // The caller has read the record from there, so a missing folder does not mean that there are no pins.
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(META_DIR);
  let referenced = false;
  // Not with storage_kv_get, which reports an entry that it cannot open as absent.
  await forEachFile(dir, async (name, file) => {
    if (referenced) return;
    if (name === PINS_FILE) {
      const pins = JSON.parse(await file.text()) as { v?: unknown; roots?: Record<string, unknown> } | null;
      if (pins?.v !== 1 || !pins.roots || typeof pins.roots !== "object") throw new Error("The pins cannot be read");
      // tc-storage pinned every record that it shared.
      delete pins.roots[root];
      if (mentions(JSON.stringify(pins))) referenced = true;
      return;
    }
    const key = name.replace(/^m_/, "").replace(/../g, hex => String.fromCharCode(parseInt(hex, 16)));
    if (mentions(key) || await blobMentions(file, mentions)) referenced = true;
  });
  return referenced;
}

async function databaseMentions(name: string, mentions: (text: string) => boolean): Promise<boolean> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name);
    let late = false;
    // Another page may hold up the opening for as long as it likes.
    const timer = setTimeout(() => { late = true; reject(new Error("A database could not be opened in time")); }, DATABASE_MS);
    // Deleted since it was listed: do not create it again.
    request.onupgradeneeded = () => request.transaction?.abort();
    request.onsuccess = () => { clearTimeout(timer); if (late) request.result.close(); else resolve(request.result); };
    request.onerror = () => { clearTimeout(timer); reject(request.error); };
  });
  db.onversionchange = () => db.close();
  const blobs: Blob[] = [];
  const search = (value: unknown, seen: Set<object>): boolean => {
    if (typeof value === "string") return mentions(value);
    if (typeof value !== "object" || value === null || seen.has(value)) return false;
    seen.add(value);
    if (value instanceof Blob) { blobs.push(value); return false; }
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return mentions(latin1(value as AllowSharedBufferSource));
    if (value instanceof Map || value instanceof Set) return [...value].some(entry => search(entry, seen));
    return Object.entries(value).some(([key, entry]) => mentions(key) || search(entry, seen));
  };
  try {
    for (const store of db.objectStoreNames) {
      if (await new Promise<boolean>((resolve, reject) => {
        const tx = db.transaction(store), request = tx.objectStore(store).openCursor();
        tx.onabort = () => reject(tx.error ?? new Error("A database could not be read"));
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const cursor = request.result;
          try {
            if (!cursor) resolve(false);
            else if (search(cursor.key, new Set()) || search(cursor.value, new Set())) resolve(true);
            else cursor.continue();
          } catch (error) { reject(error); }
        };
      })) return true;
    }
    for (const blob of blobs) if (await blobMentions(blob, mentions)) return true;
    return false;
  } finally { db.close(); }
}

/** Whether an IndexedDB database of the origin or the content of a stored file names one of `cids`. Reads all of them, the files last. */
async function isMentionedInContent(dir: FileSystemDirectoryHandle, cids: string[]): Promise<boolean> {
  const mentions = mentionOf(cids);
  if (globalThis.indexedDB) {
    for (const { name } of await indexedDB.databases()) {
      if (typeof name !== "string") throw new Error("An IndexedDB database name is missing");
      if (await databaseMentions(name, mentions)) return true;
    }
  }
  let mentioned = false;
  await forEachFile(dir, async (name, file) => {
    if (!mentioned && !cids.includes(name) && await blobMentions(file, mentions)) mentioned = true;
  });
  return mentioned;
}

/**
 * Deletes the blocks of the shared identity record `root`, which must have been copied to the key-value store.
 * Equal content has one chunk on the whole origin, whoever stored it, so everything is kept when anything else may need a block:
 * docs/shared-blocks.md has the conditions. False when the blocks were kept. Throws when that could not be checked.
 *
 * `release` is for a `root` that the shared pointer still names. It moves the pointer, and returns false when the pointer no longer names
 * `root`. It is called once the check has an answer, before anything is deleted, and not at all when the check throws.
 */
export async function deleteRecordBlocks(root: string, release?: () => boolean): Promise<boolean> {
  const dir = await openBlocks(), chunk = dir && await findChunk(dir, root);
  const released = () => !release || release();
  if (!dir || !chunk) return released();
  const unused = async () => {
    const manifests = await recordManifests(dir, root, chunk), cids = manifests && [chunk, ...manifests];
    return cids && !await isReferenced(cids, root, !!release) ? cids : undefined;
  };
  const cids = await unused();
  if (!cids || await isMentionedInContent(dir, cids)) { released(); return false; }
  // That took a while, and other apps take no lock when they store something.
  const now = await unused();
  if (!now) { released(); return false; }
  if (now.join() !== cids.join()) throw new Error("The copies of the record changed during the check");
  if (!released()) return false;
  // The chunk first: without it the manifests give nothing away. `root` last: it leads to the others when this is cut off.
  for (const name of cids) await found(dir.removeEntry(name));
  return true;
}

/** A short text (up to 255 bytes) in CBOR. */
function cborText(value: string): number[] {
  const utf8 = new TextEncoder().encode(value);
  return [...utf8.length < 24 ? [0x60 + utf8.length] : [0x78, utf8.length], ...utf8];
}
const RAW = 0x55, DAG_CBOR = 0x71;
async function cidOf(bytes: Uint8Array, codec: number): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  let text = "b", buffer = 0, bits = 0;
  // Padded with zero bits to a multiple of 5.
  for (const byte of [1, codec, 0x12, 32, ...new Uint8Array(digest), 0]) {
    buffer = (buffer << 8 | byte) & 0xfff; bits += 8;
    while (bits >= 5) { bits -= 5; text += "abcdefghijklmnopqrstuvwxyz234567"[buffer >> bits & 31]; }
  }
  return text.slice(0, 59);
}

/** The CID that mistlib's `storage_add(name, bytes)` returns for a file of one chunk (1 MiB) and a name of up to 23 bytes. */
export async function localFileCid(name: string, bytes: Uint8Array): Promise<string> {
  const { length } = bytes;
  const size = length < 24 ? [length] : length < 0x100 ? [0x18, length] : length < 0x10000 ? [0x19, length >> 8, length & 255]
    : [0x1a, length >>> 24, length >> 16 & 255, length >> 8 & 255, length & 255];
  // The manifest in CBOR: { name, size, chunks: [chunk] }
  return cidOf(new Uint8Array([0xa3, ...cborText("name"), ...cborText(name), ...cborText("size"), ...size, ...cborText("chunks"), 0x81, ...cborText(await cidOf(bytes, RAW))]), DAG_CBOR);
}
