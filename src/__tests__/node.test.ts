import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deferred, flush, memoryStorage } from "./fixtures.js";

const fake = vi.hoisted(() => {
  type Handler = (event: number, from: string, payload: unknown, room: string) => void;
  class FakeNode {
    initialized = false;
    event: Handler | undefined;
    init = vi.fn(async () => { await state.initGate; this.initialized = true; });
    setConfig = vi.fn(() => true);
    media: ((event: number, payload: any) => void) | undefined;
    onMediaEvent = vi.fn((handler: (event: number, payload: any) => void) => { this.media = handler; });
    onEvent = vi.fn((handler: Handler) => { this.event = handler; });
    leaveAllRooms = vi.fn(() => { this.initialized = false; });
    joinRoom = vi.fn<(room: string) => void>();
    joinRoomAsync?: (room: string) => Promise<void>;
    isRoomJoined = vi.fn((_room: string) => false);
    leaveRoom = vi.fn<(room: string) => void>();
    sendMessage = vi.fn<(to: string | null | undefined, bytes: Uint8Array, delivery?: number, room?: string) => void>();
    id: string;
    config: unknown;
    constructor(id: string, config: unknown) { this.id = id; this.config = config; state.instances.push(this); }
  }
  const state = { instances: [] as FakeNode[], initGate: undefined as Promise<void> | undefined, FakeNode };
  return state;
});
vi.mock("@tik-choco/mistlib-web", () => ({ MistNode: fake.FakeNode, EVENT_RAW: 0, EVENT_PEER_CONNECTED: 2, EVENT_PEER_DISCONNECTED: 3 }));

beforeEach(() => {
  vi.resetModules();
  fake.instances.length = 0;
  fake.initGate = undefined;
  vi.stubGlobal("sessionStorage", memoryStorage());
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function configured() {
  const api = await import("../node.js");
  api.configureNode({ app: "example" });
  return api;
}

describe("page node", () => {
  it("is lazy, shares one instance and configures it once across concurrent calls", async () => {
    const api = await import("../node.js");
    const onReady = vi.fn();
    api.configureNode({ app: "example", config: { aoiRange: 42 }, onReady });
    expect(fake.instances).toHaveLength(0);
    expect(sessionStorage.getItem("example:node-id")).toBeNull();
    const [a, b, c] = await Promise.all([api.ensureNode(), api.ensureNode(), api.ensureNode()]);
    expect(a).toBe(b); expect(b).toBe(c);
    expect(await api.ensureNode()).toBe(a);
    expect(fake.instances).toHaveLength(1);
    const instance = fake.instances[0];
    expect(instance.id).toBe(api.currentNodeId());
    expect(instance.id).toBe(sessionStorage.getItem("example:node-id"));
    expect(instance.init).toHaveBeenCalledOnce();
    expect(instance.config).toEqual({ ...(await import("../signaling.js")).mistSignalingConfig(), aoiRange: 42 });
    expect(instance.setConfig).toHaveBeenCalledExactlyOnceWith(instance.config);
    expect(onReady).toHaveBeenCalledExactlyOnceWith(a);
    expect(() => api.configureNode({ app: "other" })).toThrow(/already in use/);
  });

  it("uses an existing custom session key, and stays stable if storage is unavailable", async () => {
    const api = await import("../node.js");
    sessionStorage.setItem("custom-tab-id", "persisted-tab");
    api.configureNode({ app: "example", nodeIdKey: "custom-tab-id" });
    expect(api.currentNodeId()).toBe("persisted-tab");
    expect(fake.instances).toHaveLength(0);
    vi.resetModules();
    vi.stubGlobal("sessionStorage", undefined);
    const fresh = await configured();
    expect(fresh.currentNodeId()).toMatch(/^[\da-f-]{36}$/);
    expect(fresh.currentNodeId()).toBe(fresh.currentNodeId());
  });

  it("requires configuration before use", async () => {
    const api = await import("../node.js");
    await expect(api.ensureNode()).rejects.toThrow(/configureNode/);
    expect(() => api.currentNodeId()).toThrow(/configureNode/);
    expect(() => api.acquireRoom("r")).toThrow(/ensureNode/);
    expect(() => api.subscribeRoom("r", vi.fn())).toThrow(/ensureNode/);
  });

  it("does not resolve a concurrent caller before an asynchronous onReady hook finishes", async () => {
    const api = await import("../node.js"), gate = deferred(), entered = deferred();
    api.configureNode({ app: "example", onReady: async () => { entered.resolve(); await gate.promise; } });
    const first = api.ensureNode();
    await entered.promise;
    const ready = vi.fn(), second = api.ensureNode().then(ready);
    await flush();
    expect(ready).not.toHaveBeenCalled();
    gate.resolve();
    expect(await first).toBe(fake.instances[0]);
    await second;
    expect(ready).toHaveBeenCalledExactlyOnceWith(fake.instances[0]);
  });

  it("rejects initialization from a disabled generation and restarts on the same instance", async () => {
    const api = await configured(), gate = deferred();
    fake.initGate = gate.promise;
    const old = api.ensureNode(), oldResult = expect(old).rejects.toThrow(/session changed/);
    await vi.waitFor(() => expect(fake.instances).toHaveLength(1));
    const instance = fake.instances[0];
    api.setNetworkEnabled(false);
    expect(instance.leaveAllRooms).not.toHaveBeenCalled();
    await expect(api.ensureNode()).rejects.toThrow(/disabled/);
    api.setNetworkEnabled(true);
    const next = api.ensureNode();
    expect(instance.init).toHaveBeenCalledOnce();
    fake.initGate = undefined;
    gate.resolve();
    await oldResult;
    expect(await next).toBe(instance);
    expect(instance.leaveAllRooms).toHaveBeenCalledOnce();
    expect(instance.init).toHaveBeenCalledTimes(2);
    expect(fake.instances).toHaveLength(1);
  });

  it("fences a disable during the lazy wrapper import before constructing the node", async () => {
    const api = await configured();
    const old = api.ensureNode(), failure = expect(old).rejects.toThrow(/session changed/);
    api.setNetworkEnabled(false); api.setNetworkEnabled(true);
    const next = api.ensureNode(); await failure;
    expect(await next).toBe(fake.instances[0]);
    expect(fake.instances).toHaveLength(1); expect(fake.instances[0].init).toHaveBeenCalledOnce();
    expect(fake.instances[0].leaveAllRooms).not.toHaveBeenCalled();
  });

  it("fences a pending ready hook and performs teardown only once", async () => {
    const api = await import("../node.js"), gate = deferred(), entered = deferred();
    const onReady = vi.fn(async () => { entered.resolve(); await gate.promise; });
    api.configureNode({ app: "example", onReady });
    const old = api.ensureNode(), failure = expect(old).rejects.toThrow(/session changed/);
    await entered.promise;
    const instance = fake.instances[0];
    api.setNetworkEnabled(false);
    expect(instance.leaveAllRooms).toHaveBeenCalledOnce();
    api.setNetworkEnabled(true);
    const next = api.ensureNode();
    gate.resolve();
    await failure;
    expect(await next).toBe(instance);
    expect(instance.leaveAllRooms).toHaveBeenCalledOnce();
    expect(onReady).toHaveBeenCalledTimes(2);
  });

  it("reports current initialization errors once and ignores canceled generations", async () => {
    const api = await import("../node.js"), onError = vi.fn(), gate = deferred();
    api.configureNode({ app: "example", onError });
    const error = new Error("init failed");
    fake.initGate = gate.promise;
    const first = api.ensureNode(), second = api.ensureNode();
    const outcomes = Promise.all([expect(first).rejects.toBe(error), expect(second).rejects.toBe(error)]);
    await vi.waitFor(() => expect(fake.instances).toHaveLength(1));
    gate.reject(error); await outcomes;
    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
    onError.mockClear();
    const canceled = deferred(); fake.initGate = canceled.promise;
    const old = api.ensureNode(), rejected = expect(old).rejects.toThrow("canceled");
    await vi.waitFor(() => expect(fake.instances[0].init).toHaveBeenCalledTimes(2));
    api.setNetworkEnabled(false); api.setNetworkEnabled(true);
    canceled.reject(new Error("canceled")); await rejected;
    expect(onError).not.toHaveBeenCalled();
    fake.initGate = undefined;
    expect(await api.ensureNode()).toBe(fake.instances[0]);
  });

  it("retries after init and ready-hook failures without constructing a new node", async () => {
    const api = await import("../node.js"), gate = deferred();
    const onReady = vi.fn().mockRejectedValueOnce(new Error("hook failed"));
    api.configureNode({ app: "example", onReady });
    fake.initGate = gate.promise;
    const first = api.ensureNode(), failure = expect(first).rejects.toThrow("init failed");
    await vi.waitFor(() => expect(fake.instances).toHaveLength(1));
    gate.reject(new Error("init failed")); await failure;
    fake.initGate = undefined;
    await expect(api.ensureNode()).rejects.toThrow("hook failed");
    expect(fake.instances[0].leaveAllRooms).toHaveBeenCalledOnce();
    expect(await api.ensureNode()).toBe(fake.instances[0]);
    expect(fake.instances).toHaveLength(1);
    expect(fake.instances[0].init).toHaveBeenCalledTimes(3);
  });

  it("notifies disabled callbacks in reverse order and leaves all rooms on transition", async () => {
    const api = await configured(); await api.ensureNode();
    const instance = fake.instances[0], order: number[] = [];
    api.onNetworkDisabled(() => { expect(instance.initialized).toBe(true); order.push(1); });
    const off = api.onNetworkDisabled(() => order.push(2));
    api.onNetworkDisabled(() => order.push(3)); off();
    api.setNetworkEnabled(false); api.setNetworkEnabled(false);
    expect(api.networkEnabled()).toBe(false);
    expect(order).toEqual([3, 1]);
    expect(instance.leaveAllRooms).toHaveBeenCalledOnce();
    api.setNetworkEnabled(true);
    expect(await api.ensureNode()).toBe(instance);
    expect(instance.init).toHaveBeenCalledTimes(2);
  });

  it("still tears down if a disabled callback throws", async () => {
    const api = await configured(); await api.ensureNode();
    const stop = vi.fn(); api.onNetworkDisabled(stop);
    api.onNetworkDisabled(() => { throw new Error("stop failed"); });
    expect(() => api.setNetworkEnabled(false)).toThrow("stop failed");
    expect(stop).toHaveBeenCalledOnce();
    expect(fake.instances[0].leaveAllRooms).toHaveBeenCalledOnce();
  });
});

describe("node id modes", () => {
  const DID = "did:key:z6MkiTBz1ymuepAQ4HEHYSF1H8quG5GLVVQR3djdX3mDooWp";

  it("makes a new id for every page load and stores nothing", async () => {
    sessionStorage.setItem("example:node-id", "persisted-tab");
    const ids = [];
    for (let load = 0; load < 2; load++) {
      vi.resetModules();
      const api = await import("../node.js");
      api.configureNode({ app: "example", nodeId: "page" });
      expect(api.currentNodeId()).toBe(api.currentNodeId());
      expect((await api.ensureNode() as any).id).toBe(api.currentNodeId());
      ids.push(api.currentNodeId());
    }
    expect(ids[0]).toMatch(/^[\da-f-]{36}$/);
    expect(ids[1]).not.toBe(ids[0]);
    expect(sessionStorage.getItem("example:node-id")).toBe("persisted-tab");
    expect(sessionStorage).toHaveLength(1);
  });

  it("derives the id from a DID before the node exists, like nodeIdsForDid", async () => {
    const { nodeIdsForDid } = await import("../auth/index.js"), { createDidIdentity } = await import("../identity/index.js");
    for (const did of [DID, ...await Promise.all(Array.from({ length: 20 }, async () => (await createDidIdentity()).did))]) {
      vi.resetModules();
      const api = await import("../node.js");
      api.configureNode({ app: "example", nodeId: { did } });
      expect(api.currentNodeId()).toBe((await nodeIdsForDid(did)).legacy);
    }
    expect(sessionStorage).toHaveLength(0);
  });

  it("rejects unknown modes, other DIDs and an unused storage key, keeping the earlier configuration", async () => {
    const api = await import("../node.js");
    api.configureNode({ app: "example", nodeId: { did: DID } });
    const id = (await (await import("../auth/index.js")).nodeIdsForDid(DID)).legacy;
    for (const nodeId of ["session", null, {}, { did: "did:web:example.com" }, { did: `${DID}x` }] as any[]) {
      expect(() => api.configureNode({ app: "example", nodeId })).toThrow(TypeError);
    }
    expect(() => api.configureNode({ app: "example", nodeId: "page", nodeIdKey: "key" })).toThrow(/nodeIdKey/);
    expect(api.currentNodeId()).toBe(id);
  });
});

describe("room media routing", () => {
  const ADDED = 100, REMOVED = 101;
  const media = (fromId: string, trackId = "cam") =>
    ({ fromId, trackId, kind: "video", track: { id: trackId, readyState: "live" } as { id: string; readyState: string } });
  async function setup() {
    const api = await configured(); await api.ensureNode();
    return { api, instance: fake.instances[0] };
  }

  it("requires the node", async () => {
    const api = await configured();
    expect(() => api.subscribeRoomMedia("r", vi.fn())).toThrow(/ensureNode/);
  });

  it("holds a track until its sender is connected in a room, then tells every subscriber of that room", async () => {
    const { api, instance } = await setup();
    const order: string[] = [], one = vi.fn(() => { order.push("track"); }), two = vi.fn(), other = vi.fn();
    api.subscribeRoom("r1", () => { order.push("peer"); });
    api.subscribeRoomMedia("r1", one); api.subscribeRoomMedia("r1", two); api.subscribeRoomMedia("r2", other);
    const cam = media("bob");
    instance.media!(ADDED, cam);
    expect(one).not.toHaveBeenCalled();
    instance.event!(2, "bob", null, "r1");
    expect(order).toEqual(["peer", "track"]);
    const mic = media("bob", "mic");
    instance.media!(ADDED, mic);
    for (const handler of [one, two]) expect(handler.mock.calls).toEqual([[ADDED, cam], [ADDED, mic]]);
    instance.media!(REMOVED, { ...cam, track: undefined });
    instance.media!(REMOVED, { ...cam, track: undefined });
    for (const handler of [one, two]) expect(handler.mock.calls.slice(2)).toEqual([[REMOVED, cam]]);
    expect(other).not.toHaveBeenCalled();
    expect(instance.onMediaEvent).toHaveBeenCalledOnce();
  });

  it("unsubscribes one without the others, even the same handler", async () => {
    const { api, instance } = await setup(), handler = vi.fn();
    const off = api.subscribeRoomMedia("r", handler), off2 = api.subscribeRoomMedia("r", handler);
    instance.event!(2, "bob", null, "r");
    off(); off();
    instance.media!(ADDED, media("bob"));
    expect(handler).toHaveBeenCalledOnce();
    off2();
    instance.media!(ADDED, media("bob", "mic"));
    expect(handler).toHaveBeenCalledOnce();
  });

  it("gives a later subscriber the live tracks once, after the call returns", async () => {
    const { api, instance } = await setup(), first = vi.fn(), late = vi.fn();
    api.subscribeRoomMedia("r", first);
    instance.event!(2, "bob", null, "r");
    const live = media("bob"), ended = media("bob", "old");
    instance.media!(ADDED, live); instance.media!(ADDED, ended);
    ended.track.readyState = "ended";
    api.subscribeRoomMedia("r", late);
    expect(late).not.toHaveBeenCalled();
    await flush();
    expect(late.mock.calls).toEqual([[ADDED, live]]);
    expect(first).toHaveBeenCalledTimes(2);
  });

  it("reports the track of a new connection even when the old one is reported closed afterwards", async () => {
    const { api, instance } = await setup(), handler = vi.fn();
    api.subscribeRoomMedia("r", handler);
    const old = media("bob"), fresh = media("bob");
    instance.media!(ADDED, old); instance.event!(2, "bob", null, "r");
    old.track.readyState = "ended";
    instance.event!(12, "", null, "r");
    instance.media!(ADDED, fresh);
    instance.event!(3, "bob", null, "r");
    expect(handler).toHaveBeenCalledOnce();
    instance.event!(2, "bob", null, "r");
    expect(handler.mock.calls).toEqual([[ADDED, old], [ADDED, fresh]]);
    expect(handler.mock.calls[1]![1]).toBe(fresh);
  });

  it("gives the tracks of a peer in two rooms to both, and removes the one that ended", async () => {
    const { api, instance } = await setup(), one = vi.fn(), two = vi.fn();
    api.subscribeRoomMedia("r1", one); api.subscribeRoomMedia("r2", two);
    const a = media("bob"), b = media("bob");
    instance.media!(ADDED, a); instance.event!(2, "bob", null, "r1");
    instance.media!(ADDED, b); instance.event!(2, "bob", null, "r2");
    for (const handler of [one, two]) expect(handler.mock.calls.map(call => call[1])).toEqual([a, b]);
    b.track.readyState = "ended";
    instance.media!(REMOVED, { ...b, track: undefined });
    for (const handler of [one, two]) expect(handler.mock.calls[2]![1].track).toBe(b.track);
    instance.event!(3, "bob", null, "r1");
    instance.media!(ADDED, media("bob", "mic"));
    expect(one).toHaveBeenCalledTimes(3); expect(two).toHaveBeenCalledTimes(4);
  });

  it("keeps telling the others when a subscriber throws", async () => {
    const { api, instance } = await setup(), other = vi.fn(), thrown = new Error("subscriber failed");
    const queue = vi.spyOn(globalThis, "queueMicrotask").mockImplementation(() => {});
    api.subscribeRoomMedia("r", () => { throw thrown; }); api.subscribeRoomMedia("r", other);
    instance.event!(2, "bob", null, "r");
    instance.media!(ADDED, media("bob"));
    expect(other).toHaveBeenCalledOnce();
    expect(() => queue.mock.calls.at(-1)![0]()).toThrow(thrown);
  });

  it("forgets peers and tracks when networking is disabled, but keeps the subscribers", async () => {
    const { api, instance } = await setup(), handler = vi.fn();
    api.subscribeRoomMedia("r", handler);
    instance.event!(2, "bob", null, "r");
    instance.media!(ADDED, media("bob"));
    api.setNetworkEnabled(false); api.setNetworkEnabled(true); await api.ensureNode();
    instance.media!(ADDED, media("bob", "mic"));
    expect(handler).toHaveBeenCalledOnce();
    instance.event!(2, "bob", null, "r");
    expect(handler).toHaveBeenCalledTimes(2);
  });
});

describe("room event routing", () => {
  it("fans out by room, drops unattributed data and emits topology refreshes only", async () => {
    const api = await configured(); await api.ensureNode();
    const one = vi.fn(), two = vi.fn(), other = vi.fn();
    const off1 = api.subscribeRoom("r1", one), off2 = api.subscribeRoom("r1", two), off3 = api.subscribeRoom("r2", other);
    const instance = fake.instances[0], emit = instance.event!;
    for (const type of [0, 1, 7, 10, 11, 12, 100]) emit(type, "peer", "data", "");
    expect(one).not.toHaveBeenCalled(); expect(other).not.toHaveBeenCalled();
    emit(0, "peer", Uint8Array.of(1), "r1");
    expect(one).toHaveBeenCalledExactlyOnceWith(0, "peer", Uint8Array.of(1));
    expect(two).toHaveBeenCalledExactlyOnceWith(0, "peer", Uint8Array.of(1));
    expect(other).not.toHaveBeenCalled();
    for (const type of [2, 3, 4, 5, 6, 8, 9]) emit(type, "peer", "data", "");
    expect(other.mock.calls).toEqual(Array.from({ length: 7 }, () => [4, "", null]));
    expect(one).toHaveBeenCalledTimes(8); expect(two).toHaveBeenCalledTimes(8);
    off1(); off2(); off3(); emit(0, "peer", null, "r1");
    expect(one).toHaveBeenCalledTimes(8);
    expect(instance.onEvent).toHaveBeenCalledOnce();
  });

  it("coerces byte views and validates opaque arrays", async () => {
    const { toBytes } = await import("../node.js"), bytes = Uint8Array.of(1, 2, 255);
    expect(toBytes(bytes)).toBe(bytes);
    expect(toBytes(bytes.buffer)).toEqual(bytes);
    expect(toBytes(new DataView(bytes.buffer, 1, 2))).toEqual(Uint8Array.of(2, 255));
    expect(toBytes([0, 255])).toEqual(Uint8Array.of(0, 255));
    for (const value of [[256], [-1], [1.5], [NaN], ["1"], {}, null]) expect(toBytes(value)).toBeNull();
  });
});

describe("shared room leases", () => {
  function pendingNode() {
    const gate = deferred();
    return { gate, node: { joinRoom: vi.fn(), joinRoomAsync: vi.fn(() => gate.promise), leaveRoom: vi.fn() } };
  }

  it("joins one shared room per lease group and leaves only after the last release", async () => {
    const api = await configured(); await api.ensureNode();
    const p = pendingNode(), instance = fake.instances[0]; Object.assign(instance, p.node);
    const a = api.acquireRoom("room"), b = api.acquireRoom("room");
    expect(p.node.joinRoomAsync).toHaveBeenCalledExactlyOnceWith("room");
    expect(p.node.joinRoom).not.toHaveBeenCalled(); expect(a.ready).toBe(b.ready);
    a.release(); a.release(); p.gate.resolve(); await b.ready;
    expect(p.node.leaveRoom).not.toHaveBeenCalled();
    b.release(); expect(p.node.leaveRoom).toHaveBeenCalledExactlyOnceWith("room");
  });

  it("can reacquire a pending release or leave when a cancelled join settles", async () => {
    const { acquireExtraRoom } = await import("../node.js"), p = pendingNode();
    const a = acquireExtraRoom(p.node, "room"); a.release();
    const b = acquireExtraRoom(p.node, "room"); p.gate.resolve(); await b.ready;
    expect(p.node.leaveRoom).not.toHaveBeenCalled(); b.release();
    expect(p.node.leaveRoom).toHaveBeenCalledOnce();
    const q = pendingNode(), c = acquireExtraRoom(q.node, "room");
    c.release(); q.gate.resolve(); await c.ready;
    expect(q.node.leaveRoom).toHaveBeenCalledExactlyOnceWith("room");
  });

  it("cleans up a failed join once and allows retry", async () => {
    const { acquireExtraRoom } = await import("../node.js"), p = pendingNode();
    const a = acquireExtraRoom(p.node, "room"), b = acquireExtraRoom(p.node, "room");
    p.gate.reject(new Error("join failed"));
    await expect(a.ready).rejects.toThrow("join failed");
    a.release(); b.release(); expect(p.node.leaveRoom).toHaveBeenCalledOnce();
    p.node.joinRoomAsync.mockResolvedValueOnce(undefined);
    const retry = acquireExtraRoom(p.node, "room"); await retry.ready; retry.release();
    expect(p.node.joinRoomAsync).toHaveBeenCalledTimes(2); expect(p.node.leaveRoom).toHaveBeenCalledTimes(2);
  });

  it("cleans up synchronous throws from joinRoomAsync and joinRoom", async () => {
    const { acquireExtraRoom } = await import("../node.js"), node = { joinRoom: vi.fn(), joinRoomAsync: vi.fn<() => Promise<void>>(), leaveRoom: vi.fn() };
    node.joinRoomAsync.mockImplementationOnce(() => { throw new Error("blocked"); }).mockResolvedValueOnce(undefined);
    expect(() => acquireExtraRoom(node, "r")).toThrow("blocked");
    expect(node.leaveRoom).toHaveBeenCalledOnce();
    const lease = acquireExtraRoom(node, "r"); await lease.ready; lease.release();
    const sync = { joinRoom: vi.fn().mockImplementationOnce(() => { throw new Error("sync blocked"); }), leaveRoom: vi.fn() };
    expect(() => acquireExtraRoom(sync, "r")).toThrow("sync blocked");
    acquireExtraRoom(sync, "r").release();
    expect(sync.joinRoom).toHaveBeenCalledTimes(2); expect(sync.leaveRoom).toHaveBeenCalledOnce();
  });

  it("does not leave a borrowed room and supports synchronous nodes", async () => {
    const { acquireExtraRoom } = await import("../node.js");
    const node = { isRoomJoined: vi.fn(() => true), joinRoom: vi.fn(), leaveRoom: vi.fn() };
    acquireExtraRoom(node, "borrowed").release();
    expect(node.joinRoom).not.toHaveBeenCalled(); expect(node.leaveRoom).not.toHaveBeenCalled();
    node.isRoomJoined.mockReturnValue(false);
    const lease = acquireExtraRoom(node, "owned"); expect(lease.ready).toBeNull(); lease.release();
    expect(node.joinRoom).toHaveBeenCalledExactlyOnceWith("owned"); expect(node.leaveRoom).toHaveBeenCalledExactlyOnceWith("owned");
  });

  it("times out a hung join, leaves it once and lets a later acquire rejoin", async () => {
    vi.useFakeTimers();
    try {
      const { acquireExtraRoom, RoomJoinTimeoutError } = await import("../node.js"), p = pendingNode();
      const a = acquireExtraRoom(p.node, "room", { timeoutMs: 1000 });
      const b = acquireExtraRoom(p.node, "room", { timeoutMs: 3000 });
      const aReady = expect(a.ready).rejects.toBeInstanceOf(RoomJoinTimeoutError);
      await vi.advanceTimersByTimeAsync(1000); await aReady;
      expect(p.node.leaveRoom).not.toHaveBeenCalled();
      const bReady = expect(b.ready).rejects.toThrow(/within 3000 ms/);
      await vi.advanceTimersByTimeAsync(2000); await bReady;
      expect(p.node.leaveRoom).toHaveBeenCalledExactlyOnceWith("room");
      a.release(); b.release(); expect(p.node.leaveRoom).toHaveBeenCalledOnce();
      p.node.joinRoomAsync.mockResolvedValueOnce(undefined);
      const retry = acquireExtraRoom(p.node, "room", { timeoutMs: 1000 }); await retry.ready;
      // The abandoned join settling late must not tear down the fresh one.
      p.gate.resolve(); await vi.advanceTimersByTimeAsync(5000);
      expect(p.node.leaveRoom).toHaveBeenCalledOnce();
      retry.release(); expect(p.node.leaveRoom).toHaveBeenCalledTimes(2);
      expect(p.node.joinRoomAsync).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it("leaves again when an abandoned join completes after the timeout", async () => {
    vi.useFakeTimers();
    try {
      const { acquireExtraRoom } = await import("../node.js"), p = pendingNode();
      const lease = acquireExtraRoom(p.node, "room", { timeoutMs: 10 });
      const ready = expect(lease.ready).rejects.toThrow(/did not complete/);
      await vi.advanceTimersByTimeAsync(10); await ready;
      expect(p.node.leaveRoom).toHaveBeenCalledOnce();
      p.gate.resolve(); await vi.advanceTimersByTimeAsync(0);
      expect(p.node.leaveRoom).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it("keeps a timed-out join for leases still waiting without a deadline", async () => {
    vi.useFakeTimers();
    try {
      const { acquireExtraRoom } = await import("../node.js"), p = pendingNode();
      const waiting = acquireExtraRoom(p.node, "room");
      const timed = acquireExtraRoom(p.node, "room", { timeoutMs: 10 });
      const ready = expect(timed.ready).rejects.toThrow(/did not complete/);
      await vi.advanceTimersByTimeAsync(10); await ready;
      expect(p.node.leaveRoom).not.toHaveBeenCalled();
      p.gate.resolve(); await waiting.ready;
      expect(p.node.leaveRoom).not.toHaveBeenCalled();
      waiting.release(); expect(p.node.leaveRoom).toHaveBeenCalledExactlyOnceWith("room");
    } finally { vi.useRealTimers(); }
  });

  it("ignores deadlines for settled joins and rejects invalid ones", async () => {
    vi.useFakeTimers();
    try {
      const { acquireExtraRoom } = await import("../node.js"), p = pendingNode();
      expect(() => acquireExtraRoom(p.node, "room", { timeoutMs: 0 })).toThrow(RangeError);
      expect(() => acquireExtraRoom(p.node, "room", { timeoutMs: Number.NaN })).toThrow(RangeError);
      expect(p.node.joinRoomAsync).not.toHaveBeenCalled();
      const lease = acquireExtraRoom(p.node, "room", { timeoutMs: 10 });
      p.gate.resolve(); await lease.ready;
      await vi.advanceTimersByTimeAsync(100);
      expect(p.node.leaveRoom).not.toHaveBeenCalled();
      const sync = { joinRoom: vi.fn(), leaveRoom: vi.fn() };
      expect(acquireExtraRoom(sync, "r", { timeoutMs: 10 }).ready).toBeNull();
      lease.release(); expect(p.node.leaveRoom).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it("fences old pending leases when networking restarts on the same node", async () => {
    const api = await configured(); await api.ensureNode();
    const p = pendingNode(), instance = fake.instances[0]; Object.assign(instance, p.node);
    const old = api.acquireRoom("room"); old.release();
    api.setNetworkEnabled(false); api.setNetworkEnabled(true); await api.ensureNode();
    p.node.joinRoomAsync.mockResolvedValueOnce(undefined);
    const current = api.acquireRoom("room"); await current.ready;
    p.gate.resolve(); await old.ready;
    expect(p.node.leaveRoom).not.toHaveBeenCalled();
    current.release(); expect(p.node.leaveRoom).toHaveBeenCalledExactlyOnceWith("room");
  });
});

describe("mistai handle", () => {
  it("maps only raw and peer events to each consumer's codes", async () => {
    await configured(); const { createSharedMistaiNode } = await import("../mistai-node.js");
    const a = createSharedMistaiNode("default"), b = createSharedMistaiNode("legacy", { connected: 5, disconnected: 6 });
    const c = createSharedMistaiNode("custom", { raw: 7, connected: 0 });
    const one = vi.fn(), two = vi.fn(), three = vi.fn();
    await Promise.all([a.init(), b.init(), c.init()]);
    a.onEvent(one); b.onEvent(two); c.onEvent(three);
    a.joinRoom("r"); b.joinRoom("r"); c.joinRoom("r");
    for (const type of [0, 2, 3, 4, 5, 6, 7]) fake.instances[0].event!(type, "peer", "payload", "r");
    const calls = (types: number[]) => types.map(type => [type, "peer", "payload", "r"]);
    expect(one.mock.calls).toEqual(calls([0, 2, 3]));
    expect(two.mock.calls).toEqual(calls([0, 5, 6]));
    expect(three.mock.calls).toEqual(calls([7, 0, 3]));
    a.leaveRoom(); b.leaveRoom(); c.leaveRoom();
  });

  it("multiplexes handles, scopes event and send traffic, and shares leases with direct callers", async () => {
    const api = await configured(), { createSharedMistaiNode } = await import("../mistai-node.js");
    const a = createSharedMistaiNode("ignored-a"), b = createSharedMistaiNode("ignored-b"), handlerA = vi.fn(), handlerB = vi.fn();
    await Promise.all([a.init(), b.init()]);
    const real = fake.instances[0];
    const lease = api.acquireRoom("r1");
    a.onEvent(handlerA); b.onEvent(handlerB); a.joinRoom("r1"); a.joinRoom("r2"); b.joinRoom("r1");
    expect(fake.instances).toHaveLength(1); expect(real.joinRoom.mock.calls).toEqual([["r1"], ["r2"]]);
    real.event!(0, "peer", "payload", "r2"); real.event!(2, "peer", null, "r1"); real.event!(5, "peer", null, "r1");
    const { EVENT_RAW, EVENT_PEER_CONNECTED } = await import("../mist-node.js");
    expect(handlerA.mock.calls).toEqual([[EVENT_RAW, "peer", "payload", "r2"], [EVENT_PEER_CONNECTED, "peer", null, "r1"]]);
    expect(handlerB.mock.calls).toEqual([[EVENT_PEER_CONNECTED, "peer", null, "r1"]]);
    a.sendMessage(null, Uint8Array.of(1), 3); a.sendMessage("peer", Uint8Array.of(2), 0, "r1"); a.sendMessage(null, Uint8Array.of(3), 0, "not-joined");
    expect(real.sendMessage.mock.calls).toEqual([[null, Uint8Array.of(1), 3, "r2"], ["peer", Uint8Array.of(2), 0, "r1"]]);
    a.leaveRoom(); b.leaveRoom(); expect(real.leaveRoom.mock.calls).toEqual([["r2"]]);
    lease.release(); expect(real.leaveRoom.mock.calls).toEqual([["r2"], ["r1"]]);
    real.event!(0, "peer", null, "r1"); expect(handlerB).toHaveBeenCalledOnce();
    expect(real.leaveAllRooms).not.toHaveBeenCalled();
  });

  it("holds and bounds sends until readiness, replays oldest first", async () => {
    await configured(); const { createSharedMistaiNode } = await import("../mistai-node.js");
    const handle = createSharedMistaiNode("ignored"); await handle.init();
    const real = fake.instances[0], gate = deferred(); real.joinRoomAsync = vi.fn(() => gate.promise);
    handle.joinRoom("r"); handle.joinRoom("r");
    for (let i = 0; i < 40; i++) handle.sendMessage(null, Uint8Array.of(i), 0);
    expect(real.sendMessage).not.toHaveBeenCalled(); expect(real.joinRoomAsync).toHaveBeenCalledOnce();
    gate.resolve(); await flush();
    expect(real.sendMessage.mock.calls.map(call => call[1][0])).toEqual(Array.from({ length: 32 }, (_, i) => i + 8));
    expect(real.sendMessage.mock.calls.every(call => call[3] === "r")).toBe(true);
    handle.leaveRoom("r");
  });

  it("drops sends on failed joins, permits retry, and drops stale sends on leave", async () => {
    await configured(); const { createSharedMistaiNode } = await import("../mistai-node.js");
    const handle = createSharedMistaiNode("ignored"); await handle.init();
    const real = fake.instances[0], failed = deferred(), retry = deferred(), cancelled = deferred();
    real.joinRoomAsync = vi.fn<() => Promise<void>>().mockReturnValueOnce(failed.promise).mockReturnValueOnce(retry.promise).mockReturnValueOnce(cancelled.promise);
    handle.joinRoom("r"); handle.sendMessage(null, Uint8Array.of(1)); failed.reject(new Error("failed")); await flush();
    handle.joinRoom("r"); handle.sendMessage(null, Uint8Array.of(2)); retry.resolve(); await flush();
    expect(real.sendMessage.mock.calls.map(call => call[1][0])).toEqual([2]);
    handle.leaveRoom("r"); handle.joinRoom("r"); handle.sendMessage(null, Uint8Array.of(3)); handle.leaveRoom(); cancelled.resolve(); await flush();
    expect(real.sendMessage).toHaveBeenCalledOnce();
  });

  it("applies an optional join deadline, drops held sends and permits retry", async () => {
    await configured(); const { createSharedMistaiNode } = await import("../mistai-node.js");
    const handle = createSharedMistaiNode("ignored", { joinTimeoutMs: 50 }); await handle.init();
    const real = fake.instances[0], hung = deferred(), retry = deferred();
    real.joinRoomAsync = vi.fn<() => Promise<void>>().mockReturnValueOnce(hung.promise).mockReturnValueOnce(retry.promise);
    vi.useFakeTimers();
    try {
      vi.spyOn(console, "debug").mockImplementation(() => {});
      handle.joinRoom("r"); handle.sendMessage(null, Uint8Array.of(1));
      await vi.advanceTimersByTimeAsync(50);
      expect(real.leaveRoom).toHaveBeenCalledExactlyOnceWith("r");
      handle.joinRoom("r"); handle.sendMessage(null, Uint8Array.of(2)); retry.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(real.sendMessage.mock.calls.map(call => call[1][0])).toEqual([2]);
      expect(real.joinRoomAsync).toHaveBeenCalledTimes(2);
      handle.leaveRoom();
    } finally { vi.useRealTimers(); vi.restoreAllMocks(); }
  });

  it("clears handles on disable, denies offline init, and permits reconnect", async () => {
    const api = await configured(), { createSharedMistaiNode } = await import("../mistai-node.js");
    const handle = createSharedMistaiNode("ignored"), event = vi.fn(); await handle.init();
    handle.onEvent(event); handle.joinRoom("r");
    const real = fake.instances[0]; api.setNetworkEnabled(false);
    real.event!(0, "peer", "old", "r"); handle.sendMessage(null, Uint8Array.of(1));
    expect(event).not.toHaveBeenCalled(); expect(real.sendMessage).not.toHaveBeenCalled();
    expect(real.leaveAllRooms).toHaveBeenCalledOnce();
    await expect(handle.init()).rejects.toThrow(/disabled/);
    api.setNetworkEnabled(true); await handle.init(); handle.joinRoom("r");
    handle.sendMessage(null, Uint8Array.of(2)); expect(real.sendMessage).toHaveBeenCalledOnce();
    handle.leaveRoom();
  });

  it("swallows only the transient room-not-joined error", async () => {
    await configured(); const { createSharedMistaiNode } = await import("../mistai-node.js");
    const handle = createSharedMistaiNode("ignored"); expect(() => handle.joinRoom("r")).toThrow(/init/);
    await handle.init(); handle.joinRoom("r"); const real = fake.instances[0];
    real.sendMessage.mockImplementationOnce(() => { throw new Error("Room not joined"); });
    expect(() => handle.sendMessage(null, Uint8Array.of(1))).not.toThrow();
    real.sendMessage.mockImplementationOnce(() => { throw new Error("other error"); });
    expect(() => handle.sendMessage(null, Uint8Array.of(2))).toThrow("other error");
    handle.leaveRoom();
  });
});
