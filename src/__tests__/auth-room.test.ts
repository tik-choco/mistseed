import { indexedDB as globalFactory, IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAuthRoom, createPersonMemory, issueGrant, issueState, issueSuccession, nextRootCommitment, openAuthState, readSavedGrants, saveGrants, StateStore, STATE_DB_NAME,
  type AuthRoom, type AuthRoomOptions, type GrantPurpose, type GrantV1, type RoomSessions, type StateV1,
} from "../auth/index.js";
import type { DidSigner } from "../identity/didKey.js";
import { dummySigner } from "./auth-vectors.js";
import { memoryStorage } from "./fixtures.js";
import { SessionNet } from "./auth-net.js";

const [alice, phone, laptop, bob, mallory] = [await dummySigner(2), await dummySigner(3), await dummySigner(7), await dummySigner(4), await dummySigner(5)];
const start = 1_800_000_000_000, DAY = 86_400_000;
const bytes = (text: string) => new TextEncoder().encode(text);
const device = (aud: string, use: GrantPurpose = "chat", nbf = start, root: DidSigner = alice) => issueGrant(root, { aud, rel: "device", use, res: "*", nbf });

let now: number, net: SessionNet, rooms: AuthRoom[];
beforeEach(() => { now = start; net = new SessionNet(); rooms = []; vi.stubGlobal("localStorage", memoryStorage()); });
afterEach(() => { for (const room of rooms) room.close(); vi.unstubAllGlobals(); });

async function join(who: DidSigner, options: Partial<AuthRoomOptions> = {}) {
  const at = await net.add(who.did), store = new StateStore(), heard: string[] = [];
  const room = createAuthRoom({
    room: "room", self: who.did, sessions: at.sessions, state: { store, save: async () => {}, close() {} }, now: () => now,
    persons: createPersonMemory(memoryStorage()),
    onMessage: (peer, _node, use, data) => heard.push(`${peer.person === alice.did ? "alice" : peer.person === who.did ? "me" : "other"}:${peer.can(use)}:${new TextDecoder().decode(data)}`),
    ...options,
  });
  rooms.push(room);
  at.enter();
  return { ...at, room, store, heard };
}
/** The root's mistl: publishes state records and hands out grants in its `capability` sessions. */
async function mistl(root: DidSigner = alice) {
  const at = await net.add(root.did);
  const say = (node: string, type: "grant" | "state", items: object[]) =>
    at.sessions.send(node, "capability", bytes(JSON.stringify({ t: "mist-auth", v: 1, type, [`${type}s`.replace("states", "records")]: items.map(i => JSON.stringify(i)) })));
  return { ...at, give: (node: string, ...grants: GrantV1[]) => say(node, "grant", grants), tell: (node: string, record: StateV1) => say(node, "state", [record]) };
}

describe("createAuthRoom", () => {
  it("shows two paired browsers as one person and drops only the removed one", async () => {
    saveGrants([await device(phone.did), await device(laptop.did)], now);
    const watcher = await join(bob, { allow: person => person === alice.did });
    const a = await join(phone), b = await join(laptop);
    a.room.send(watcher.node, "chat", bytes("1"));
    b.room.send(watcher.node, "chat", bytes("2"));
    await net.settle();
    expect(watcher.heard.sort()).toEqual(["alice:true:1", "alice:true:2"]);

    const root = await mistl();
    root.enter();
    await net.settle();
    root.tell(watcher.node, await issueState(alice, undefined, { addDevices: [{ did: laptop.did, kind: "browser" }], revokeDevices: [{ did: phone.did }] }, now));
    await net.settle();
    const [first, second] = [watcher.room.peer(a.node), watcher.room.peer(b.node)];
    expect([first.person, first.unconfirmed, first.can("chat")]).toEqual([phone.did, undefined, false]);
    expect([second.person, second.can("chat")]).toEqual([alice.did, true]);
    // Gossip told the removed browser as well.
    expect([a.room.status().state, b.room.status().state]).toEqual(["revoked", "active"]);
  });

  it("names nobody and permits nothing to a peer that shows no grant of its own", async () => {
    saveGrants([await device(phone.did)], now);
    const watcher = await join(bob, { allow: person => person === alice.did }), thief = await join(mallory);
    // Somebody else's grant, copied.
    thief.sessions.send(watcher.node, "capability", bytes(JSON.stringify({ t: "mist-auth", v: 1, type: "grant", grants: [JSON.stringify(await device(phone.did))] })));
    thief.room.send(watcher.node, "chat", bytes("hi"));
    await net.settle();
    expect(watcher.heard).toEqual(["other:false:hi"]);
    expect(watcher.room.peer("nobody").person).toBeUndefined();
  });

  it("after expiry refuses, but still offers the last confirmed person as unconfirmed", async () => {
    saveGrants([await device(phone.did)], now);
    const watcher = await join(bob, { allow: person => person === alice.did }), a = await join(phone);
    a.room.send(watcher.node, "chat", bytes("before"));
    await net.settle();
    now += 14 * DAY;
    a.room.send(watcher.node, "chat", bytes("after"));
    await net.settle();
    const peer = watcher.room.peer(a.node);
    expect(watcher.heard).toEqual(["alice:true:before", "other:false:after"]);
    expect([peer.person, peer.unconfirmed, peer.can("chat")]).toEqual([phone.did, alice.did, false]);
    a.leave();
    expect(peer.unconfirmed).toBeUndefined(); // without a session the node is nobody
  });

  it("reconnects through the root, which peers then accept, and not with the expired grant", async () => {
    saveGrants([await device(phone.did)], now);
    const watcher = await join(bob, { allow: person => person === alice.did }), a = await join(phone);
    await net.settle();
    now += 20 * DAY;
    expect(a.room.status()).toMatchObject({ state: "expired", restore: "auto" });
    expect(await a.room.reconnect({ timeoutMs: 1_000 })).toBe(false); // the root is not here
    const root = await mistl();
    root.enter();
    a.room.send(watcher.node, "chat", bytes("x"));
    await net.settle();
    expect(watcher.heard).toEqual(["other:false:x"]);
    const back = a.room.reconnect({ timeoutMs: 1_000 });
    root.give(a.node, await device(phone.did, "chat", now));
    expect(await back).toBe(true);
    a.room.send(watcher.node, "chat", bytes("y"));
    await net.settle();
    expect(watcher.heard[1]).toBe("alice:true:y");
    expect(a.room.status().state).toBe("active");
  });

  it("brings an expired escrow back through the root, without pairing", async () => {
    saveGrants([await device(phone.did, "escrow")], now);
    const a = await join(phone, { uses: ["escrow"] }), root = await mistl();
    root.enter();
    now += (7 + 29) * DAY;
    expect(a.room.status()).toMatchObject({ state: "expired", restore: "auto", uses: ["escrow"] });
    const back = a.room.reconnect({ timeoutMs: 1_000 });
    root.give(a.node, await device(phone.did, "escrow", now));
    expect(await back).toBe(true);
    expect(a.room.status().state).toBe("active");
  });

  it("lets a removal win over a renewal", async () => {
    saveGrants([await device(phone.did)], now);
    const a = await join(phone), root = await mistl();
    root.enter();
    now += 20 * DAY;
    root.tell(a.node, await issueState(alice, undefined, { revokeDevices: [{ did: phone.did }] }, now));
    root.give(a.node, await device(phone.did, "chat", now));
    await net.settle();
    expect(readSavedGrants().every(g => g.exp <= now)).toBe(true);
    expect(a.room.status().state).toBe("revoked");
    expect(await a.room.reconnect({ timeoutMs: 50 })).toBe(false);
  });

  describe("when the root key was replaced by its spare key", () => {
    const spare = laptop;
    const commit = async (more: object = {}) =>
      issueState(alice, undefined, { addDevices: [{ did: phone.did, kind: "browser" }], next: await nextRootCommitment(spare.did), ...more }, start);
    const succeed = () => issueSuccession(spare, { predecessor: alice.did, at: start + 1 }, start + 1);

    it.each(["record first", "grant first"])("becomes the device of the new root, %s, and moves no permission", async order => {
      saveGrants([await device(phone.did)], now);
      const watcher = await join(bob, { allow: person => person === alice.did }), a = await join(phone), root = await mistl(spare);
      for (const { store } of [watcher, a]) await store.add(await commit(), now);
      root.enter();
      await net.settle();
      const steps = [() => root.tell(a.node, record), () => root.give(a.node, grant)];
      const record = await succeed(), grant = await device(phone.did, "chat", now + 1, spare);
      now += 1;
      for (const step of order === "record first" ? steps : steps.reverse()) { step(); await net.settle(); }
      expect(a.room.status()).toMatchObject({ state: "active", root: spare.did });
      root.tell(watcher.node, record);
      a.room.send(watcher.node, "chat", bytes("x"));
      await net.settle();
      const peer = watcher.room.peer(a.node);
      expect([peer.person, peer.can("chat")]).toEqual([spare.did, false]); // the person confirms the new key first
      expect(net.sent.some(m => m.from === phone.did && m.to === spare.did && m.text.includes('"type":"state"') && m.text.includes(phone.did))).toBe(true);
    });

    it.each(["conflict", "two successors", "removed", "no commitment"])("stays without a root: %s", async why => {
      saveGrants([await device(phone.did)], now);
      const a = await join(phone), root = await mistl(spare);
      root.enter();
      if (why !== "no commitment") await a.store.add(await commit(), now);
      if (why === "conflict") await a.store.add(await commit({ addDevices: [] }), now);
      if (why === "two successors") {
        await a.store.add(await commit({ next: await nextRootCommitment(mallory.did) }), now);
        await a.store.add(await issueSuccession(mallory, { predecessor: alice.did, at: now }, now), now);
        const evidence = a.store.get(alice.did)!.evidence!;
        a.store.clearConflict(alice.did, evidence[0].digest); // only the second successor stands in the way
      }
      if (why === "removed") await a.store.add(await issueState(alice, await commit(), { revokeDevices: [{ did: phone.did }] }, now), now);
      root.tell(a.node, await succeed());
      root.give(a.node, await device(phone.did, "chat", now, spare));
      await net.settle();
      expect(readSavedGrants().map(g => g.iss)).toEqual([alice.did]);
    });
  });

  it("does not become the device of a stranger who hands it a grant", async () => {
    const guests: GrantV1[] = [];
    const a = await join(phone, { onGuestGrant: grant => guests.push(grant) }), stranger = await mistl(mallory);
    stranger.enter();
    stranger.give(a.node, await device(phone.did, "chat", now, mallory), await issueGrant(mallory, { aud: phone.did, rel: "guest", use: "ai", res: "*", nbf: now }));
    await net.settle();
    expect(readSavedGrants()).toEqual([]);
    expect(a.room.status().state).toBe("none");
    expect(guests.map(g => g.use)).toEqual(["ai"]);
  });

  it("presents grants that a pairing saved while the room was open", async () => {
    const watcher = await join(bob, { allow: person => person === alice.did }), a = await join(phone);
    await net.settle();
    saveGrants([await device(phone.did)], now);
    a.room.send(watcher.node, "chat", bytes("hi"));
    await net.settle();
    expect(watcher.heard).toEqual(["alice:true:hi"]);
  });
});

describe("timing with real sessions", () => {
  /** A set-up that takes a while, as handshakes do. */
  const slow = (sessions: RoomSessions, ms = 30): RoomSessions => ({
    ...sessions, open: async (node, use) => { await new Promise(resolve => setTimeout(resolve, ms)); return sessions.open(node, use); },
  });

  it("presents its grants before the first messages", async () => {
    saveGrants([await device(phone.did)], now);
    const watcher = await join(bob, { allow: person => person === alice.did });
    const add = net.add.bind(net);
    net.add = async did => { const at = await add(did); return { ...at, sessions: slow(at.sessions) }; };
    const a = await join(phone);
    for (const text of ["1", "2", "3"]) a.room.send(watcher.node, "chat", bytes(text));
    await vi.waitFor(() => expect(watcher.heard).toEqual(["alice:true:1", "alice:true:2", "alice:true:3"]));
  });

  it("still sends to a peer that sets up no session for grants, in order", async () => {
    saveGrants([await device(phone.did)], now);
    const sent: string[] = [], opened: string[] = [];
    const sessions: RoomSessions = {
      subscribe: () => () => undefined, did: () => undefined,
      open: async (node, use) => { opened.push(`${node}:${use}`); throw new Error("no answer"); },
      send: (_node, _use, data) => { sent.push(new TextDecoder().decode(data)); },
    };
    const { room } = await join(phone, { sessions });
    room.send("old", "chat", bytes("1"));
    room.send("old", "chat", bytes("2"));
    expect(sent).toEqual([]);
    await vi.waitFor(() => expect(sent).toEqual(["1", "2"]));
    room.send("old", "chat", bytes("3"));
    expect([sent, opened]).toEqual([["1", "2", "3"], ["old:capability"]]);
  });

  it("does not wait for ever, and sends nothing after close", async () => {
    saveGrants([await device(phone.did)], now);
    vi.useFakeTimers();
    try {
      const sent: string[] = [];
      const sessions: RoomSessions = {
        subscribe: () => () => undefined, did: () => undefined, open: () => new Promise(() => undefined),
        send: node => { sent.push(node); },
      };
      const { room } = await join(phone, { sessions });
      room.send("silent", "chat", bytes("1"));
      vi.advanceTimersByTime(5_000);
      expect(sent).toEqual(["silent"]);
      room.send("other", "chat", bytes("2"));
      room.close();
      vi.advanceTimersByTime(5_000);
      expect(sent).toEqual(["silent"]);
    } finally { vi.useRealTimers(); }
  });

  it("gets every renewed grant to a peer that takes one grant message a second", async () => {
    // mistl's rule. What comes earlier is lost without a word.
    const uses = ["chat", "profile", "ai", "escrow"] as const;
    saveGrants(await Promise.all(uses.map(use => device(phone.did, use))), now);
    const root = await mistl(), relay = await net.add(bob.did), a = await join(phone), taken: string[][] = [];
    let last = -Infinity;
    relay.sessions.subscribe({ message: (session, data) => {
      const message = JSON.parse(new TextDecoder().decode(data));
      if (session.did !== phone.did || message.type !== "grant" || performance.now() - last < 1_000) return;
      last = performance.now();
      taken.push(message.grants.map((raw: string) => { const { use, nbf } = JSON.parse(raw); return `${use}@${nbf - start}`; }));
    } });
    relay.enter();
    root.enter();
    await net.settle();
    now += 1_000;
    // Several messages, right after the first presentation.
    for (const use of uses) root.give(a.node, await device(phone.did, use, now));
    await vi.waitFor(() => expect(taken.flat()).toEqual(expect.arrayContaining(uses.map(use => `${use}@1000`))), 3_000);
    expect(taken).toHaveLength(2);
  });
});

describe("person memory", () => {
  it("survives a reload and forgets a removed device even when its root is no longer tracked", async () => {
    const storage = memoryStorage(), grant = await device(phone.did), store = new StateStore([alice.did]);
    createPersonMemory(storage).remember(phone.did, { person: alice.did, grant: grant.id });
    const later = createPersonMemory(storage);
    expect(later.get(phone.did)?.person).toBe(alice.did);
    later.forgetRevoked(store);
    expect(later.get(phone.did)).toBeDefined();
    await store.add(await issueState(alice, undefined, { revokeDevices: [{ did: phone.did }] }, now), now);
    later.forgetRevoked(store);
    expect([later.get(phone.did), createPersonMemory(storage).get(phone.did)]).toEqual([undefined, undefined]);
  });
});

describe("openAuthState", () => {
  it("joins what two tabs learned, and does not rewrite the same content", async () => {
    const factory = new IDBFactory(), one = await openAuthState(factory), two = await openAuthState(factory);
    for (const [tab, root] of [[one, alice], [two, bob]] as const) {
      tab.store.addKnownRoot(root.did);
      await tab.store.add(await issueState(root, undefined, { revokeDevices: [{ did: phone.did }] }, now), now);
    }
    await Promise.all([one.save(), two.save()]);
    const third = await openAuthState(factory);
    for (const root of [alice, bob]) expect(third.store.get(root.did)!.revokedDevices.has(phone.did)).toBe(true);
    await one.save();
    expect(JSON.stringify(one.store)).toBe(JSON.stringify(two.store.roots().length === 2 ? two.store : third.store));
    for (const tab of [one, two, third]) tab.close();
  });

  it("keeps the person's decision about a conflict and both sides' revocations", async () => {
    const left = new StateStore([alice.did]);
    const mine = await issueState(alice, undefined, { revokeDevices: [{ did: phone.did }] }, now), other = await issueState(alice, undefined, { revokeDevices: [{ did: laptop.did }] }, now + 1);
    await left.add(mine, now);
    await left.add(other, now);
    const right = await StateStore.restore(JSON.parse(JSON.stringify(left)));
    const keep = right.get(alice.did)!.evidence!.find(e => e.record.ts === now)!.digest;
    right.clearConflict(alice.did, keep);
    left.absorb(right);
    right.absorb(await StateStore.restore(JSON.parse(JSON.stringify(left))));
    for (const store of [left, right]) {
      const state = store.get(alice.did)!;
      expect([state.evidence, state.latest.digest, [...state.revokedDevices.keys()].sort()]).toEqual([undefined, keep, [phone.did, laptop.did].sort()]);
      expect(store.isKnown(alice.did)).toBe(true);
    }
  });

  it("stops instead of starting empty", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await expect(openAuthState()).rejects.toMatchObject({ reason: "store-unavailable" });
    vi.stubGlobal("indexedDB", globalFactory);
    const state = await openAuthState();
    state.store.addKnownRoot(alice.did);
    await state.save();
    state.close();
    await new Promise<void>((resolve, reject) => {
      const open = globalFactory.open(STATE_DB_NAME, 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction("state", "readwrite");
        tx.objectStore("state").put({ rev: 9, json: "{" }, "v1");
        tx.oncomplete = () => { open.result.close(); resolve(); };
      };
    });
    await expect(openAuthState()).rejects.toMatchObject({ reason: "store-damaged" });
  });
});
