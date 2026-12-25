import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVault } from "@tik-choco/mistvault";
import { MemoryProvider } from "@tik-choco/mistvault/testing";
import {
  ACHIEVEMENTS_KEY_PREFIX, ACHIEVEMENTS_MAX_COUNT, achievementsVaultAdapter, listAchievementRecords, listPlayHistories, mergeAchievementSync,
  openAchievements, parseAchievementRecord, parseAchievementSync, PLAY_HISTORY_KEY_PREFIX, PLAY_SESSION_GAP_MS, sharePlayHistory,
  signAchievements, verifyPlayHistory, type AchievementRecordV1, type AchievementStore, type AchievementSyncV1,
} from "../achievements/index.js";
import { issueGrant, StateStore } from "../auth/index.js";
import { signEnvelope, type JsonObject } from "../envelope/index.js";
import { createDidIdentity } from "../identity/index.js";
import { memoryStorage } from "./fixtures.js";

const T0 = Date.UTC(2026, 0, 1), MIN = 60_000;
const V1 = ACHIEVEMENTS_KEY_PREFIX + "game", HISTORY = PLAY_HISTORY_KEY_PREFIX + "game";

function fakePage(visibilityState: DocumentVisibilityState = "visible") {
  const doc = Object.assign(new EventTarget(), { visibilityState, defaultView: new EventTarget() });
  return {
    document: doc as unknown as Document,
    show(state: DocumentVisibilityState) { doc.visibilityState = state; doc.dispatchEvent(new Event("visibilitychange")); },
    close() { doc.defaultView.dispatchEvent(new Event("pagehide")); },
  };
}
const open = (storage: Storage) => openAchievements({ app: "game", storage });
/** Opens a page, plays for `ms` and closes it. */
function play(storage: Storage, ms: number, store = open(storage)): AchievementStore {
  const page = fakePage();
  store.trackPlayTime({ document: page.document });
  vi.advanceTimersByTime(ms);
  page.close();
  return store;
}
function syncBoth(a: AchievementStore, b: AchievementStore): void {
  expect(b.merge(a.snapshot())).toBe(true);
  expect(a.merge(b.snapshot())).toBe(true);
}
const failWrites = (storage: Storage, prefix: string) => {
  const write = storage.setItem;
  return vi.spyOn(storage, "setItem").mockImplementation((key, value) => {
    if (key.startsWith(prefix)) throw new Error("quota");
    write(key, value);
  });
};

beforeEach(() => { vi.useFakeTimers({ now: T0 }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("play sessions", () => {
  it("counts a start, but not reloads, quick returns or further tabs", () => {
    const storage = memoryStorage();
    expect(open(storage).history()).toEqual({ app: "game", playMs: 0, playCount: 0, firstPlayedAt: null, lastPlayedAt: null, achievements: [] });
    play(storage, 1_000);
    for (let i = 0; i < 5; i++) play(storage, 1_000); // reloads
    vi.advanceTimersByTime(PLAY_SESSION_GAP_MS);
    const tab = fakePage(), store = open(storage);
    const stop = store.trackPlayTime({ document: tab.document });
    play(storage, 1_000); // a second tab
    vi.advanceTimersByTime(20 * MIN); // one long session
    tab.show("hidden"); vi.advanceTimersByTime(MIN); tab.show("visible");
    stop(); store.trackPlayTime({ document: tab.document })();
    expect(store.history().playCount).toBe(1);
    vi.advanceTimersByTime(PLAY_SESSION_GAP_MS + 1);
    expect(play(storage, 1_000).history()).toMatchObject({ playCount: 2, firstPlayedAt: T0, lastPlayedAt: Date.now() });
    vi.advanceTimersByTime(PLAY_SESSION_GAP_MS + 1);
    tab.show("hidden"); tab.show("visible"); // not tracked any more
    expect(store.history().playCount).toBe(2);
  });

  it("counts coming back to a hidden page after the gap, and nothing while hidden", () => {
    const storage = memoryStorage(), page = fakePage("hidden"), store = open(storage);
    store.trackPlayTime({ document: page.document });
    vi.advanceTimersByTime(60 * MIN);
    expect(storage.length).toBe(0);
    page.show("visible"); page.show("hidden");
    expect(store.history()).toMatchObject({ playCount: 1, playMs: 0, firstPlayedAt: T0 + 60 * MIN, lastPlayedAt: T0 + 60 * MIN });
    vi.advanceTimersByTime(60 * MIN);
    page.show("visible");
    expect(store.history()).toMatchObject({ playCount: 2, lastPlayedAt: T0 + 120 * MIN });
  });

  it("counts a new start although an achievement was unlocked before tracking", () => {
    const storage = memoryStorage();
    play(storage, 1_000);
    vi.advanceTimersByTime(60 * MIN);
    const store = open(storage);
    store.unlock("daily");
    expect(play(storage, 1_000, store).history().playCount).toBe(2);
  });

  it("counts once when a clock that was ahead is corrected", () => {
    const storage = memoryStorage();
    vi.setSystemTime(T0 + 365 * 24 * 60 * MIN);
    play(storage, 1_000);
    vi.setSystemTime(T0);
    for (let i = 0; i < 3; i++) play(storage, 1_000);
    expect(open(storage).history()).toMatchObject({ playCount: 2, firstPlayedAt: T0 });
  });

  it("keeps the count, dates and time while writing fails", () => {
    for (const prefix of ["tc-", PLAY_HISTORY_KEY_PREFIX, ACHIEVEMENTS_KEY_PREFIX]) {
      const storage = memoryStorage(), page = fakePage(), store = open(storage), start = Date.now();
      const fail = failWrites(storage, prefix);
      const stop = store.trackPlayTime({ document: page.document });
      vi.advanceTimersByTime(20 * MIN);
      const expected = { playCount: 1, playMs: 20 * MIN, firstPlayedAt: start, lastPlayedAt: Date.now() };
      expect(store.history(), prefix).toMatchObject(expected);
      fail.mockRestore();
      stop();
      expect(open(storage).history(), prefix).toMatchObject(expected);
    }
  });

  it("refuses a gap that activity cannot be told from", () => {
    expect(() => openAchievements({ app: "game", storage: memoryStorage(), sessionGapMs: 1_000 })).toThrow(RangeError);
  });
});

describe("older records", () => {
  const old: AchievementRecordV1 = { v: 1, app: "game", playMs: 5_000, updatedAt: T0 - 1_000, achievements: [{ id: "b", unlockedAt: T0 - 3_000 }, { id: "a", unlockedAt: T0 - 2_000 }] };
  /** What mistseed 0.4 does: reads and writes only the fields it knows. */
  const oldVersionPlays = (storage: Storage, ms: number) => {
    const record = parseAchievementRecord(JSON.parse(storage.getItem(V1)!))!;
    storage.setItem(V1, JSON.stringify({ ...record, playMs: record.playMs + ms, updatedAt: Date.now() }));
  };

  it("continues a v1 record without changing it by reading", () => {
    const storage = memoryStorage(), text = JSON.stringify(old);
    storage.setItem(V1, text);
    expect(open(storage).read()).toEqual(old);
    expect(open(storage).history()).toEqual({ app: "game", playMs: 5_000, playCount: 0, firstPlayedAt: T0 - 3_000, lastPlayedAt: T0 - 1_000, achievements: old.achievements });
    expect(listAchievementRecords(storage)).toEqual([old]);
    expect(storage.length).toBe(1);
    expect(storage.getItem(V1)).toBe(text);
    expect(play(storage, 1_000).history()).toMatchObject({ playMs: 6_000, playCount: 1, firstPlayedAt: T0 - 3_000 });
    expect(parseAchievementRecord(JSON.parse(storage.getItem(V1)!))).toMatchObject({ playMs: 6_000, achievements: old.achievements });
  });

  it("adds two old records once, however often they are synced", () => {
    const a = memoryStorage(), b = memoryStorage();
    a.setItem(V1, JSON.stringify(old));
    b.setItem(V1, JSON.stringify({ ...old, playMs: 300, updatedAt: T0 + 9, achievements: [{ id: "a", unlockedAt: T0 - 9_000 }] }));
    for (let i = 0; i < 3; i++) syncBoth(open(a), open(b)); // a new page every time
    for (const storage of [a, b]) {
      expect(open(storage).history()).toEqual({
        app: "game", playMs: 5_300, playCount: 0, firstPlayedAt: T0 - 9_000, lastPlayedAt: T0 + 9,
        achievements: [{ id: "a", unlockedAt: T0 - 9_000 }, { id: "b", unlockedAt: T0 - 3_000 }],
      });
    }
  });

  it("takes over what an older version records afterwards", () => {
    const a = memoryStorage(), b = memoryStorage();
    play(a, 1_000); play(b, 2_000);
    syncBoth(open(a), open(b));
    oldVersionPlays(a, 500);
    syncBoth(open(a), open(b));
    play(a, 1_000);
    syncBoth(open(a), open(b));
    expect(open(b).history()).toMatchObject({ playMs: 4_500, playCount: 2 });
  });

  it("keeps its device ID when either key is lost, so nothing is added twice", () => {
    for (const lost of [V1, HISTORY]) {
      const a = memoryStorage(), b = memoryStorage();
      play(a, 1_000); play(b, 2_000);
      syncBoth(open(a), open(b));
      a.setItem(lost, "{damaged");
      play(a, 0);
      syncBoth(open(a), open(b));
      play(a, 100);
      syncBoth(open(a), open(b));
      expect(open(a).history(), lost).toMatchObject({ playMs: 3_100, playCount: 2 });
      expect(open(b).history(), lost).toEqual(open(a).history());
    }
  });

  it("does not tell others about play under an ID that it could not save", () => {
    const storage = memoryStorage();
    storage.setItem(V1, JSON.stringify(old));
    const fail = failWrites(storage, "tc-");
    expect(open(storage).snapshot()).toMatchObject({ devices: {}, achievements: old.achievements });
    fail.mockRestore();
    const first = open(storage).snapshot();
    expect(Object.keys(first.devices)).toHaveLength(1);
    expect(open(storage).snapshot()).toEqual(first);
  });

  it("never overwrites a newer history format", () => {
    const storage = memoryStorage(), newer = JSON.stringify({ v: 2, app: "game" });
    storage.setItem(HISTORY, newer);
    const store = play(storage, 1_000);
    expect(store.unlock("a")).toBe("unlocked");
    expect(store.merge({ v: 1, app: "game", devices: {}, achievements: [{ id: "x", unlockedAt: 1 }] })).toBe(false);
    expect(store.setSharing({ to: "everyone", fields: ["playMs"] })).toBe(false);
    expect(storage.getItem(HISTORY)).toBe(newer);
    expect(open(storage).read()).toMatchObject({ playMs: 1_000, achievements: [{ id: "a" }] });
  });
});

describe("merging devices", () => {
  it("adds simultaneous and offline play, and joins dates and achievements", () => {
    const a = memoryStorage(), b = memoryStorage(), pageA = fakePage(), pageB = fakePage();
    const x = open(a), y = open(b);
    const stopX = x.trackPlayTime({ document: pageA.document });
    vi.advanceTimersByTime(MIN);
    const stopY = y.trackPlayTime({ document: pageB.document });
    x.unlock("both"); x.unlock("only-a");
    vi.advanceTimersByTime(MIN);
    expect([y.unlock("both"), y.unlock("only-b")]).toEqual(["unlocked", "unlocked"]);
    syncBoth(x, y); // while both are playing
    expect(x.unlock("only-b")).toBe("already-unlocked");
    vi.advanceTimersByTime(MIN);
    stopX(); stopY();
    syncBoth(x, y);
    vi.advanceTimersByTime(60 * MIN); // offline from here
    play(a, 1_000); play(a, 1_000); play(b, 4_000);
    syncBoth(open(a), open(b));
    expect(open(a).history()).toEqual({
      app: "game", playMs: 5 * MIN + 6_000, playCount: 4, firstPlayedAt: T0, lastPlayedAt: Date.now(),
      achievements: [{ id: "both", unlockedAt: T0 + MIN }, { id: "only-a", unlockedAt: T0 + MIN }, { id: "only-b", unlockedAt: T0 + 2 * MIN }],
    });
    expect(open(b).history()).toEqual(open(a).history());
    expect(open(a).read()).toMatchObject({ v: 1, playMs: 5 * MIN + 6_000 });
    // Still only this device's part, for older versions.
    expect(JSON.parse(a.getItem(V1)!)).toMatchObject({ playMs: 3 * MIN + 2_000 });
  });

  it("gives one result for every order, repetition and stale copy", () => {
    const storages = [memoryStorage(), memoryStorage(), memoryStorage()], copies: AchievementSyncV1[] = [];
    for (let round = 0; round < 3; round++) storages.forEach((storage, i) => {
      vi.advanceTimersByTime(10 * MIN);
      play(storage, 1_000 * (i + 1)).unlock(`r${(round + i) % 4}`);
      if (round === i) open(storage).setSharing({ to: "everyone", fields: ["playMs"] });
      copies.push(open(storage).snapshot());
    });
    const expected = copies.reduce(mergeAchievementSync);
    let seed = 1;
    const random = () => (seed = seed * 48_271 % 2_147_483_647) / 2_147_483_647;
    for (let run = 0; run < 200; run++) {
      const order = [...copies, ...copies].map(c => [random(), c] as const).sort((p, q) => p[0] - q[0]).map(([, c]) => c);
      const at = 1 + Math.floor(random() * (order.length - 1));
      const merged = mergeAchievementSync(order.slice(0, at).reduce(mergeAchievementSync), order.slice(at).reduce(mergeAchievementSync));
      expect(JSON.stringify(merged)).toBe(JSON.stringify(expected));
    }
    const store = open(storages[0]!);
    for (const copy of copies) store.merge(copy);
    expect(store.snapshot()).toEqual(expected);
    expect(store.history()).toMatchObject({ playMs: 18_000, playCount: 9 });
    const write = vi.spyOn(storages[0]!, "setItem"), changed = vi.fn();
    store.subscribe(changed);
    for (const copy of copies) expect(store.merge(copy)).toBe(true);
    expect(write).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });

  it("recovers a wiped device and one whose storage was set back", () => {
    const a = memoryStorage(), b = memoryStorage();
    play(a, 1_000);
    const before = [a.getItem(V1)!, a.getItem(HISTORY)!] as const;
    play(a, 5_000);
    open(b).merge(open(a).snapshot());
    a.setItem(V1, before[0]); a.setItem(HISTORY, before[1]);
    syncBoth(open(a), open(b));
    play(a, 2_000);
    expect(open(a).history()).toMatchObject({ playMs: 8_000, playCount: 1 });
    open(b).merge(open(a).snapshot());
    a.clear();
    syncBoth(open(a), open(b));
    play(a, 500);
    syncBoth(open(a), open(b));
    expect(open(b).history()).toMatchObject({ playMs: 8_500, playCount: 2 });
  });

  it("keeps every achievement beyond the v1 limit, and can still sign", async () => {
    const store = open(memoryStorage());
    const many = (from: number) => ({ v: 1, app: "game", devices: {}, achievements: Array.from({ length: ACHIEVEMENTS_MAX_COUNT }, (_, i) => ({ id: `x${from + i}`, unlockedAt: from + i })) }) as AchievementSyncV1;
    store.merge(many(400)); store.merge(many(0));
    expect(store.history().achievements).toHaveLength(900);
    expect(store.unlock("another")).toBe("not-saved");
    expect(store.read().achievements).toHaveLength(ACHIEVEMENTS_MAX_COUNT);
    await expect(signAchievements(await createDidIdentity(), store.read())).resolves.toBeDefined();
  });

  it("lists records that came only from other devices", () => {
    const a = memoryStorage(), b = memoryStorage();
    open(b).merge(play(a, 1_000).snapshot());
    expect(b.getItem(V1)).toBeNull();
    expect(listAchievementRecords(b)).toEqual([open(a).read()]);
    expect(listPlayHistories(b)).toEqual([open(a).history()]);
  });

  it("rejects malformed snapshots and other apps", () => {
    const id = "a".repeat(32), device = { playMs: 1, playCount: 1, firstPlayedAt: 1, lastPlayedAt: 1 };
    const good = { v: 1, app: "game", devices: { [id]: device }, achievements: [{ id: "b", unlockedAt: 2 }, { id: "a", unlockedAt: 2 }], sharing: { to: "nobody", fields: [], changedAt: 1 } };
    expect(parseAchievementSync({ ...good, extra: 1 })).toEqual({ ...good, achievements: [...good.achievements].reverse() });
    const store = open(memoryStorage());
    for (const change of [{ v: 2 }, { app: "other" }, { app: "a:b" }, { devices: [] }, { devices: { x: device } }, { devices: { [id]: { ...device, playMs: -1 } } },
      { devices: { [id]: { ...device, firstPlayedAt: "1" } } }, { achievements: [{ id: "a" }] }, { sharing: { to: "friends", fields: [], changedAt: 1 } },
      { sharing: { to: ["did:key:x"], fields: [], changedAt: 1 } }, { sharing: { to: "nobody", fields: ["x"], changedAt: 1 } }, { sharing: { to: "nobody", fields: [], changedAt: Number.MAX_SAFE_INTEGER } }]) {
      expect(() => store.merge({ ...good, ...change } as AchievementSyncV1), JSON.stringify(change)).toThrow(TypeError);
    }
    expect(() => mergeAchievementSync({ ...good, app: "other" } as AchievementSyncV1, good as AchievementSyncV1)).toThrow(TypeError);
  });

  it("reports starts and stops at once, and growing play time only now and then", () => {
    const store = open(memoryStorage()), page = fakePage(), changed = vi.fn();
    const off = store.subscribe(changed);
    const stop = store.trackPlayTime({ document: page.document });
    expect(changed).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(4 * MIN);
    expect(changed).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(MIN);
    vi.advanceTimersByTime(15_000); // saved, not reported yet
    expect(changed).toHaveBeenCalledTimes(2);
    stop(); // at the same moment, with nothing left to save
    expect(changed).toHaveBeenCalledTimes(3);
    off();
    store.unlock("a");
    expect(changed).toHaveBeenCalledTimes(3);
  });
});

describe("the vault", () => {
  beforeEach(() => { vi.useRealTimers(); });

  it("syncs devices that were offline, encrypted, and settles", async () => {
    vi.stubGlobal("navigator", undefined); // no Web Locks: these are different devices
    const provider = new MemoryProvider();
    const device = (code?: string) => {
      const storage = memoryStorage(), settings = memoryStorage(), store = open(storage);
      const connect = (use?: string) => {
        const vault = createVault({ adapter: achievementsVaultAdapter(store), transport: provider, storage: settings });
        if (use) expect(vault.importCode(use)).toBe(true);
        vault.enable();
        return vault;
      };
      return { store, connect, code };
    };
    const a = device(), b = device();
    const vaults = [a.connect()];
    try {
      const code = vaults[0]!.revealCode()!;
      a.store.unlock("from-a"); // before anything answered
      b.store.unlock("from-b"); // never connected yet
      const add = (store: AchievementStore, ms: number) => { const page = fakePage(); const stop = store.trackPlayTime({ document: page.document }); const t = performance.now(); vi.spyOn(performance, "now").mockReturnValue(t + ms); stop(); vi.mocked(performance.now).mockRestore(); };
      add(a.store, 1_000); add(b.store, 2_000);
      vaults.push(b.connect(code));
      const all = async () => { for (const vault of [...vaults, ...vaults]) { await vault.saveNow(); await vault.restoreNow(); } };
      await vi.waitFor(async () => {
        await all();
        expect(a.store.snapshot()).toEqual(b.store.snapshot());
        expect(a.store.history().achievements).toHaveLength(2);
      }, 10_000);
      expect(a.store.history().playCount).toBe(2);
      expect(a.store.history().playMs).toBeGreaterThanOrEqual(3_000);
      expect(a.store.history().playMs).toBeLessThan(3_500);

      provider.online = false;
      const total = a.store.history().playMs;
      add(a.store, 5_000); add(b.store, 7_000); b.store.unlock("offline");
      provider.online = true;
      await vi.waitFor(async () => { await all(); expect(a.store.snapshot()).toEqual(b.store.snapshot()); expect(a.store.history().achievements).toHaveLength(3); }, 10_000);
      expect(a.store.history().playMs).toBeGreaterThanOrEqual(total + 12_000);
      expect(a.store.history().playMs).toBeLessThan(total + 12_500);

      await all();
      const seq = [...provider.heads.values()].map(h => h.seq);
      await all(); // nothing new: no more uploads
      expect([...provider.heads.values()].map(h => h.seq)).toEqual(seq);
      for (const blob of provider.blobs.values()) expect(new TextDecoder().decode(blob)).not.toContain("from-a");
    } finally { for (const vault of vaults) vault.dispose(); vi.unstubAllGlobals(); }
  }, 30_000);

  it("refuses another app's state and reports a failed save", () => {
    const storage = memoryStorage(), adapter = achievementsVaultAdapter(open(storage));
    const source = open(memoryStorage());
    source.unlock("a");
    const other = source.snapshot();
    expect(() => adapter.parse({ ...other, app: "other" })).toThrow();
    failWrites(storage, "tc-");
    expect(() => adapter.apply(adapter.parse(other))).toThrow();
  });
});

describe("sharing", () => {
  beforeEach(() => { vi.useRealTimers(); });
  async function setup() {
    const [me, friend, stranger] = await Promise.all([createDidIdentity(), createDidIdentity(), createDidIdentity()]);
    const store = open(memoryStorage());
    store.unlock("first-win");
    return { me, friend, stranger, store };
  }

  it("shares nothing until the person chooses, then only that with only them", async () => {
    const { me, friend, stranger, store } = await setup();
    expect(store.sharing()).toEqual({ to: "nobody", fields: [] });
    for (const viewer of [undefined, friend.did]) expect(await sharePlayHistory(me, store, { viewer })).toBeUndefined();
    store.setSharing({ to: [friend.did], fields: ["playMs", "lastPlayedAt"] });
    for (const viewer of [undefined, stranger.did]) expect(await sharePlayHistory(me, store, { viewer })).toBeUndefined();
    const raw = JSON.stringify(await sharePlayHistory(me, store, { viewer: friend.did }));
    const { playMs, lastPlayedAt } = store.history();
    expect(await verifyPlayHistory(raw, { self: friend.did })).toMatchObject({ ok: true, person: me.did });
    expect((await verifyPlayHistory(raw, { self: friend.did }) as { history: unknown }).history).toEqual({ v: 1, app: "game", to: friend.did, playMs, lastPlayedAt });
    for (const self of [undefined, stranger.did]) expect(await verifyPlayHistory(raw, { self })).toEqual({ ok: false, reason: "play-history-audience" });
    store.setSharing({ to: "nobody", fields: ["playMs"] });
    expect(await sharePlayHistory(me, store, { viewer: friend.did })).toBeUndefined();
    store.setSharing({ to: "everyone", fields: ["achievements"] });
    const open_ = JSON.stringify(await sharePlayHistory(me, store));
    expect((await verifyPlayHistory(open_) as { history: unknown }).history).toEqual({ v: 1, app: "game", achievements: store.history().achievements });
    expect(() => store.setSharing({ to: ["bob"], fields: [] })).toThrow(TypeError);
  });

  it("never puts the new fields or the choice into the older signed form", async () => {
    const { me, store } = await setup();
    expect(Object.keys((await signAchievements(me, store.read())).body).sort()).toEqual(["achievements", "app", "playMs", "updatedAt", "v"]);
  });

  it("follows the latest choice on every device, even with a clock that went back", () => {
    vi.useFakeTimers({ now: T0 });
    const a = open(memoryStorage()), b = open(memoryStorage());
    a.setSharing({ to: "everyone", fields: ["playMs"] });
    syncBoth(a, b);
    vi.setSystemTime(T0 - 60 * MIN);
    b.setSharing({ to: "nobody", fields: [] });
    syncBoth(a, b);
    expect([a.sharing(), b.sharing()]).toEqual([{ to: "nobody", fields: [] }, { to: "nobody", fields: [] }]);
  });

  it("signs with a device grant and rejects forged records", async () => {
    const { me, friend, store } = await setup(), leaf = await createDidIdentity();
    store.setSharing({ to: "everyone", fields: ["playCount"] });
    const grant = await issueGrant(me, { aud: leaf.did, rel: "device", use: "profile", res: "*" });
    const raw = JSON.stringify(await sharePlayHistory(leaf, store, { grant }));
    expect(await verifyPlayHistory(raw, { grants: { store: new StateStore() } })).toMatchObject({ ok: true, person: me.did, leaf: leaf.did });
    const sign = async (body: object, recordId = `${me.did}:game`, type = "mistseed:play-history") => verifyPlayHistory(JSON.stringify(await signEnvelope(me, {
      kind: "record", type, collection: type, recordId, rev: 1, op: "put", body: body as JsonObject,
    })));
    const body = { v: 1, app: "game", playCount: 1 };
    expect(await sign(body)).toMatchObject({ ok: true });
    expect(await sign(body, `${friend.did}:game`)).toEqual({ ok: false, reason: "play-history-authorisation" });
    expect(await sign(body, undefined, "mistseed:achievements")).toEqual({ ok: false, reason: "type" });
    for (const change of [{ playCount: -1 }, { to: "x" }, { firstPlayedAt: "1" }, { achievements: {} }]) {
      expect(await sign({ ...body, ...change })).toEqual({ ok: false, reason: "play-history-body" });
    }
  });
});
