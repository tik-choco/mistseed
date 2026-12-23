import { assertAchievementApp, assertAchievementId, isObject, parseAchievementRecord, ACHIEVEMENTS_MAX_COUNT, type AchievementRecordV1 } from "./record.js";

/** One localStorage key per app: this prefix followed by the app name. */
export const ACHIEVEMENTS_KEY_PREFIX = "tc-shared-achievements-v1:";
/** Play time is saved this often while the page is visible, and whenever it is hidden or closed. */
export const PLAY_TIME_SAVE_INTERVAL_MS = 15_000;
/** One step never adds more than this, so a suspended device does not count as play. */
export const PLAY_TIME_MAX_STEP_MS = 60_000;

export type AchievementStorage = Pick<Storage, "getItem" | "setItem">;
export interface AchievementStoreOptions {
  app: string;
  /** Defaults to localStorage. */
  storage?: AchievementStorage;
}
/** "not-saved": storage is unavailable or full, holds a newer format, or already has 500 achievements. */
export type UnlockResult = "unlocked" | "already-unlocked" | "not-saved";

export interface AchievementStore {
  /** The app's current record, including play time not yet saved. Empty if nothing is stored. */
  read(): AchievementRecordV1;
  /** Records an achievement once; the first unlock time is kept. Throws TypeError for a malformed ID. */
  unlock(id: string): UnlockResult;
  /**
   * Counts play time while the page is visible, until the returned function is called.
   * Overlapping calls on one store count once. Does nothing without a document.
   */
  trackPlayTime(options?: { document?: Document }): () => void;
}

function localStorageOrNone(): Storage | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}

/** The stored record, "empty" for missing or damaged data, or "blocked" when it must not be overwritten. */
function load(storage: Pick<Storage, "getItem"> | undefined, app: string): AchievementRecordV1 | "empty" | "blocked" {
  let text: string | null;
  try {
    if (!storage) return "blocked";
    text = storage.getItem(ACHIEVEMENTS_KEY_PREFIX + app);
  } catch { return "blocked"; }
  if (text === null) return "empty";
  let value: unknown;
  try { value = JSON.parse(text); } catch { return "empty"; }
  const record = parseAchievementRecord(value);
  if (record) return record.app === app ? record : "empty";
  // Written by a later mistseed: leave it alone.
  return isObject(value) && typeof value.v === "number" && value.v > 1 ? "blocked" : "empty";
}

/** Every app's stored record on this origin, sorted by app name. Unreadable records are skipped. */
export function listAchievementRecords(storage: Pick<Storage, "getItem" | "key" | "length"> | undefined = localStorageOrNone()): AchievementRecordV1[] {
  const records: AchievementRecordV1[] = [];
  try {
    for (let i = 0; storage && i < storage.length; i++) {
      const key = storage.key(i);
      if (!key?.startsWith(ACHIEVEMENTS_KEY_PREFIX)) continue;
      const app = key.slice(ACHIEVEMENTS_KEY_PREFIX.length);
      const record = load(storage, app);
      if (typeof record !== "string") records.push(record);
    }
  } catch { /* storage became unavailable */ }
  return records.sort((a, b) => (a.app < b.app ? -1 : 1));
}

/** Opens one app's record. Open it once per page and share it: two stores tracking in one page count twice. */
export function openAchievements({ app, storage = localStorageOrNone() }: AchievementStoreOptions): AchievementStore {
  assertAchievementApp(app);
  /** Visible time not saved yet. Kept across failed writes. */
  let pendingMs = 0;
  /** performance.now() up to which time was counted; undefined while hidden or not tracking. */
  let countedTo: number | undefined;
  let trackers = 0;
  let detach: (() => void) | undefined;

  const empty = (): AchievementRecordV1 => ({ v: 1, app, playMs: 0, updatedAt: 0, achievements: [] });

  function collect(): void {
    if (countedTo === undefined) return;
    const now = performance.now();
    pendingMs += Math.min(Math.max(now - countedTo, 0), PLAY_TIME_MAX_STEP_MS);
    countedTo = now;
  }

  function withPending(record: AchievementRecordV1): AchievementRecordV1 {
    const ms = Math.floor(pendingMs);
    return ms > 0 ? { ...record, playMs: Math.min(record.playMs + ms, Number.MAX_SAFE_INTEGER), updatedAt: Date.now() } : record;
  }

  /** Reads, changes and writes without awaiting, so other tabs' additions are kept. */
  function save(record: AchievementRecordV1): boolean {
    try { storage!.setItem(ACHIEVEMENTS_KEY_PREFIX + app, JSON.stringify(withPending(record))); }
    catch { return false; }
    pendingMs -= Math.floor(pendingMs);
    return true;
  }

  function savePlayTime(): void {
    collect();
    if (pendingMs < 1) return;
    const stored = load(storage, app);
    if (stored !== "blocked") save(stored === "empty" ? empty() : stored);
  }

  function attach(doc: Document): () => void {
    const view = doc.defaultView;
    let timer: ReturnType<typeof setInterval> | undefined;
    const pause = () => {
      clearInterval(timer);
      timer = undefined;
      savePlayTime();
      countedTo = undefined;
    };
    const update = () => {
      if (doc.visibilityState !== "visible") { pause(); return; }
      if (timer !== undefined) return;
      countedTo = performance.now();
      timer = setInterval(savePlayTime, PLAY_TIME_SAVE_INTERVAL_MS);
    };
    doc.addEventListener("visibilitychange", update);
    // pagehide also covers navigation; pageshow resumes a page restored from the back/forward cache.
    view?.addEventListener("pagehide", pause);
    view?.addEventListener("pageshow", update);
    update();
    return () => {
      doc.removeEventListener("visibilitychange", update);
      view?.removeEventListener("pagehide", pause);
      view?.removeEventListener("pageshow", update);
      pause();
    };
  }

  return {
    read() {
      collect();
      const stored = load(storage, app);
      return withPending(typeof stored === "string" ? empty() : stored);
    },
    unlock(id) {
      assertAchievementId(id);
      const stored = load(storage, app);
      if (stored === "blocked") return "not-saved";
      const record = stored === "empty" ? empty() : stored;
      if (record.achievements.some(a => a.id === id)) return "already-unlocked";
      if (record.achievements.length >= ACHIEVEMENTS_MAX_COUNT) return "not-saved";
      const now = Date.now();
      return save({ ...record, updatedAt: now, achievements: [...record.achievements, { id, unlockedAt: now }] }) ? "unlocked" : "not-saved";
    },
    trackPlayTime({ document: doc = globalThis.document } = {}) {
      if (!doc) return () => {};
      if (trackers++ === 0) detach = attach(doc);
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        if (--trackers === 0) { detach?.(); detach = undefined; }
      };
    },
  };
}
