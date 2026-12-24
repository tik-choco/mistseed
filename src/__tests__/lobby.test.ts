import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDidIdentity, type DidIdentity } from "../identity/didKey.js";
import { issueGrant } from "../auth/index.js";
import { signEnvelope, type JsonObject } from "../envelope/index.js";
import { signPeerProof, verifyPeerProof } from "../peer.js";
import type { RoomEventHandler } from "../node.js";
import { LOBBY_MAX_ROOMS, LOBBY_ROOM_TTL_MS, openLobby, type Lobby, type LobbyOptions, type LobbyTransport } from "../lobby/index.js";
import { parseListing, parseReply } from "../lobby/messages.js";

const realSetTimeout = globalThis.setTimeout;
const pause = (ms = 5) => new Promise<void>(resolve => { realSetTimeout(resolve, ms); });
/** Signing uses real Web Crypto, so wait in real time while the lobby's clock is faked. */
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i++) { if (check()) return; await pause(); }
  throw new Error("Condition not reached");
}
const idle = () => pause(60);

/** In-memory network: rooms by name, sender IDs set by the hub like a real transport does. */
class Hub {
  rooms = new Map<string, Map<string, RoomEventHandler>>();
  sent: { room: string; from: string; to: string | null; bytes: Uint8Array }[] = [];
  disable = new Map<string, () => void>();
  deliver(room: string, from: string, to: string | null, bytes: Uint8Array) {
    this.sent.push({ room, from, to, bytes });
    for (const [id, handler] of this.rooms.get(room) ?? []) if (id !== from && (to === null || to === id)) handler(0, from, bytes);
  }
  transport(selfId: string, engine = "0.8.0"): LobbyTransport {
    return {
      selfId, engine,
      join: async (room, onEvent, onDisabled) => {
        const members = this.rooms.get(room) ?? new Map<string, RoomEventHandler>();
        this.rooms.set(room, members);
        members.set(selfId, onEvent);
        this.disable.set(selfId, onDisabled);
        for (const [id, handler] of members) if (id !== selfId) { handler(2, selfId, null); onEvent(2, id, null); }
        return { send: (to, bytes) => this.deliver(room, selfId, to, bytes), leave: () => { members.delete(selfId); } };
      },
    };
  }
}
const ROOM = "mistseed/lobby/v1/game/1/0.8.0";
const TOKEN = "A".repeat(22);

let hub: Hub;
let lobbies: Lobby[];
let alice: DidIdentity, bob: DidIdentity, carol: DidIdentity;
async function open(peerId: string, signer: DidIdentity, options: Partial<LobbyOptions> = {}, engine?: string) {
  const lobby = await openLobby({ app: "game", signer, transport: hub.transport(peerId, engine), ...options });
  lobbies.push(lobby);
  return lobby;
}
async function inject(signer: DidIdentity, from: string, type: string, body: JsonObject, { to = null as string | null, ts = Date.now(), peerId = from } = {}) {
  const bytes = new TextEncoder().encode(JSON.stringify(await signEnvelope(signer, { kind: "peer", type, body, ts, roomId: ROOM, peerId, toPeerId: to })));
  hub.deliver(ROOM, from, to, bytes);
  return bytes;
}
const listing = (over: JsonObject = {}): JsonObject => ({ id: TOKEN, mode: "duel", title: "Hi", capacity: 4, open: 3, ...over });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.spyOn(console, "debug").mockImplementation(() => {});
  hub = new Hub();
  lobbies = [];
  [alice, bob, carol] = await Promise.all([createDidIdentity(), createDidIdentity(), createDidIdentity()]);
});
afterEach(() => { for (const lobby of lobbies) lobby.close(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("room list", () => {
  it("announces nothing until a room is hosted, and never the match room", async () => {
    const a = await open("a", alice), b = await open("b", bob);
    vi.advanceTimersByTime(30_000);
    await idle();
    expect(hub.sent).toHaveLength(0);
    const room = a.host({ capacity: 4, mode: "duel", title: "Come in" });
    await until(() => b.rooms().length === 1);
    expect(b.rooms()[0]).toMatchObject({ id: room.id, host: alice.did, hostPeerId: "a", mode: "duel", title: "Come in", capacity: 4, open: 3 });
    expect(a.rooms()).toEqual([]);
    expect(new TextDecoder().decode(hub.sent[0]!.bytes)).not.toContain(room.roomId);
  });

  it("re-announces to newcomers after the minimum gap", async () => {
    const a = await open("a", alice);
    a.host({ capacity: 2 });
    await until(() => hub.sent.length === 1);
    const b = await open("b", bob);
    await idle();
    expect(b.rooms()).toEqual([]);
    vi.advanceTimersByTime(2_000);
    await until(() => b.rooms().length === 1);
  });

  it("drops a closed room at once and a silent one after the TTL", async () => {
    const onChange = vi.fn();
    const a = await open("a", alice), b = await open("b", bob, { onChange });
    const room = a.host({ capacity: 2 });
    await until(() => b.rooms().length === 1);
    room.close();
    await until(() => b.rooms().length === 0);
    await inject(carol, "c", "mistseed:lobby-announce", listing());
    await until(() => b.rooms().length === 1);
    onChange.mockClear();
    vi.advanceTimersByTime(LOBBY_ROOM_TTL_MS + 10_000);
    expect(onChange).toHaveBeenCalled();
    expect(b.rooms()).toEqual([]);
  });

  it("ignores an announcement that is older than the close", async () => {
    const b = await open("b", bob);
    const now = Date.now();
    await inject(alice, "a", "mistseed:lobby-close", { id: TOKEN }, { ts: now });
    await idle();
    await inject(alice, "a", "mistseed:lobby-announce", listing(), { ts: now - 1 });
    await idle();
    expect(b.rooms()).toEqual([]);
  });

  it("separates engines and game versions", async () => {
    const a = await open("a", alice), other = await open("b", bob, {}, "0.7.1"), v2 = await open("c", carol, { version: "2" });
    a.host({ capacity: 2 });
    await until(() => hub.sent.length === 1);
    await idle();
    expect(other.rooms()).toEqual([]);
    expect(v2.rooms()).toEqual([]);
  });

  it("rejects forged senders, replays, tampering and malformed listings", async () => {
    const b = await open("b", bob);
    await inject(alice, "mallory", "mistseed:lobby-announce", listing(), { peerId: "a" });
    await inject(alice, "a", "mistseed:lobby-announce", listing({ open: 4 }));
    await inject(alice, "a", "mistseed:lobby-announce", listing({ title: "\u202Eevil" }));
    await inject(alice, "a", "mistseed:lobby-announce", listing(), { to: "b" });
    await idle();
    expect(b.rooms()).toEqual([]);
    const bytes = await inject(alice, "a", "mistseed:lobby-announce", listing());
    await until(() => b.rooms().length === 1);
    const seen = b.rooms()[0]!.lastSeenAt;
    vi.advanceTimersByTime(5_000);
    hub.deliver(ROOM, "a", null, bytes);
    hub.deliver(ROOM, "c", null, new TextEncoder().encode(new TextDecoder().decode(bytes).replace('"Hi"', '"Ho"')));
    await idle();
    expect(b.rooms()).toHaveLength(1);
    expect(b.rooms()[0]!.lastSeenAt).toBe(seen);
  });

  it("limits messages per peer and keeps listed rooms when the list is full", async () => {
    const b = await open("b", bob);
    const now = Date.now();
    for (let i = 0; i < 12; i++) await inject(alice, "noisy", "mistseed:lobby-announce", listing({ open: i < 10 ? 3 : 0 }), { ts: now + i });
    await until(() => b.rooms().length === 1);
    await idle();
    expect(b.rooms()[0]!.open).toBe(3);
    for (let i = 0; i < LOBBY_MAX_ROOMS + 5; i++) await inject(alice, `p${i}`, "mistseed:lobby-announce", listing());
    await until(() => b.rooms().length === LOBBY_MAX_ROOMS);
    await idle();
    expect(b.rooms()).toHaveLength(LOBBY_MAX_ROOMS);
    expect(b.rooms().some(room => room.hostPeerId === "noisy")).toBe(true);
  });

  it("shows the person behind a granted device and hides blocked people", async () => {
    const grant = await issueGrant(alice, { aud: bob.did, rel: "device", use: "profile", res: "*" });
    const blocked = new Set<string>();
    const host = await open("a", bob, { grant }), viewer = await open("c", carol, { isBlocked: did => blocked.has(did) });
    host.host({ capacity: 2 });
    await until(() => viewer.rooms().length === 1);
    expect(viewer.rooms()[0]!.host).toBe(alice.did);
    blocked.add(alice.did);
    expect(viewer.rooms()).toEqual([]);
  });
});

describe("seats", () => {
  it("gives a seat, confirms it with a peer proof and updates the open count", async () => {
    const a = await open("a", alice), b = await open("b", bob);
    const room = a.host({ capacity: 3 });
    await until(() => b.rooms().length === 1);
    const joined = await b.join(b.rooms()[0]!);
    expect(joined).toEqual({ ok: true, roomId: room.roomId, host: alice.did, hostPeerId: "a", holdMs: 30_000 });
    expect(room.seats()).toEqual([{ peerId: "b", person: bob.did, claimed: false }]);

    const proof = await signPeerProof(bob, { room: room.roomId, peerId: "b" });
    const player = await verifyPeerProof(proof, { room: room.roomId, peerId: "b" });
    expect(room.claim({ peerId: "b", person: player!.did })).toBe(true);
    expect(room.claim({ peerId: "b", person: carol.did })).toBe(false);
    expect(room.claim({ peerId: "c", person: carol.did })).toBe(false);
    vi.advanceTimersByTime(120_000);
    expect(room.seats()).toEqual([{ peerId: "b", person: bob.did, claimed: true }]);
    await until(() => b.rooms()[0]?.open === 1);
    vi.advanceTimersByTime(10_000); // a new rate window after the burst above
    room.release("b");
    vi.advanceTimersByTime(2_000);
    await until(() => b.rooms()[0]?.open === 2);
  });

  it("gives the last seat to one guest and reuses it when the hold lapses", async () => {
    const a = await open("a", alice), b = await open("b", bob), c = await open("c", carol);
    const room = a.host({ capacity: 2, holdMs: 5_000 });
    await until(() => b.rooms().length === 1 && c.rooms().length === 1);
    const target = b.rooms()[0]!;
    const results = await Promise.all([b.join(target), c.join(target)]);
    expect(results.filter(r => r.ok)).toHaveLength(1);
    expect(results.find(r => !r.ok)).toEqual({ ok: false, reason: "full" });
    const winner = results[0]!.ok ? { peerId: "b", person: bob.did } : { peerId: "c", person: carol.did };
    vi.advanceTimersByTime(5_000);
    expect(room.claim(winner)).toBe(false);
    expect((await (results[0]!.ok ? c : b).join(target)).ok).toBe(true);
  });

  it("returns the same seat when a guest asks again", async () => {
    const a = await open("a", alice), b = await open("b", bob);
    const room = a.host({ capacity: 2 });
    await until(() => b.rooms().length === 1);
    const target = b.rooms()[0]!;
    expect(await b.join(target)).toEqual(await b.join(target));
    expect(room.seats()).toHaveLength(1);
  });

  it("refuses blocked guests and closed rooms, and keeps seats claimable after closing", async () => {
    const a = await open("a", alice, { isBlocked: did => did === carol.did }), b = await open("b", bob), c = await open("c", carol);
    const room = a.host({ capacity: 3 });
    await until(() => b.rooms().length === 1 && c.rooms().length === 1);
    const target = b.rooms()[0]!;
    expect(await c.join(target)).toEqual({ ok: false, reason: "refused" });
    expect((await b.join(target)).ok).toBe(true);
    room.close();
    expect(await b.join(target)).toEqual({ ok: false, reason: "closed" });
    expect(room.claim({ peerId: "b", person: bob.did })).toBe(true);
    expect(() => a.host({ capacity: 2 })).not.toThrow();
  });

  it("accepts a reply only from the listed host", async () => {
    const b = await open("b", bob);
    await inject(alice, "a", "mistseed:lobby-announce", listing());
    await until(() => b.rooms().length === 1);
    const result = b.join(b.rooms()[0]!, { timeoutMs: 5_000 });
    await until(() => hub.sent.some(m => m.from === "b"));
    const { body } = JSON.parse(new TextDecoder().decode(hub.sent.find(m => m.from === "b")!.bytes)) as { body: { req: string } };
    const reply = { id: TOKEN, req: body.req, ok: true, roomId: `mistseed/match/v1/game/${TOKEN}`, holdMs: 1_000 };
    await inject(carol, "c", "mistseed:lobby-reply", reply, { to: "b" });
    await inject(carol, "a", "mistseed:lobby-reply", reply, { to: "b" });
    await inject(alice, "a", "mistseed:lobby-reply", { ...reply, roomId: "tc-private-room" }, { to: "b" });
    await idle();
    vi.advanceTimersByTime(5_000);
    expect(await result).toEqual({ ok: false, reason: "timeout" });
  });
});

describe("lifecycle", () => {
  it("closes: withdraws the room, settles joins and leaves the lobby", async () => {
    const a = await open("a", alice), b = await open("b", bob);
    a.host({ capacity: 2 });
    await until(() => b.rooms().length === 1);
    const waiting = a.join({ id: TOKEN, host: carol.did, hostPeerId: "c" });
    a.close();
    a.close();
    expect(await waiting).toEqual({ ok: false, reason: "lobby-closed" });
    await until(() => b.rooms().length === 0 && !hub.rooms.get(ROOM)!.has("a"));
    expect(() => a.host({ capacity: 2 })).toThrow("closed");
    expect(await a.join({ id: TOKEN, host: carol.did, hostPeerId: "c" })).toEqual({ ok: false, reason: "lobby-closed" });
    hub.disable.get("b")!();
    expect(hub.rooms.get(ROOM)!.size).toBe(0);
  });

  it("validates options", async () => {
    await expect(open("a", alice, { app: "x".repeat(65) })).rejects.toThrow(RangeError);
    await expect(open("a", alice, { version: "a/b" })).rejects.toThrow(RangeError);
    const a = await open("a", alice);
    for (const capacity of [1, 65, 2.5]) expect(() => a.host({ capacity })).toThrow(RangeError);
    expect(() => a.host({ capacity: 2, mode: "a b" })).toThrow(TypeError);
    expect(() => a.host({ capacity: 2, title: "x".repeat(81) })).toThrow(TypeError);
    expect(() => a.host({ capacity: 2, holdMs: 0 })).toThrow(RangeError);
    a.host({ capacity: 2 });
    expect(() => a.host({ capacity: 2 })).toThrow("Already hosting");
  });

  it("bounds what a message may contain", () => {
    expect(parseListing(listing({ extra: 1 }))).toEqual(listing());
    for (const bad of [{ id: "x" }, { mode: "" }, { title: 1 }, { capacity: 1 }, { open: -1 }] as JsonObject[]) expect(parseListing(listing(bad))).toBeNull();
    expect(parseReply({ id: TOKEN, req: TOKEN, ok: false, reason: "other" }, "p/")).toBeNull();
    expect(parseReply({ id: TOKEN, req: TOKEN, ok: true, roomId: `p/${TOKEN}`, holdMs: 120_001 }, "p/")).toBeNull();
  });
});
