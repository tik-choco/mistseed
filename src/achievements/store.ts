import { randomHex } from "../auth/common.js";
import {
  addSafe, changeSharing, earliest, isDeviceId, latest, mergeAchievementSync, mergeDevicePlay, parseAchievementSync, parsePlaySharing, totalPlayHistory,
  type AchievementSyncV1, type DevicePlay, type PlayHistory, type PlaySharing,
} from "./history.js";
import { assertAchievementApp, assertAchievementId, isObject, isUint, parseAchievementRecord, ACHIEVEMENTS_MAX_COUNT, type AchievementRecordV1, type UnlockedAchievement } from "./record.js";

/** One localStorage key per app: this prefix followed by the app name. Holds what this device recorded. */
export const ACHIEVEMENTS_KEY_PREFIX = "tc-shared-achievements-v1:";
/** The same for the play count, the dates, the sharing choice and what other devices recorded. */
export const PLAY_HISTORY_KEY_PREFIX = "tc-shared-achievements-history-v1:";
/** Play time is saved this often while the page is visible, and whenever it is hidden or closed. */
export const PLAY_TIME_SAVE_INTERVAL_MS = 15_000;
/** One step never adds more than this, so a suspended device does not count as play. */
export const PLAY_TIME_MAX_STEP_MS = 60_000;
/** Playing again within this time of the last activity continues the session instead of starting another. */
export const PLAY_SESSION_GAP_MS = 5 * 60_000;
/** Subscribers hear of growing play time this often, so that a vault is not uploaded with every save. */
const PLAY_TIME_NOTIFY_MS = 5 * 60_000;

export type AchievementStorage = Pick<Storage, "getItem" | "setItem">;
export interface AchievementStoreOptions {
  app: string;
  /** Defaults to localStorage. */
  storage?: AchievementStorage;
  /** Defaults to PLAY_SESSION_GAP_MS. At least a minute, because activity is only saved every 15 seconds. */
  sessionGapMs?: number;
}
/** "not-saved": storage is unavailable or full, holds a newer format, or already has 500 achievements. */
export type UnlockResult = "unlocked" | "already-unlocked" | "not-saved";

export interface AchievementStore {
  readonly app: string;
  /**
   * The app's current record, including play time not yet saved and what was merged from other devices.
   * Empty if nothing is stored. Leaves out the play count and dates; see `history`.
   */
  read(): AchievementRecordV1;
  /** The totals of all merged devices, with play count and dates. Private: use `sharePlayHistory` to show it to others. */
  history(): PlayHistory;
  /** Records an achievement once; the first unlock time is kept. Throws TypeError for a malformed ID. */
  unlock(id: string): UnlockResult;
  /**
   * Counts play time and sessions while the page is visible, until the returned function is called.
   * Overlapping calls on one store count once. Does nothing without a document.
   */
  trackPlayTime(options?: { document?: Document }): () => void;
  /** Everything another device of the same person needs. Contains the whole history: never send it to anyone else. */
  snapshot(): AchievementSyncV1;
  /** Joins a snapshot of another device of the same person. Safe to repeat. False if it could not be saved. Throws TypeError if invalid. */
  merge(remote: AchievementSyncV1): boolean;
  /** What the person allows others to see. Nobody and nothing until they choose. */
  sharing(): PlaySharing;
  /** Saves the person's choice, which also applies on their other devices. False if it could not be saved. Throws TypeError if invalid. */
  setSharing(sharing: PlaySharing): boolean;
  /** Calls back when this page changed the record. Growing play time is reported at least every 5 minutes, and when it stops. */
  subscribe(cb: () => void): () => void;
}

function localStorageOrNone(): Storage | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}

type Reader = Pick<Storage, "getItem"> | undefined;

/** The parsed value under a key, "empty" for missing or damaged data, or "blocked" when it must not be overwritten. */
function loadKey<T extends { app: string }>(storage: Reader, prefix: string, app: string, parse: (value: unknown) => T | undefined): { value: T; raw: Record<string, unknown> } | "empty" | "blocked" {
  let text: string | null;
  try {
    if (!storage) return "blocked";
    text = storage.getItem(prefix + app);
  } catch { return "blocked"; }
  if (text === null) return "empty";
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return "empty"; }
  const value = parse(raw);
  if (value) return value.app === app ? { value, raw: raw as Record<string, unknown> } : "empty";
  // Written by a later mistseed: leave it alone.
  return isObject(raw) && typeof raw.v === "number" && raw.v > 1 ? "blocked" : "empty";
}

/** What a v1 record tells about the device that wrote it. It has no session count. */
const playOf = ({ playMs, updatedAt, achievements }: AchievementRecordV1): DevicePlay => ({
  playMs, playCount: 0,
  firstPlayedAt: updatedAt > 0 ? achievements.reduce((min, a) => Math.min(min, a.unlockedAt), updatedAt) : null,
  lastPlayedAt: updatedAt || null,
});
const NO_PLAY: DevicePlay = { playMs: 0, playCount: 0, firstPlayedAt: null, lastPlayedAt: null };

interface Local {
  record: AchievementRecordV1;
  /** Everything known here, with `record` already included as the part of `device`. */
  state: AchievementSyncV1;
  own: DevicePlay;
  device: string;
  /** False when `device` was just made up, or could not be read. */
  deviceSaved: boolean;
  /** Last activity by the clock of that moment. Unlike lastPlayedAt it may go back when the clock is corrected. */
  activeAt: number | null;
  empty: boolean;
  recordBlocked: boolean;
  historyBlocked: boolean;
}

/** Includes `record`, so that what an older mistseed added to it since the last save is not lost. */
function withRecord(state: AchievementSyncV1, device: string, record: AchievementRecordV1): AchievementSyncV1 {
  if (!record.updatedAt && !record.playMs && !record.achievements.length) return state;
  return mergeAchievementSync(state, { v: 1, app: state.app, devices: { [device]: playOf(record) }, achievements: record.achievements });
}

function loadLocal(storage: Reader, app: string, newDevice: () => string): Local {
  const v1 = loadKey(storage, ACHIEVEMENTS_KEY_PREFIX, app, parseAchievementRecord);
  const history = loadKey(storage, PLAY_HISTORY_KEY_PREFIX, app, parseAchievementSync);
  const record: AchievementRecordV1 = typeof v1 === "string" ? { v: 1, app, playMs: 0, updatedAt: 0, achievements: [] } : v1.value;
  // Also kept in the v1 record: under a new ID, the play time there would be added to the same time in the vault.
  const saved = [history, v1].map(x => typeof x === "string" ? undefined : x.raw.device).find(isDeviceId);
  const device = saved ?? newDevice();
  const state = withRecord(typeof history === "string" ? { v: 1, app, devices: {}, achievements: [] } : history.value, device, record);
  const activeAt = typeof history === "string" ? undefined : history.raw.activeAt;
  return {
    record, state, own: state.devices[device] ?? NO_PLAY, device, deviceSaved: saved !== undefined, activeAt: isUint(activeAt) ? activeAt : null,
    empty: typeof v1 === "string" && typeof history === "string", recordBlocked: v1 === "blocked", historyBlocked: history === "blocked",
  };
}

/** The totals in the v1 format. Its size limit cuts off the newest achievements beyond 500. */
function toRecord(state: AchievementSyncV1): AchievementRecordV1 {
  const { app, playMs, lastPlayedAt, achievements } = totalPlayHistory(state);
  return { v: 1, app, playMs, updatedAt: lastPlayedAt ?? 0, achievements: achievements.slice(0, ACHIEVEMENTS_MAX_COUNT) };
}

type ListableStorage = Pick<Storage, "getItem" | "key" | "length">;
function listStates(storage: ListableStorage | undefined): AchievementSyncV1[] {
  const apps = new Set<string>(), states: AchievementSyncV1[] = [];
  try {
    for (let i = 0; storage && i < storage.length; i++) {
      const key = storage.key(i), prefix = [ACHIEVEMENTS_KEY_PREFIX, PLAY_HISTORY_KEY_PREFIX].find(p => key?.startsWith(p));
      if (key && prefix) apps.add(key.slice(prefix.length));
    }
    for (const app of [...apps].sort()) {
      const local = loadLocal(storage, app, () => "0".repeat(32));
      if (!local.empty) states.push(local.state);
    }
  } catch { /* storage became unavailable */ }
  return states;
}

/** Every app's record on this origin, sorted by app name, with what was merged from other devices. Unreadable records are skipped. */
export function listAchievementRecords(storage: ListableStorage | undefined = localStorageOrNone()): AchievementRecordV1[] {
  return listStates(storage).map(toRecord);
}

/** Every app's play history on this origin, sorted by app name. For the person's own view: this does not ask `sharing()`. */
export function listPlayHistories(storage: ListableStorage | undefined = localStorageOrNone()): PlayHistory[] {
  return listStates(storage).map(totalPlayHistory);
}

/** Opens one app's record. Open it once per page and share it: two stores tracking in one page count time twice. */
export function openAchievements({ app, storage = localStorageOrNone(), sessionGapMs = PLAY_SESSION_GAP_MS }: AchievementStoreOptions): AchievementStore {
  assertAchievementApp(app);
  if (!Number.isFinite(sessionGapMs) || sessionGapMs < PLAY_TIME_MAX_STEP_MS) throw new RangeError("sessionGapMs must be at least a minute");
  /** Not saved yet. Kept across failed writes. */
  let pending = { ms: 0, count: 0, from: null as number | null, to: null as number | null };
  /** The last activity this page saw, for when the storage does not remember it. */
  let activeAt: number | null = null;
  /** performance.now() up to which time was counted; undefined while hidden or not tracking. */
  let countedTo: number | undefined;
  let trackers = 0;
  let detach: (() => void) | undefined;
  let notifiedAt = -Infinity;
  /** Whether play was saved that subscribers have not heard of. */
  let unreported = false;
  let madeUp: string | undefined;
  const listeners = new Set<() => void>();

  const loadNow = () => loadLocal(storage, app, () => madeUp ??= randomHex(16));

  function emit(): void {
    notifiedAt = performance.now();
    unreported = false;
    for (const cb of [...listeners]) try { cb(); } catch (error) { console.error("mistseed: achievement listener failed", error); }
  }

  function played(at: number): void {
    pending.from = earliest(pending.from, at);
    pending.to = latest(pending.to, at);
  }

  function collect(): void {
    if (countedTo === undefined) return;
    const now = performance.now(), step = Math.min(Math.max(now - countedTo, 0), PLAY_TIME_MAX_STEP_MS);
    countedTo = now;
    if (step > 0) { pending.ms += step; played(Date.now()); }
  }

  function withPending({ state, own, device }: Pick<Local, "state" | "own" | "device">): AchievementSyncV1 {
    const { ms, count, from, to } = pending;
    if (ms < 1 && from === null) return state;
    const play: DevicePlay = {
      playMs: addSafe(own.playMs, Math.floor(ms)), playCount: addSafe(own.playCount, count),
      firstPlayedAt: earliest(own.firstPlayedAt, from), lastPlayedAt: latest(own.lastPlayedAt, to),
    };
    return { ...state, devices: { ...state.devices, [device]: play } };
  }

  function write(prefix: string, value: object): boolean {
    try { storage!.setItem(prefix + app, JSON.stringify(value)); return true; } catch { return false; }
  }

  /** Reads, changes and writes without awaiting, so other tabs' additions are kept. */
  function save(local: Local, unlocked?: UnlockedAchievement): boolean {
    if (local.recordBlocked) return false;
    const ms = Math.floor(pending.ms);
    const record: AchievementRecordV1 = {
      // `own` is larger when this device's storage was set back and the vault returned its former count.
      v: 1, app, playMs: addSafe(local.own.playMs, ms), updatedAt: unlocked?.unlockedAt ?? pending.to ?? local.record.updatedAt,
      achievements: unlocked ? [...local.record.achievements, unlocked] : local.record.achievements,
    };
    // First, because the history can be completed from it later but not the other way around.
    if (!write(ACHIEVEMENTS_KEY_PREFIX, { ...record, device: local.device })) return false;
    pending.ms -= ms;
    if (local.historyBlocked) return true;
    const state = withRecord(local.state, local.device, record), own = state.devices[local.device] ?? NO_PLAY;
    const next = withPending({ state, own, device: local.device });
    if (writeHistory(local, next)) pending = { ms: pending.ms, count: 0, from: null, to: null };
    return true;
  }

  const writeHistory = (local: Local, state: AchievementSyncV1): boolean =>
    !local.historyBlocked && write(PLAY_HISTORY_KEY_PREFIX, { ...state, device: local.device, activeAt: local.activeAt });

  /** Saves the play until now. `visible` also starts a session if the last activity is too long ago. */
  function savePlay(visible: boolean): void {
    collect();
    const local = loadNow(), now = Date.now();
    let started = false;
    if (visible) {
      const recent = [local.activeAt, activeAt].some(at => at !== null && Math.abs(now - at) <= sessionGapMs);
      if (!recent || local.own.playCount + pending.count === 0) { pending.count++; started = true; }
      played(now);
    }
    activeAt = now;
    if (pending.ms >= 1 || pending.from !== null) { save({ ...local, activeAt }); unreported = true; }
    if (!unreported) return;
    if (started || !visible || performance.now() - notifiedAt >= PLAY_TIME_NOTIFY_MS) emit();
  }

  function attach(doc: Document): () => void {
    const view = doc.defaultView;
    let timer: ReturnType<typeof setInterval> | undefined;
    const pause = () => {
      if (timer === undefined) return;
      clearInterval(timer);
      timer = undefined;
      savePlay(false);
      countedTo = undefined;
    };
    const update = () => {
      if (doc.visibilityState !== "visible") { pause(); return; }
      if (timer !== undefined) return;
      countedTo = performance.now();
      savePlay(true);
      timer = setInterval(() => savePlay(true), PLAY_TIME_SAVE_INTERVAL_MS);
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

  const current = () => { collect(); return withPending(loadNow()); };
  const parsed = (remote: AchievementSyncV1): AchievementSyncV1 => {
    const state = parseAchievementSync(remote);
    if (state?.app !== app) throw new TypeError("Invalid achievement snapshot for this app");
    return state;
  };

  return {
    app,
    read: () => toRecord(current()),
    history: () => totalPlayHistory(current()),
    unlock(id) {
      assertAchievementId(id);
      collect();
      const local = loadNow(), { achievements } = local.state;
      if (local.recordBlocked) return "not-saved";
      if (achievements.some(a => a.id === id)) return "already-unlocked";
      if (achievements.length >= ACHIEVEMENTS_MAX_COUNT) return "not-saved";
      if (!save(local, { id, unlockedAt: Date.now() })) return "not-saved";
      emit();
      return "unlocked";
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
    snapshot() {
      const local = loadNow();
      // Another ID on the next page would make others add this device's play twice, so it must be saved before it is told.
      if (local.deviceSaved || !local.state.devices[local.device] || writeHistory(local, local.state)) return local.state;
      const { [local.device]: _unsaved, ...devices } = local.state.devices;
      return { ...local.state, devices };
    },
    merge(remote) {
      const local = loadNow(), next = mergeAchievementSync(local.state, parsed(remote));
      if (JSON.stringify(next) === JSON.stringify(local.state)) return true;
      if (!writeHistory(local, next)) return false;
      emit();
      return true;
    },
    sharing() {
      const { to, fields } = loadNow().state.sharing ?? { to: "nobody", fields: [] };
      return { to, fields };
    },
    setSharing(sharing) {
      const choice = parsePlaySharing(sharing);
      if (!choice) throw new TypeError("Invalid sharing choice: expected { to: \"nobody\" | \"everyone\" | DIDs, fields }");
      const local = loadNow();
      if (!writeHistory(local, changeSharing(local.state, choice, Date.now()))) return false;
      emit();
      return true;
    },
    subscribe(cb) {
      const listener = () => cb();
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
