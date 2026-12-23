// AI (mistai), vault (mistvault) and app rooms on mistseed's one page node. Both libraries are the
// published packages; only mistlib-web is mocked, so this covers ownership and lifecycle, not WebRTC.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Network, createSharedNodeScope } from "@tik-choco/mistai";
import { createMistVaultTransport, type MistNodeLike as VaultNode } from "@tik-choco/mistvault";
import { deferred, memoryStorage } from "../src/__tests__/fixtures.js";

const RAW = 0, CONNECTED = 2;

const fake = vi.hoisted(() => {
  type Handler = (event: number, from: string, payload: unknown, room: string) => void;
  class FakeNode {
    initialized = false;
    joined = new Set<string>();
    event: Handler = () => {};
    init = vi.fn(async () => { this.initialized = true; });
    setConfig = vi.fn(() => true);
    onEvent = vi.fn((handler: Handler) => { this.event = handler; });
    joinRoom = vi.fn((room: string) => { this.joined.add(room); });
    joinRoomAsync = vi.fn(async (room: string) => { await state.gates.get(room); this.joined.add(room); });
    isRoomJoined = vi.fn((room: string) => this.joined.has(room));
    leaveRoom = vi.fn((room: string) => { this.joined.delete(room); });
    leaveAllRooms = vi.fn(() => { this.joined.clear(); this.initialized = false; });
    sendMessage = vi.fn((_to: unknown, _bytes: Uint8Array, _delivery: unknown, room: string) => {
      if (!this.joined.has(room)) throw new Error("Room not joined");
    });
    constructor() { state.instances.push(this); }
  }
  const state = { instances: [] as FakeNode[], gates: new Map<string, Promise<void>>(), FakeNode };
  return state;
});
vi.mock("@tik-choco/mistlib-web", () => ({ MistNode: fake.FakeNode, EVENT_RAW: 0, EVENT_PEER_CONNECTED: 2, EVENT_PEER_DISCONNECTED: 3 }));

beforeEach(() => {
  vi.resetModules();
  fake.instances.length = 0;
  fake.gates.clear();
  vi.stubGlobal("sessionStorage", memoryStorage());
  vi.stubGlobal("localStorage", memoryStorage());
  vi.spyOn(console, "debug").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

async function page() {
  const api = await import("../src/node.js");
  const { createSharedMistaiNode } = await import("../src/mistai-node.js");
  api.configureNode({ app: "example" });

  const open = {
    ai(room: string) {
      const peers = vi.fn<(id: string) => void>();
      const network = new Network({ createNode: createSharedMistaiNode, nodeId: "ai", callbacks: { onPeerConnected: peers } });
      return {
        room, heard: () => peers.mock.calls.map(call => call[0]),
        ready: network.join(room),
        send: () => { network.send("peer", { v: 1, type: "consumer_hello" }); },
        close: () => network.destroy(),
      };
    },
    vault(room: string) {
      const peers = vi.fn<(id: string, joined: boolean) => void>();
      const transport = createMistVaultTransport({
        createNode: () => createSharedMistaiNode("vault"),
        storageAdd: async () => "cid", storageGet: async () => new Uint8Array(),
      });
      transport.onPeer(room, peers);
      return {
        room, heard: () => peers.mock.calls.map(call => call[0]),
        ready: transport.join(room),
        send: () => transport.send(room, "peer", Uint8Array.of(1)),
        close: () => transport.leave(room),
      };
    },
    app(room: string) {
      const peers: string[] = [];
      let node: Awaited<ReturnType<typeof api.ensureNode>>, stop = () => {}, closed = false;
      const ready = api.ensureNode().then(value => {
        if (closed) return;
        node = value;
        const lease = api.acquireRoom(room);
        const off = api.subscribeRoom(room, (type, from) => { if (type === CONNECTED) peers.push(from); });
        stop = () => { off(); lease.release(); };
        return lease.ready ?? undefined;
      });
      return {
        room, heard: () => [...peers], ready,
        send: () => { node.sendMessage("peer", Uint8Array.of(1), 0, room); },
        close: () => { closed = true; stop(); },
      };
    },
  };
  return { api, open };
}

type Kind = "ai" | "vault" | "app";
const KINDS: Kind[] = ["ai", "vault", "app"];
const ORDERS: Kind[][] = [
  ["ai", "vault", "app"], ["ai", "app", "vault"], ["vault", "ai", "app"],
  ["vault", "app", "ai"], ["app", "ai", "vault"], ["app", "vault", "ai"],
];

describe("AI, vault and app on one page node", () => {
  it.each(ORDERS)("keep separate rooms separate when closed in the order %s, %s, %s", async (...order) => {
    const { open } = await page();
    const users = { ai: open.ai("room-ai"), vault: open.vault("room-vault"), app: open.app("room-app") };
    await Promise.all(KINDS.map(kind => users[kind].ready));
    await settle();
    expect(fake.instances).toHaveLength(1);
    const node = fake.instances[0]!;
    expect([...node.joined].sort()).toEqual(["room-ai", "room-app", "room-vault"]);

    const live = new Set(KINDS), expected: Record<Kind, string[]> = { ai: [], vault: [], app: [] };
    const exercise = (round: number) => {
      for (const kind of KINDS) {
        const peer = `${kind}-${round}`;
        node.event(CONNECTED, peer, undefined, users[kind].room);
        if (live.has(kind)) expected[kind].push(peer);
      }
      for (const kind of KINDS) expect(users[kind].heard(), kind).toEqual(expected[kind]);
      for (const kind of live) {
        node.sendMessage.mockClear();
        users[kind].send();
        expect(node.sendMessage.mock.calls.map(call => call[3]), kind).toEqual([users[kind].room]);
      }
    };
    exercise(0);
    for (const [index, kind] of order.entries()) {
      users[kind].close();
      live.delete(kind);
      await settle();
      expect(node.leaveRoom.mock.calls.flat()).toEqual(order.slice(0, index + 1).map(name => users[name].room));
      exercise(index + 1);
    }
    expect(node.leaveAllRooms).not.toHaveBeenCalled();
  });

  it.each(ORDERS)("hold one common room until the last user closes (%s, %s, %s)", async (...order) => {
    const { open } = await page();
    const users = { ai: open.ai("common"), vault: open.vault("common"), app: open.app("common") };
    await Promise.all(KINDS.map(kind => users[kind].ready));
    await settle();
    const node = fake.instances[0]!;
    expect(node.joinRoomAsync.mock.calls).toEqual([["common"]]);

    for (const [index, kind] of order.entries()) {
      users[kind].close();
      users[kind].close(); // closing twice must not drop someone else's share
      await settle();
      const rest = order.slice(index + 1);
      expect(node.joined.has("common")).toBe(rest.length > 0);
      node.event(CONNECTED, `after-${index}`, undefined, "common");
      expect(users[kind].heard()).not.toContain(`after-${index}`);
      for (const other of rest) {
        expect(users[other].heard()).toContain(`after-${index}`);
        expect(() => users[other].send()).not.toThrow();
      }
    }
    expect(node.leaveRoom.mock.calls).toEqual([["common"]]);
    expect(node.leaveAllRooms).not.toHaveBeenCalled();
  });

  it.each(KINDS)("closing %s while its join is pending leaves only its own room", async closing => {
    const { open } = await page();
    const gate = deferred();
    fake.gates.set(`room-${closing}`, gate.promise);
    const users = { ai: open.ai("room-ai"), vault: open.vault("room-vault"), app: open.app("room-app") };
    for (const kind of KINDS) users[kind].ready.catch(() => {});
    await settle();
    users[closing].close();
    gate.resolve();
    await settle();
    const node = fake.instances[0]!, rest = KINDS.filter(kind => kind !== closing);
    expect([...node.joined].sort()).toEqual(rest.map(kind => users[kind].room).sort());
    for (const kind of rest) {
      node.event(CONNECTED, "peer", undefined, users[kind].room);
      expect(users[kind].heard()).toEqual(["peer"]);
    }
    expect(node.leaveAllRooms).not.toHaveBeenCalled();
  });

  it.each(KINDS)("a failed %s join does not disturb the others", async failing => {
    const { open } = await page();
    const gate = deferred();
    fake.gates.set(`room-${failing}`, gate.promise);
    const users = { ai: open.ai("room-ai"), vault: open.vault("room-vault"), app: open.app("room-app") };
    for (const kind of KINDS) users[kind].ready.catch(() => {});
    await settle();
    gate.reject(new Error("join failed"));
    await settle();
    const node = fake.instances[0]!;
    for (const kind of KINDS.filter(name => name !== failing)) {
      expect(node.joined.has(users[kind].room)).toBe(true);
      node.event(CONNECTED, "peer", undefined, users[kind].room);
      expect(users[kind].heard()).toEqual(["peer"]);
      expect(() => users[kind].send()).not.toThrow();
    }
    expect(node.leaveAllRooms).not.toHaveBeenCalled();
  });

  it("stops everything when networking is disabled, and late closes do not touch the next session", async () => {
    const { api, open } = await page();
    const old = [open.ai("room-ai"), open.vault("room-vault"), open.app("room-app")];
    await Promise.all(old.map(user => user.ready));
    await settle();
    const node = fake.instances[0]!;
    api.setNetworkEnabled(false);
    expect(node.joined.size).toBe(0);
    expect(node.leaveAllRooms).toHaveBeenCalledOnce();

    api.setNetworkEnabled(true);
    const next = [open.ai("room-ai"), open.vault("room-vault"), open.app("room-app")];
    await Promise.all(next.map(user => user.ready));
    await settle();
    for (const user of old) user.close();
    await settle();
    expect([...node.joined].sort()).toEqual(["room-ai", "room-app", "room-vault"]);
    for (const user of next) {
      node.event(CONNECTED, "again", undefined, user.room);
      expect(user.heard()).toEqual(["again"]);
    }
  });
});

// Moved from mistvault, so that its unit tests need no mistai install.
describe("mistvault transport on a mistai shared scope", () => {
  function scoped() {
    let emit!: Parameters<VaultNode["onEvent"]>[0];
    const real: VaultNode = {
      init: async () => {}, onEvent: handler => { emit = handler; },
      joinRoom: vi.fn(async () => {}), leaveRoom: vi.fn(), sendMessage: vi.fn(),
    };
    const scope = createSharedNodeScope(() => real), createNode = vi.fn(() => scope("same-peer"));
    const transport = createMistVaultTransport({ createNode, storageAdd: async () => "cid", storageGet: async () => new Uint8Array() });
    return { real, scope, createNode, transport, emit: (...args: Parameters<typeof emit>) => emit(...args) };
  }

  it("receives only vault events next to another user of the scope", async () => {
    const { scope, transport, emit } = scoped();
    const other = scope("same-peer");
    await other.init();
    await other.joinRoom("other");
    const received = vi.fn();
    transport.onMessage("vault", received);
    await transport.join("vault");
    emit(RAW, "provider", Uint8Array.of(1), "other");
    expect(received).not.toHaveBeenCalled();
    emit(RAW, "provider", Uint8Array.of(2), "vault");
    expect(received).toHaveBeenCalledExactlyOnceWith("provider", Uint8Array.of(2));
  });

  it("isolates simultaneous rooms and releases only the requested one", async () => {
    const { real, createNode, transport, emit } = scoped();
    const first = vi.fn(), second = vi.fn();
    transport.onMessage("first", first);
    transport.onMessage("second", second);
    await Promise.all([transport.join("first"), transport.join("second"), transport.join("first")]);
    expect(createNode).toHaveBeenCalledTimes(2);
    emit(RAW, "peer", Uint8Array.of(1), "first");
    expect(first).toHaveBeenCalledExactlyOnceWith("peer", Uint8Array.of(1));
    expect(second).not.toHaveBeenCalled();
    transport.send("second", "peer", Uint8Array.of(2));
    expect(real.sendMessage).toHaveBeenCalledExactlyOnceWith("peer", Uint8Array.of(2), 0, "second");
    transport.leave("first");
    expect(real.leaveRoom).not.toHaveBeenCalled();
    transport.leave("first");
    expect(real.leaveRoom).toHaveBeenCalledExactlyOnceWith("first");
    emit(RAW, "peer", Uint8Array.of(3), "second");
    expect(second).toHaveBeenCalledExactlyOnceWith("peer", Uint8Array.of(3));
  });
});
