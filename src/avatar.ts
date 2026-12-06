import { ensureNode, networkEnabled } from "./node.js";
import { AVATAR_FETCH_TIMEOUT_MS, avatarRefCid, withTimeout } from "./avatar/index.js";

export * from "./avatar/index.js";
export * from "./avatar/vrm-meta.js";
export * from "./avatar/vrm-usage.js";

export interface AvatarPublishOptions { pin?: boolean; fromVault?: boolean }
export interface AvatarSourceOptions {
  fetch?: (cid: string) => Promise<Uint8Array>;
  store?: (name: string, bytes: Uint8Array, pin: boolean, fromVault: boolean) => Promise<string>;
  pin?: (cid: string, on: boolean) => Promise<void>;
  offlineGet?: (cid: string) => Promise<Uint8Array | null | undefined>;
  offlinePin?: (cid: string, on: boolean) => Promise<void>;
  networkEnabled?: () => boolean;
  /** Transfer cache byte limit, including the entire backing buffers of cached views. */
  cacheBytes?: number;
  maxEntries?: number;
  timeoutMs?: number;
}

export interface AvatarSource {
  /** Shared, read-only transfer bytes. Copy before mutating or transferring ownership. */
  get(cid: string): Promise<Uint8Array>;
  publish(name: string, bytes: Uint8Array, options?: AvatarPublishOptions): Promise<string>;
  retain(cid: string): Promise<void>;
  release(cid: string): Promise<void>;
  /** Drops completed cache entries; does not cancel transfers or pin changes. */
  clear(): void;
}

const cacheBudget = () => (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches ? 32 : 48) * 1024 * 1024;
const unavailable = () => new Error("Content is not available on this device");

async function defaultFetch(cid: string): Promise<Uint8Array> {
  await ensureNode();
  const { storage_get } = await import("@tik-choco/mistlib-web");
  if (!networkEnabled()) throw unavailable();
  return storage_get(cid);
}

async function defaultStore(name: string, bytes: Uint8Array, pin: boolean, fromVault: boolean): Promise<string> {
  await ensureNode();
  const storage = await import("@tik-choco/mistlib-web");
  if (!networkEnabled()) throw unavailable();
  if (fromVault) return pin ? storage.storage_add_pinned_owned(name, bytes) : storage.storage_add_owned(name, bytes);
  return pin ? storage.storage_add_pinned(name, bytes) : storage.storage_add(name, bytes);
}

async function defaultPin(cid: string, on: boolean): Promise<void> {
  await ensureNode();
  const { storage_pin, storage_unpin } = await import("@tik-choco/mistlib-web");
  if (networkEnabled()) await (on ? storage_pin(cid) : storage_unpin(cid));
}

/** Instance-local LRU transfer cache and per-CID operation queues. No I/O until used. */
export function createAvatarSource({
  fetch = defaultFetch, store = defaultStore, pin = defaultPin, offlineGet, offlinePin,
  networkEnabled: online = networkEnabled, cacheBytes, maxEntries = 64, timeoutMs = AVATAR_FETCH_TIMEOUT_MS,
}: AvatarSourceOptions = {}): AvatarSource {
  const cache = new Map<string, Uint8Array>();
  let cachedBytes = 0;
  const inFlight = new Map<string, Promise<Uint8Array>>();
  const pinChanges = new Map<string, Promise<void>>();

  function remember(key: string, bytes: Uint8Array): void {
    const budget = cacheBytes ?? cacheBudget(), size = bytes.buffer.byteLength;
    if (size > budget || maxEntries < 1) return;
    const existing = cache.get(key);
    if (existing) {
      cache.delete(key);
      cachedBytes -= existing.buffer.byteLength;
    }
    cache.set(key, bytes);
    cachedBytes += size;
    for (const [oldestKey, oldest] of cache) {
      if (cachedBytes <= budget && cache.size <= maxEntries) break;
      cache.delete(oldestKey);
      cachedBytes -= oldest.buffer.byteLength;
    }
  }

  async function get(cid: string): Promise<Uint8Array> {
    const key = avatarRefCid(cid), hit = cache.get(key);
    if (hit) {
      cache.delete(key); cache.set(key, hit);
      return hit;
    }
    let pending = inFlight.get(key);
    if (!pending) {
      pending = (async () => {
        if (online()) return fetch(key);
        const local = await offlineGet?.(key);
        if (local) return local;
        throw unavailable();
      })().then(bytes => {
        remember(key, bytes);
        return bytes;
      }).finally(() => { inFlight.delete(key); });
      inFlight.set(key, pending);
    }
    return withTimeout(pending, timeoutMs);
  }

  async function publish(name: string, bytes: Uint8Array, { pin = false, fromVault = false }: AvatarPublishOptions = {}): Promise<string> {
    const cid = await store(name, bytes, pin, fromVault);
    // A vault store may take ownership of the buffer, leaving it detached.
    if (!fromVault) remember(avatarRefCid(cid), bytes);
    return cid;
  }

  function changePin(cid: string, on: boolean): Promise<void> {
    const key = avatarRefCid(cid);
    const previous = pinChanges.get(key) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(async () => {
      if (online()) await pin(key, on);
      else if (offlinePin) await offlinePin(key, on);
      else throw unavailable();
    });
    pinChanges.set(key, task);
    const cleanup = () => { if (pinChanges.get(key) === task) pinChanges.delete(key); };
    void task.then(cleanup, cleanup);
    // A timed-out caller cannot allow the next pin change to overtake this one.
    return withTimeout(task, timeoutMs);
  }

  return {
    get, publish,
    retain: cid => changePin(cid, true),
    release: cid => changePin(cid, false),
    clear() { cache.clear(); cachedBytes = 0; },
  };
}
