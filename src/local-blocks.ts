// Reads and deletes files that mistlib stored on this origin, on this device only. mistlib itself has no such call.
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

export async function deleteLocalFile(cid: string): Promise<void> {
  const dir = await openBlocks(), chunk = dir && await findChunk(dir, cid);
  if (!dir || !chunk) return;
  // The chunk first: without it the manifest gives nothing away.
  for (const name of [chunk, cid]) await found(dir.removeEntry(name));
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
  const text = (value: string) => {
    const utf8 = new TextEncoder().encode(value);
    return [...utf8.length < 24 ? [0x60 + utf8.length] : [0x78, utf8.length], ...utf8];
  };
  const { length } = bytes;
  const size = length < 24 ? [length] : length < 0x100 ? [0x18, length] : length < 0x10000 ? [0x19, length >> 8, length & 255]
    : [0x1a, length >>> 24, length >> 16 & 255, length >> 8 & 255, length & 255];
  // The manifest in CBOR: { name, size, chunks: [chunk] }
  return cidOf(new Uint8Array([0xa3, ...text("name"), ...text(name), ...text("size"), ...size, ...text("chunks"), 0x81, ...text(await cidOf(bytes, RAW))]), DAG_CBOR);
}
