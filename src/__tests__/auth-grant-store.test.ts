import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { grantsToRenew, issueGrant, loadGrantFor, saveGrants, SHARED_GRANTS_KEY, type GrantV1 } from "../auth/index.js";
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
