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
  for (const name of [chunk, cid]) await dir.removeEntry(name);
}
