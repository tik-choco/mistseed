import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACHIEVEMENTS_KEY_PREFIX, ACHIEVEMENTS_MAX_COUNT, ACHIEVEMENTS_TYPE, listAchievementRecords, openAchievements,
  parseAchievementRecord, PLAY_TIME_MAX_STEP_MS, PLAY_TIME_SAVE_INTERVAL_MS, signAchievements, verifyAchievements,
  type AchievementRecordV1,
} from "../achievements/index.js";
import { signEnvelope, type JsonObject } from "../envelope/index.js";
import { issueGrant, StateStore } from "../auth/index.js";
import { createDidIdentity } from "../identity/index.js";
import { memoryStorage } from "./fixtures.js";

const T0 = Date.UTC(2026, 0, 1);
const keyOf = (app: string) => ACHIEVEMENTS_KEY_PREFIX + app;
const stored = (storage: Storage, app = "game") => JSON.parse(storage.getItem(keyOf(app))!) as AchievementRecordV1;

function fakePage(visibilityState: DocumentVisibilityState = "visible") {
  const view = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState, defaultView: view });
  return {
    document: doc as unknown as Document,
    show(state: DocumentVisibilityState) { doc.visibilityState = state; doc.dispatchEvent(new Event("visibilitychange")); },
    fire(type: "pagehide" | "pageshow") { view.dispatchEvent(new Event(type)); },
  };
}

describe("achievement storage", () => {
  beforeEach(() => { vi.useFakeTimers({ now: T0 }); });
  afterEach(() => { vi.useRealTimers(); });

  it("stores unlocks once per app and reads them back", () => {
    const storage = memoryStorage();
    const store = openAchievements({ app: "game", storage });
    expect(store.read()).toEqual({ v: 1, app: "game", playMs: 0, updatedAt: 0, achievements: [] });
    expect(storage.length).toBe(0);
    expect(store.unlock("first-win")).toBe("unlocked");
    vi.setSystemTime(T0 + 5);
    expect(store.unlock("first-win")).toBe("already-unlocked");
    expect(openAchievements({ app: "game", storage }).read()).toEqual({
      v: 1, app: "game", playMs: 0, updatedAt: T0, achievements: [{ id: "first-win", unlockedAt: T0 }],
    });
    openAchievements({ app: "another", storage }).unlock("first-win");
    storage.setItem("unrelated", "x");
    storage.setItem(keyOf("broken"), "{");
    storage.setItem(keyOf("copied"), storage.getItem(keyOf("game"))!);
    expect(listAchievementRecords(storage).map(r => r.app)).toEqual(["another", "game"]);
  });

  it("rejects malformed names and limits the count", () => {
    const storage = memoryStorage();
    for (const app of ["", "a:b", "-a", "a".repeat(65)]) expect(() => openAchievements({ app, storage })).toThrow(TypeError);
    const store = openAchievements({ app: "game", storage });
    for (const id of ["", "a b", "a\n", "実績", "a".repeat(65)]) expect(() => store.unlock(id)).toThrow(TypeError);
    for (let i = 0; i < ACHIEVEMENTS_MAX_COUNT; i++) expect(store.unlock(`a${i}`)).toBe("unlocked");
    expect(store.unlock("one-more")).toBe("not-saved");
    expect(store.unlock("a0")).toBe("already-unlocked");
  });

  it("replaces damaged data but never a newer format, and survives missing storage", () => {
    const storage = memoryStorage();
    const store = openAchievements({ app: "game", storage });
    storage.setItem(keyOf("game"), "{");
    expect(store.unlock("a")).toBe("unlocked");
    const newer = JSON.stringify({ v: 2, app: "game" });
    storage.setItem(keyOf("game"), newer);
    expect(store.unlock("b")).toBe("not-saved");
    expect(storage.getItem(keyOf("game"))).toBe(newer);
    const denied = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
    expect(openAchievements({ app: "game", storage: denied }).unlock("a")).toBe("not-saved");
    expect(openAchievements({ app: "game" }).read().achievements).toEqual([]);
  });
});

describe("play time", () => {
  beforeEach(() => { vi.useFakeTimers({ now: T0 }); });
  afterEach(() => { vi.useRealTimers(); });

  it("counts only while the page is visible", () => {
    const storage = memoryStorage(), page = fakePage("hidden");
    const store = openAchievements({ app: "game", storage });
    const stop = store.trackPlayTime({ document: page.document });
    vi.advanceTimersByTime(100_000);
    expect(store.read().playMs).toBe(0);
    page.show("visible");
    vi.advanceTimersByTime(PLAY_TIME_SAVE_INTERVAL_MS + 2_000);
    expect(stored(storage).playMs).toBe(PLAY_TIME_SAVE_INTERVAL_MS);
    expect(store.read().playMs).toBe(PLAY_TIME_SAVE_INTERVAL_MS + 2_000);
    page.show("hidden");
    expect(stored(storage).playMs).toBe(PLAY_TIME_SAVE_INTERVAL_MS + 2_000);
    vi.advanceTimersByTime(100_000);
    page.show("visible");
    vi.advanceTimersByTime(1_000);
    stop();
    vi.advanceTimersByTime(100_000);
    page.show("hidden"); page.show("visible");
    vi.advanceTimersByTime(100_000);
    expect(stored(storage).playMs).toBe(PLAY_TIME_SAVE_INTERVAL_MS + 3_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("saves on pagehide and resumes on pageshow", () => {
    const storage = memoryStorage(), page = fakePage();
    openAchievements({ app: "game", storage }).trackPlayTime({ document: page.document });
    vi.advanceTimersByTime(3_000);
    page.fire("pagehide");
    expect(stored(storage).playMs).toBe(3_000);
    vi.advanceTimersByTime(50_000);
    page.fire("pageshow");
    vi.advanceTimersByTime(1_000);
    page.fire("pagehide");
    expect(stored(storage).playMs).toBe(4_000);
  });

  it("counts overlapping trackers once and ignores a suspended device", () => {
    const storage = memoryStorage(), page = fakePage();
    const store = openAchievements({ app: "game", storage });
    const first = store.trackPlayTime({ document: page.document }), second = store.trackPlayTime({ document: page.document });
    vi.advanceTimersByTime(1_000);
    first(); first();
    vi.advanceTimersByTime(1_000);
    expect(store.read().playMs).toBe(2_000);
    // The clock jumps without any timer firing, as after a sleep.
    const now = performance.now();
    const clock = vi.spyOn(performance, "now").mockReturnValue(now + 8 * 3_600_000);
    second();
    clock.mockRestore();
    expect(stored(storage).playMs).toBe(2_000 + PLAY_TIME_MAX_STEP_MS);
  });

  it("adds to what other tabs saved and retries failed writes", () => {
    const storage = memoryStorage(), page = fakePage();
    const a = openAchievements({ app: "game", storage }), b = openAchievements({ app: "game", storage });
    const stop = a.trackPlayTime({ document: page.document });
    vi.advanceTimersByTime(1_000);
    b.unlock("from-b");
    const write = vi.spyOn(storage, "setItem").mockImplementation(() => { throw new Error("quota"); });
    vi.advanceTimersByTime(PLAY_TIME_SAVE_INTERVAL_MS);
    expect(stored(storage).playMs).toBe(0);
    write.mockRestore();
    stop();
    expect(stored(storage)).toMatchObject({ playMs: PLAY_TIME_SAVE_INTERVAL_MS + 1_000, achievements: [{ id: "from-b" }] });
  });

  it("does nothing without a document", () => {
    const storage = memoryStorage();
    openAchievements({ app: "game", storage }).trackPlayTime()();
    expect(storage.length).toBe(0);
  });
});

describe("signed achievements", () => {
  const record: AchievementRecordV1 = { v: 1, app: "game", playMs: 1234, updatedAt: T0, achievements: [{ id: "first-win", unlockedAt: T0 }] };

  it("signs with the person's DID and verifies", async () => {
    const me = await createDidIdentity();
    const envelope = await signAchievements(me, record, { now: T0 });
    expect(envelope).toMatchObject({ type: ACHIEVEMENTS_TYPE, personId: me.did, recordId: `${me.did}:game`, ts: T0, body: record });
    expect(await verifyAchievements(JSON.stringify(envelope))).toMatchObject({ ok: true, person: me.did, delegated: false, record });
  });

  it("signs for the person who granted it, at the maximum size", async () => {
    const root = await createDidIdentity(), leaf = await createDidIdentity();
    const grant = await issueGrant(root, { aud: leaf.did, rel: "device", use: "profile", res: "*" });
    const full: AchievementRecordV1 = {
      v: 1, app: "a".repeat(64), playMs: Number.MAX_SAFE_INTEGER, updatedAt: Number.MAX_SAFE_INTEGER,
      achievements: Array.from({ length: ACHIEVEMENTS_MAX_COUNT }, (_, i) => ({ id: `${i}`.padEnd(64, "x"), unlockedAt: Number.MAX_SAFE_INTEGER })),
    };
    const raw = JSON.stringify(await signAchievements(leaf, full, { grant }));
    expect(await verifyAchievements(raw)).toEqual({ ok: false, reason: "grant" });
    expect(await verifyAchievements(raw, { grants: { store: new StateStore() } })).toMatchObject({ ok: true, person: root.did, leaf: leaf.did, delegated: true, record: full });
  });

  it("rejects tampering, other types, foreign record IDs and invalid bodies", async () => {
    const me = await createDidIdentity(), other = await createDidIdentity();
    const envelope = await signAchievements(me, record);
    expect(await verifyAchievements(JSON.stringify({ ...envelope, body: { ...record, playMs: 9_999 } }))).toEqual({ ok: false, reason: "signature" });
    expect(await verifyAchievements("nope")).toMatchObject({ ok: false });
    const sign = async (change: { type?: string; collection?: string; recordId?: string; op?: "put" | "delete"; body?: JsonObject }) =>
      verifyAchievements(JSON.stringify(await signEnvelope(me, {
        kind: "record", type: ACHIEVEMENTS_TYPE, collection: ACHIEVEMENTS_TYPE, recordId: `${me.did}:game`, rev: 1, op: "put",
        body: record as unknown as JsonObject, ...change,
      })));
    expect(await sign({})).toMatchObject({ ok: true });
    expect(await sign({ type: "tc:profile" })).toEqual({ ok: false, reason: "type" });
    expect(await sign({ body: { ...record, playMs: -1 } as unknown as JsonObject })).toEqual({ ok: false, reason: "achievements-body" });
    for (const change of [{ recordId: `${other.did}:game` }, { recordId: `${me.did}:another` }, { collection: "x:y" }, { op: "delete" as const }]) {
      expect(await sign(change)).toEqual({ ok: false, reason: "achievements-authorisation" });
    }
    await expect(signAchievements(me, { ...record, playMs: 0.5 })).rejects.toThrow(TypeError);
  });

  it("parses strictly and drops unknown fields", () => {
    expect(parseAchievementRecord({ ...record, extra: true })).toEqual(record);
    for (const change of [{ v: 2 }, { app: "a:b" }, { playMs: "1" }, { updatedAt: -1 }, { achievements: {} },
      { achievements: [...record.achievements, ...record.achievements] }, { achievements: [{ id: "a" }] }]) {
      expect(parseAchievementRecord({ ...record, ...change })).toBeUndefined();
    }
  });
});
