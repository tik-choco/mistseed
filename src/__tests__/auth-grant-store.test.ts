import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  deviceStatus, grantsToRenew, issueGrant, issueState, issueSuccession, loadGrantFor, nextRootCommitment, readSavedGrants, saveGrants, SHARED_GRANTS_KEY,
  StateStore, type GrantPurpose, type GrantV1,
} from "../auth/index.js";
import { createDidIdentity, type DidIdentity } from "../identity/didKey.js";
import { memoryStorage } from "./fixtures.js";

beforeEach(() => { vi.stubGlobal("localStorage", memoryStorage()); });
afterEach(() => { vi.unstubAllGlobals(); });

it("keeps the newest 16 grants of an issuer and leaves the others alone", async () => {
  const [me, friend, noisy] = await Promise.all([createDidIdentity(), createDidIdentity(), createDidIdentity()]) as [DidIdentity, DidIdentity, DidIdentity];
  const now = Date.now();
  const give = (root: DidIdentity, res: string) => issueGrant(root, { aud: me.did, rel: "device", use: "chat", res, nbf: now });
  const saved = (iss: string) => (JSON.parse(localStorage.getItem(SHARED_GRANTS_KEY)!) as GrantV1[]).filter(g => g.iss === iss).map(g => g.res);
  expect(saveGrants([await give(friend, "home")], now)).toBe(true);
  for (let i = 0; i < 70; i++) saveGrants([await give(noisy, `room-${i}`)], now);
  expect(saved(noisy.did)).toEqual(Array.from({ length: 16 }, (_, i) => `room-${i + 54}`));
  expect(saved(friend.did)).toEqual(["home"]);

  // Issued again: replaces the old one and does not use up another place.
  const again = await give(noisy, "room-60");
  saveGrants([again], now);
  expect(saved(noisy.did)).toHaveLength(16);
  expect((await loadGrantFor(me.did, "chat", { res: "room-60", now }))?.id).toBe(again.id);
  expect(grantsToRenew(me.did, now)).toEqual([]);
});

it("keeps an expired grant for 30 days to show the state, but never hands it out", async () => {
  const [root, me] = await Promise.all([createDidIdentity(), createDidIdentity()]);
  const give = (use: "chat" | "ai", nbf: number) => issueGrant(root, { aud: me.did, rel: "device", use, res: "*", nbf });
  const start = 1_800_000_000_000, chat = await give("chat", start), DAY = 86_400_000;
  saveGrants([chat], start);
  const at29 = chat.exp + 29 * DAY, at31 = chat.exp + 31 * DAY;
  saveGrants([await give("ai", at29)], at29);
  expect(readSavedGrants().map(g => g.use).sort()).toEqual(["ai", "chat"]);
  expect(await loadGrantFor(me.did, "chat", { now: at29 })).toBeUndefined();
  expect(grantsToRenew(me.did, at29)).toEqual([]);
  expect(deviceStatus(me.did, { now: at29 })).toEqual({ state: "expired", root: root.did, exp: chat.exp, restore: "auto", uses: ["chat"] });
  saveGrants([await give("ai", at31)], at31);
  expect(readSavedGrants().map(g => g.use)).toEqual(["ai"]);
});

it("does not let expired grants push out live ones", async () => {
  const [root, me] = await Promise.all([createDidIdentity(), createDidIdentity()]);
  const start = 1_800_000_000_000, give = (res: string, ttlMs: number) => issueGrant(root, { aud: me.did, rel: "device", use: "chat", res, nbf: start, ttlMs });
  const live = await give("live", 14 * 86_400_000);
  saveGrants([live], start);
  saveGrants(await Promise.all(Array.from({ length: 16 }, (_, i) => give(`old-${i}`, 1_000))), start + 2_000);
  expect((await loadGrantFor(me.did, "chat", { res: "live", now: start + 2_000 }))?.id).toBe(live.id);
});

it("offers the return without pairing for chat, profile and escrow only, within 30 days, unless revoked", async () => {
  const [root, friend, me] = await Promise.all([createDidIdentity(), createDidIdentity(), createDidIdentity()]);
  const start = 1_800_000_000_000, DAY = 86_400_000, store = new StateStore([root.did]);
  const own = await Promise.all((["chat", "profile", "ai", "escrow"] as const).map(use =>
    issueGrant(root, { aud: me.did, rel: "device", use, res: "*", nbf: start })));
  saveGrants(own, start);
  const restore = (use: GrantPurpose, days: number) =>
    deviceStatus(me.did, { store, uses: [use], now: own.find(g => g.use === use)!.exp + days * DAY }).restore;
  expect(own.map(g => [g.use, restore(g.use, 29), restore(g.use, 31)])).toEqual([
    ["chat", "auto", "pair"], ["profile", "auto", "pair"], ["ai", "pair", "pair"], ["escrow", "auto", "pair"],
  ]);
  await store.add(await issueState(root, undefined, { revokeGrants: [{ id: own[3]!.id }] }, start), start);
  expect([restore("chat", 29), restore("escrow", 29)]).toEqual(["auto", "pair"]);

  // What another person let this device do is not theirs to bring back.
  vi.stubGlobal("localStorage", memoryStorage());
  const guest = await issueGrant(friend, { aud: me.did, rel: "guest", use: "escrow", res: "room/slot", nbf: start });
  saveGrants([guest], start);
  expect(deviceStatus(me.did, { uses: ["escrow"], now: guest.exp + DAY })).toEqual({ state: "none", uses: [] });
});

it("tells the state of this device from its grants and its root's record", async () => {
  const [root, spare, me] = await Promise.all([createDidIdentity(), createDidIdentity(), createDidIdentity()]);
  const start = 1_800_000_000_000, DAY = 86_400_000, store = new StateStore([root.did]);
  const state = (now: number, more: object = {}) => deviceStatus(me.did, { store, now, ...more });
  expect(state(start)).toEqual({ state: "none", uses: [] });
  const chat = await issueGrant(root, { aud: me.did, rel: "device", use: "chat", res: "*", nbf: start });
  const tunnel = await issueGrant(root, { aud: me.did, rel: "device", use: "tunnel", res: "*", nbf: start });
  saveGrants([chat, tunnel], start);
  expect(state(start + 7 * DAY).state).toBe("active");
  expect(state(start + 8 * DAY)).toMatchObject({ state: "expiring", exp: start + 14 * DAY });
  expect(state(start + 8 * DAY, { rootReachable: true }).state).toBe("active");
  expect(state(chat.exp)).toMatchObject({ state: "expired", restore: "auto" });
  expect(state(chat.exp + 31 * DAY)).toMatchObject({ state: "expired", restore: "pair" });
  // An expired tunnel matters only to an app that uses it.
  expect(state(start + 2 * DAY).state).toBe("active");
  expect(state(start + 2 * DAY, { uses: ["chat", "tunnel"] })).toEqual({ state: "expired", root: root.did, exp: tunnel.exp, restore: "confirm", uses: ["tunnel"] });

  const next = await nextRootCommitment(spare.did);
  const first = await issueState(root, undefined, { revokeGrants: [{ id: chat.id }], next }, start);
  await store.add(first, start);
  expect(state(start)).toMatchObject({ state: "expired", restore: "pair", uses: ["chat"] });
  const replaced = await StateStore.restore(JSON.parse(JSON.stringify(store)));
  await replaced.add(await issueSuccession(spare, { predecessor: root.did, at: start }, start), start);
  expect(deviceStatus(me.did, { store: replaced, now: start }).state).toBe("replaced");
  await store.add(await issueState(root, first, { revokeDevices: [{ did: me.did }] }, start + 1), start + 1);
  expect(state(start + 1).state).toBe("revoked");
});
