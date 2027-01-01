// Page for run.mjs: makes up a shared identity record with other data of the origin, and reads back what is there.
import { storage_add, storage_add_pinned, storage_get, storage_kv_set } from "@tik-choco/mistlib-web";
import { createDidIdentity, SHARED_IDENTITY_CID_KEY } from "../../src/identity.js";
import { OLD_CIDS_KEY } from "../../src/identity-storage.js";
import { configureNode, ensureNode } from "../../src/node.js";

configureNode({ app: "fake-app" });
const bytes = (text: string) => new TextEncoder().encode(text);
const sha256 = async (data: BufferSource) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map(byte => byte.toString(16).padStart(2, "0")).join("");
const openDatabase = () => new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open("fake-app");
  request.onupgradeneeded = () => { request.result.createObjectStore("files"); };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
async function putFile(value: unknown) {
  const db = await openDatabase(), tx = db.transaction("files", "readwrite");
  tx.objectStore("files").put(value, "file");
  await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
  db.close();
}

const checkPage = {
  /** `kind` says what else needs the record's blocks. Every origin also has a file, an entry and a database of its own. */
  async seed(kind: string) {
    await ensureNode();
    const identity = await createDidIdentity(), record = JSON.stringify(identity);
    const root = kind === "own-pin" ? await storage_add_pinned("did-identity.json", bytes(record)) : await storage_add("tc-shared", bytes(record));
    localStorage.setItem(SHARED_IDENTITY_CID_KEY, root);
    localStorage.setItem("fake-app-note", "made up");
    await storage_add_pinned("notes.txt", bytes("made up notes"));
    await storage_kv_set("fake-app-entry", bytes("made up entry"));
    let file = "";
    const reference = JSON.stringify({ files: [{ name: "saved", cid: root }] });
    if (kind === "copy") await storage_add("did-identity.json", bytes(record));
    if (kind === "file") file = await storage_add("my-backup.json", bytes(record));
    if (kind.startsWith("listed")) localStorage.setItem(OLD_CIDS_KEY, root);
    if (kind === "pin" || kind === "listed-pin") file = await storage_add_pinned("did-identity.json", bytes(record));
    if (kind === "localStorage") localStorage.setItem("fake-app-files", reference);
    if (kind === "kv") await storage_kv_set("fake-app-files", bytes(reference));
    if (kind === "content") await storage_add("folder.json", bytes(reference));
    await putFile(kind === "indexedDB" ? JSON.parse(reference) : { files: [] });
    return { did: identity.did, record, root, file, recordBlocks: await this.recordBlocks(record) };
  },
  /** The blocks that hold the record or list its chunk. */
  async recordBlocks(record: string) {
    const { blocks } = await this.files(), chunk = Object.keys(blocks).find(name => blocks[name] === record);
    return chunk ? Object.keys(blocks).filter(name => name === chunk || name.startsWith("bafyrei") && blocks[name]!.includes(chunk)).sort() : [];
  },
  async files() {
    const read = async (path: string) => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(path, { create: true }), files: Record<string, string> = {};
      for await (const [name, handle] of (dir as unknown as { entries(): AsyncIterable<[string, FileSystemFileHandle]> }).entries()) files[name] = await (await handle.getFile()).text();
      return files;
    };
    return { blocks: await read("mistlib-blocks"), entries: await read("mistlib-meta") };
  },
  /** Everything stored on the origin, by place and name. */
  async snapshot() {
    const { blocks, entries } = await this.files(), all: Record<string, string> = {};
    for (const [place, files] of Object.entries({ blocks, entries, localStorage: { ...localStorage } })) {
      for (const [name, text] of Object.entries(files)) all[`${place}/${name}`] = await sha256(bytes(text));
    }
    const db = await openDatabase(), request = db.transaction("files").objectStore("files").get("file");
    await new Promise(resolve => { request.onsuccess = resolve; });
    all["indexedDB/fake-app"] = JSON.stringify(request.result);
    db.close();
    return all;
  },
  /** Reads a file as an app does. */
  async open(cid: string) {
    await ensureNode();
    const read = storage_get(cid).then(file => file && new TextDecoder().decode(file), () => undefined);
    return await Promise.race([read, new Promise<undefined>(resolve => setTimeout(resolve, 10_000))]) ?? null;
  },
  pointer: () => localStorage.getItem(SHARED_IDENTITY_CID_KEY),
};
declare global { interface Window { checkPage: typeof checkPage } }
window.checkPage = checkPage;
