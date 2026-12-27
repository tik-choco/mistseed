// Real @tik-choco/mistai over mistseed's shared page node; only mistlib-web is mocked.
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { Network, createSharedNodeScope, type MistNodeLike as TheirNode } from "@tik-choco/mistai";
import { createDidIdentity, nodeIdForDid } from "@tik-choco/mistai/identity";
import type { MistNodeLike as OurNode } from "../src/mist-node.js";
import { flush, memoryStorage } from "../src/__tests__/fixtures.js";

type EventHandler = Parameters<OurNode["onEvent"]>[0];

const fake = vi.hoisted(() => {
  type Handler = (event: number, from: string, payload: unknown, room: string) => void;
  class FakeNode {
    initialized = false;
    event: Handler | undefined;
    init = vi.fn(async () => { this.initialized = true; });
    setConfig = vi.fn(() => true);
    onEvent = vi.fn((handler: Handler) => { this.event = handler; });
    leaveAllRooms = vi.fn(() => { this.initialized = false; });
    joinRoom = vi.fn<(room: string) => void>();
    isRoomJoined = vi.fn((_room: string) => false);
    leaveRoom = vi.fn<(room: string) => void>();
    sendMessage = vi.fn<(to: string | null | undefined, bytes: Uint8Array, delivery?: number, room?: string) => void>();
    id: string;
    constructor(id: string) { this.id = id; state.instances.push(this); }
  }
  const state = { instances: [] as FakeNode[], FakeNode };
  return state;
});
vi.mock("@tik-choco/mistlib-web", () => ({ MistNode: fake.FakeNode, EVENT_RAW: 0, EVENT_PEER_CONNECTED: 2, EVENT_PEER_DISCONNECTED: 3 }));

beforeEach(() => {
  vi.resetModules();
  fake.instances.length = 0;
  vi.stubGlobal("sessionStorage", memoryStorage());
  vi.stubGlobal("localStorage", memoryStorage());
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function seed() {
  const api = await import("../src/node.js");
  const { createSharedMistaiNode } = await import("../src/mistai-node.js");
  api.configureNode({ app: "example" });
  return { api, createSharedMistaiNode };
}

describe("MistNodeLike shapes", () => {
  it("are mutually assignable", () => {
    expectTypeOf<OurNode>().toExtend<TheirNode>();
    expectTypeOf<TheirNode>().toExtend<OurNode>();
  });
});

describe("Network with peerAuth over createSharedMistaiNode", () => {
  it("rejects before joining any room when the page id is not the DID-derived id", async () => {
    const { createSharedMistaiNode } = await seed();
    const identity = await createDidIdentity();
    const network = new Network({ createNode: createSharedMistaiNode, peerAuth: { identity } });
    await expect(network.join("room-a")).rejects.toThrow(/differs from the required/);
    await flush();
    expect(fake.instances.flatMap(node => node.joinRoom.mock.calls)).toEqual([]);
    expect(fake.instances.flatMap(node => node.init.mock.calls)).toEqual([]);
  });

  it("joins when the page id is the DID-derived id", async () => {
    const identity = await createDidIdentity();
    sessionStorage.setItem("example:node-id", await nodeIdForDid(identity.did));
    const { createSharedMistaiNode } = await seed();
    const network = new Network({ createNode: createSharedMistaiNode, peerAuth: { identity } });
    await network.join("room-a");
    expect(fake.instances).toHaveLength(1);
    expect(fake.instances[0].id).toBe(await nodeIdForDid(identity.did));
    expect(fake.instances[0].joinRoom).toHaveBeenCalledExactlyOnceWith("room-a");
    network.destroy();
  });

  it("joins when configureNode derives the page id from the DID", async () => {
    const identity = await createDidIdentity();
    const api = await import("../src/node.js"), { createSharedMistaiNode } = await import("../src/mistai-node.js");
    api.configureNode({ app: "example", nodeId: { did: identity.did } });
    const network = new Network({ createNode: createSharedMistaiNode, peerAuth: { identity } });
    await network.join("room-a");
    expect(fake.instances[0].id).toBe(await nodeIdForDid(identity.did));
    network.destroy();
  });

  it("still accepts a different requested id without peerAuth", async () => {
    const { api, createSharedMistaiNode } = await seed();
    const network = new Network({ createNode: createSharedMistaiNode, nodeId: "something-else" });
    await network.join("room-a");
    expect(fake.instances[0].id).toBe(api.currentNodeId());
    expect(fake.instances[0].id).not.toBe("something-else");
    expect(fake.instances[0].joinRoom).toHaveBeenCalledExactlyOnceWith("room-a");
    network.destroy();
  });

  it("requireNodeId only accepts the page id", async () => {
    const { api, createSharedMistaiNode } = await seed();
    const handle = createSharedMistaiNode("ignored");
    expect(() => handle.requireNodeId?.(api.currentNodeId())).not.toThrow();
    expect(() => handle.requireNodeId?.("other")).toThrow(/differs from the required/);
  });
});

describe("two Networks over createSharedMistaiNode", () => {
  it("share one real node, stay separated by room, and leave independently", async () => {
    const { createSharedMistaiNode } = await seed();
    const onA = vi.fn(), onB = vi.fn();
    const a = new Network({ createNode: createSharedMistaiNode, nodeId: "a", callbacks: { onPeerConnected: onA } });
    const b = new Network({ createNode: createSharedMistaiNode, nodeId: "b", callbacks: { onPeerConnected: onB } });
    await a.join("room-a");
    await b.join("room-b");
    expect(fake.instances).toHaveLength(1);
    const real = fake.instances[0];
    expect(real.joinRoom.mock.calls).toEqual([["room-a"], ["room-b"]]);

    real.event?.(2, "peer-1", undefined, "room-a");
    expect(onA).toHaveBeenCalledExactlyOnceWith("peer-1");
    expect(onB).not.toHaveBeenCalled();
    real.event?.(2, "peer-2", undefined, "room-b");
    expect(onB).toHaveBeenCalledExactlyOnceWith("peer-2");
    expect(onA).toHaveBeenCalledOnce();

    a.leave();
    expect(real.leaveRoom.mock.calls).toEqual([["room-a"]]);
    expect(real.leaveAllRooms).not.toHaveBeenCalled();
    real.event?.(2, "peer-3", undefined, "room-b");
    expect(onB).toHaveBeenCalledTimes(2);
    real.event?.(2, "peer-4", undefined, "room-a");
    expect(onA).toHaveBeenCalledOnce();
    b.destroy();
    expect(real.leaveRoom.mock.calls).toEqual([["room-a"], ["room-b"]]);
    expect(real.leaveAllRooms).not.toHaveBeenCalled();
  });
});

describe("mistai createSharedNodeScope", () => {
  it("keeps independent real nodes, ids and rooms per scope and only releases rooms", async () => {
    const makeReal = (id: string) => {
      let handler: EventHandler | undefined;
      return {
        id, emit: (...args: Parameters<EventHandler>) => handler?.(...args),
        init: vi.fn(async () => {}), onEvent: vi.fn((h: EventHandler) => { handler = h; }),
        joinRoom: vi.fn(), leaveRoom: vi.fn(), sendMessage: vi.fn(),
      };
    };
    const reals: ReturnType<typeof makeReal>[] = [];
    const scope = () => createSharedNodeScope(id => { const node = makeReal(id); reals.push(node); return node; });
    const one = scope(), two = scope();
    const a1 = one("id-one"), a2 = one("id-one"), b = two("id-two");
    const heard: string[] = [];
    a1.onEvent((_t, from, _p, room) => heard.push(`a1:${room}:${from}`));
    a2.onEvent((_t, from, _p, room) => heard.push(`a2:${room}:${from}`));
    b.onEvent((_t, from, _p, room) => heard.push(`b:${room}:${from}`));
    await Promise.all([a1.init(), a2.init(), b.init()]);
    expect(reals.map(real => real.id)).toEqual(["id-one", "id-two"]);
    const [r1, r2] = reals;
    a1.joinRoom("shared"); a2.joinRoom("shared"); b.joinRoom("shared");
    expect(r1.joinRoom).toHaveBeenCalledOnce();
    expect(r2.joinRoom).toHaveBeenCalledOnce();
    r1.emit(2, "x", undefined, "shared");
    r2.emit(2, "y", undefined, "shared");
    expect(heard).toEqual(["a1:shared:x", "a2:shared:x", "b:shared:y"]);

    a1.leaveRoom("shared");
    expect(r1.leaveRoom).not.toHaveBeenCalled();
    a2.leaveRoom();
    expect(r1.leaveRoom.mock.calls).toEqual([["shared"]]);
    expect(r2.leaveRoom).not.toHaveBeenCalled();
    b.leaveRoom();
    expect(r2.leaveRoom.mock.calls).toEqual([["shared"]]);
  });
});

describe("mistai createSharedNodeScope over createSharedMistaiNode", () => {
  it("scopes events and sends, and the last leave releases only the mistseed lease", async () => {
    const { createSharedMistaiNode } = await seed();
    const scope = createSharedNodeScope(id => createSharedMistaiNode(id));
    const a = scope("whatever"), b = scope("whatever");
    const heardA: string[] = [], heardB: string[] = [];
    a.onEvent((_t, from, _p, room) => heardA.push(`${room}:${from}`));
    b.onEvent((_t, from, _p, room) => heardB.push(`${room}:${from}`));
    await a.init(); await b.init();
    a.joinRoom("room-a"); b.joinRoom("room-b");
    await flush();
    expect(fake.instances).toHaveLength(1);
    const real = fake.instances[0];
    expect(real.joinRoom.mock.calls).toEqual([["room-a"], ["room-b"]]);

    real.event?.(2, "p1", undefined, "room-a");
    real.event?.(2, "p2", undefined, "room-b");
    expect(heardA).toEqual(["room-a:p1"]);
    expect(heardB).toEqual(["room-b:p2"]);

    a.sendMessage("p1", new Uint8Array([1]), 0, "room-a");
    b.sendMessage("p2", new Uint8Array([2]), 0, "room-a"); // b never joined room-a
    await flush();
    expect(real.sendMessage.mock.calls.map(call => call[3])).toEqual(["room-a"]);

    a.leaveRoom();
    expect(real.leaveRoom.mock.calls).toEqual([["room-a"]]);
    expect(real.leaveAllRooms).not.toHaveBeenCalled();
    b.leaveRoom();
    expect(real.leaveRoom.mock.calls).toEqual([["room-a"], ["room-b"]]);
    expect(real.leaveAllRooms).not.toHaveBeenCalled();
    // The page node survives and can be reused.
    const again = scope("whatever");
    await again.init();
    again.joinRoom("room-c");
    expect(fake.instances).toHaveLength(1);
    expect(real.joinRoom).toHaveBeenLastCalledWith("room-c");
  });

  // The documented factory for authenticated scopes; mistai 0.11.0 does not forward requireNodeId itself.
  async function checkedScope() {
    const { api, createSharedMistaiNode } = await seed();
    const scope = createSharedNodeScope(id => {
      const node = createSharedMistaiNode(id);
      node.requireNodeId?.(id);
      return node;
    });
    return { api, scope };
  }

  it("rejects peerAuth before touching the page node when the ids differ", async () => {
    const { api, scope } = await checkedScope();
    const network = new Network({ createNode: scope, peerAuth: { identity: await createDidIdentity() } });
    await expect(network.join("room-a")).rejects.toThrow(/differs from the required/);
    await flush();
    expect(fake.instances).toHaveLength(0);
    // The rejected handle does not occupy the scope.
    const plain = new Network({ createNode: scope, nodeId: api.currentNodeId() });
    await plain.join("room-b");
    expect(fake.instances[0].joinRoom).toHaveBeenCalledExactlyOnceWith("room-b");
    plain.destroy();
  });

  it("joins with peerAuth when the ids match", async () => {
    const identity = await createDidIdentity(), id = await nodeIdForDid(identity.did);
    sessionStorage.setItem("example:node-id", id);
    const { scope } = await checkedScope();
    const network = new Network({ createNode: scope, peerAuth: { identity } });
    await network.join("room-a");
    expect(fake.instances.map(node => node.id)).toEqual([id]);
    expect(fake.instances[0].joinRoom).toHaveBeenCalledExactlyOnceWith("room-a");
    network.destroy();
  });

  it("does not check ids without peerAuth in a plain scope", async () => {
    const { api, createSharedMistaiNode } = await seed();
    const network = new Network({ createNode: createSharedNodeScope(createSharedMistaiNode), nodeId: "something-else" });
    await network.join("room-a");
    expect(fake.instances.map(node => node.id)).toEqual([api.currentNodeId()]);
    expect(fake.instances[0].joinRoom).toHaveBeenCalledExactlyOnceWith("room-a");
    network.destroy();
  });
});
