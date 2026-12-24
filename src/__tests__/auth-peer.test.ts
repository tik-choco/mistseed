import { describe, expect, it } from "vitest";
import {
  createAuthGossip, createPeer, createSessionMemory, createStatePublisher, issueGrant, issueState, issueSuccession, nextRootCommitment, nodeIdsForDid,
  SESSION_MEMORY_KEY, STATE_RENEW_MS, STATE_RETRY_MS, StateStore,
  type AuthGossip, type AuthLink, type GrantPurpose, type PeerPolicy, type SessionPurpose, type StateV1,
} from "../auth/index.js";
import { didKeyFromEd25519PublicKey } from "../identity/didKey.js";
import { dummySigner } from "./auth-vectors.js";

const [me, alice, phone, bob, mallory, spare] = [await dummySigner(1), await dummySigner(2), await dummySigner(3), await dummySigner(4), await dummySigner(5), await dummySigner(6)];
const now = 1_800_000_000_000, MINUTE = 60_000;

function peerWith(dids: Partial<Record<SessionPurpose, string>>, policy: Partial<PeerPolicy> = {}) {
  const store = policy.store ?? new StateStore([me.did]);
  let at = now;
  const peer = createPeer("room", { did: use => dids[use] }, { self: me.did, store, now: () => at, ...policy });
  return { peer, store, dids, setTime: (t: number) => { at = t; } };
}
const device = (use: GrantPurpose, res = "*", root = alice, aud = phone.did) => issueGrant(root, { aud, rel: "device", use, res, nbf: now });
const guest = (use: GrantPurpose, res = "*", aud = bob.did, lim?: { period: "day"; max_requests: number }) => issueGrant(me, { aud, rel: "guest", use, res, nbf: now, lim });
const text = JSON.stringify;

describe("peer.person and peer.can", () => {
  it("knows nobody without a session", async () => {
    const { peer } = peerWith({}, { allow: () => true });
    expect([peer.holder, peer.person, peer.can("chat")]).toEqual([undefined, undefined, false]);
    await expect(peer.present(text(await device("chat")))).rejects.toMatchObject({ reason: "audience" });
  });

  it("does not accept a session of another purpose", () => {
    const { peer } = peerWith({ chat: alice.did }, { allow: () => true });
    expect(peer.can("chat")).toBe(true);
    for (const use of ["profile", "ai", "tunnel", "file-sign", "agreement"] as const) expect(peer.can(use)).toBe(false);
  });

  it("applies a rule for the person to their device, for the granted purpose and room only", async () => {
    const { peer, dids } = peerWith({ chat: phone.did, profile: phone.did, capability: phone.did }, { allow: who => who === alice.did });
    expect([peer.person, peer.can("chat")]).toEqual([phone.did, false]);
    await peer.present(text(await device("chat", "room")));
    expect([peer.holder, peer.person, peer.can("chat"), peer.can("profile"), peer.can("chat", "post", "elsewhere")]).toEqual([phone.did, alice.did, true, false, false]);
    dids.chat = undefined;
    expect([peer.person, peer.can("chat")]).toEqual([phone.did, false]);
  });

  it("stops at expiry, revocation and succession without a new session", async () => {
    const store = new StateStore([me.did, alice.did]), next = await nextRootCommitment(spare.did);
    const { peer, setTime } = peerWith({ chat: phone.did, capability: phone.did }, { store, allow: who => who === alice.did });
    const grant = await device("chat");
    await peer.present(text(grant));
    expect(peer.can("chat")).toBe(true);
    setTime(grant.exp);
    expect(peer.can("chat")).toBe(false);
    setTime(now);
    await store.add(await issueState(alice, undefined, { revokeDevices: [{ did: phone.did }], next }, now), now);
    expect([peer.can("chat"), peer.person]).toEqual([false, phone.did]);

    const direct = peerWith({ chat: alice.did }, { store, allow: () => true }).peer;
    expect(direct.can("chat")).toBe(true);
    await store.add(await issueSuccession(spare, { predecessor: alice.did, at: now }, now), now);
    expect(direct.can("chat")).toBe(false);
  });

  it("lets a guest act as themselves, only on a trusted permission", async () => {
    const { peer } = peerWith({ ai: bob.did, escrow: bob.did, capability: bob.did });
    await peer.present(text(await guest("ai")));
    await peer.present(text(await guest("escrow", "room/*")));
    expect([peer.person, peer.can("ai")]).toEqual([bob.did, true]);
    expect([peer.can("escrow"), peer.can("escrow", "read"), peer.can("escrow", "read", "room/a"), peer.can("escrow", "read", "other/a")]).toEqual([false, false, true, false]);

    const stranger = peerWith({ ai: bob.did, capability: bob.did }).peer;
    await stranger.present(text(await issueGrant(alice, { aud: bob.did, rel: "guest", use: "ai", res: "*", nbf: now })));
    expect(stranger.can("ai")).toBe(false);
  });

  it("refuses a limited grant unless the app counts usage", async () => {
    const limited = text(await guest("ai", "*", bob.did, { period: "day", max_requests: 1 }));
    const plain = peerWith({ ai: bob.did, capability: bob.did }).peer;
    await plain.present(limited);
    expect(plain.can("ai")).toBe(false);
    let left = 1;
    const counting = peerWith({ ai: bob.did, capability: bob.did }, { withinLimits: () => left > 0 }).peer;
    await counting.present(limited);
    expect(counting.can("ai")).toBe(true);
    left = 0;
    expect(counting.can("ai")).toBe(false);
  });

  it("lets deny rules win for the device, the person and the issuers", async () => {
    for (const denied of [phone.did, alice.did]) {
      const { peer } = peerWith({ chat: phone.did, capability: phone.did }, { allow: () => true, deny: did => did === denied });
      await peer.present(text(await device("chat")));
      expect(peer.can("chat")).toBe(false);
    }
  });

  it("does not take another device's or an altered grant", async () => {
    const { peer } = peerWith({ chat: mallory.did, capability: mallory.did }, { allow: who => who === alice.did });
    const grant = await device("chat");
    await expect(peer.present(text(grant))).rejects.toMatchObject({ reason: "audience" });
    await expect(peer.present(text({ ...grant, aud: mallory.did }))).rejects.toMatchObject({ reason: "signature" });
    await expect(peer.present(text({ v: 1, root: alice.did, leaf: mallory.did, iat: "", exp: "", sig: "" }))).rejects.toMatchObject({ reason: "schema" });
    expect([peer.person, peer.can("chat")]).toEqual([mallory.did, false]);
  });

  it("does not guess between two keys on one transport ID", () => {
    const { peer } = peerWith({ chat: alice.did, profile: mallory.did }, { allow: () => true });
    expect([peer.person, peer.can("chat"), peer.can("profile")]).toEqual([undefined, false, false]);
  });

  it("needs a fresh state record for a tunnel", async () => {
    const { peer, store } = peerWith({ tunnel: bob.did, capability: bob.did });
    await peer.present(text(await guest("tunnel", "tcp/localhost/22")));
    const ssh = () => peer.can("tunnel", "connect", "tcp/localhost/22");
    expect([peer.can("tunnel"), ssh()]).toEqual([false, false]);
    await store.add(await issueState(me, undefined, {}, now), now);
    expect(ssh()).toBe(true);
    await store.add(await issueState(me, undefined, { addDevices: [{ did: phone.did, kind: "browser" }] }, now), now);
    expect(ssh()).toBe(false);
  });
});

describe("session memory", () => {
  function memoryStorage() {
    const data = new Map<string, string>();
    return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  }
  it("derives both transport IDs", async () => {
    const did = didKeyFromEd25519PublicKey(Uint8Array.from({ length: 32 }, (_, i) => i));
    expect((await nodeIdsForDid(did)).k1).toBe("k190341b12c3cd96df257152606395ce69");
    expect((await nodeIdsForDid(did)).legacy).toMatch(/^[0-9a-f]{16}$/);
  });
  it("requires sessions of remembered peers, also after a reload and from another tab", async () => {
    const storage = memoryStorage(), one = createSessionMemory(storage), two = createSessionMemory(storage), { legacy, k1 } = await nodeIdsForDid(alice.did);
    expect(await one.remember(alice.did, "chat")).toBe(true);
    expect(await two.remember(bob.did, "ai")).toBe(true);
    const later = createSessionMemory(storage);
    expect([later.requires(legacy, "chat"), later.requires(k1, "chat"), later.requires(legacy, "ai"), later.requires((await nodeIdsForDid(bob.did)).k1, "ai")]).toEqual([true, true, false, true]);
  });
  it("requires sessions of everyone when the memory is damaged", async () => {
    const storage = memoryStorage();
    storage.data.set(SESSION_MEMORY_KEY, "{");
    const memory = createSessionMemory(storage);
    expect([memory.damaged, memory.requires("anyone", "chat"), await memory.remember(alice.did, "chat")]).toEqual([true, true, false]);
    memory.reset();
    expect([memory.damaged, memory.requires("anyone", "chat")]).toEqual([false, false]);
  });
});

describe("state gossip", () => {
  class Net {
    at = now;
    nodes = new Map<string, { gossip: AuthGossip; store: StateStore; conflicts: string[]; saves: number; links: Map<string, AuthLink> }>();
    #busy: Promise<unknown>[] = [];
    add(name: string, known: string[], relevant: (did: string) => string[] = () => known) {
      const store = new StateStore(known), conflicts: string[] = [];
      const node = { store, conflicts, saves: 0, links: new Map<string, AuthLink>(), gossip: undefined as unknown as AuthGossip };
      node.gossip = createAuthGossip({ store, relevantRoots: relevant, save: () => { node.saves++; }, onConflict: root => conflicts.push(root), now: () => this.at });
      this.nodes.set(name, node);
      return node;
    }
    link(a: string, b: string, dids: [string, string] = [bob.did, mallory.did]) {
      const x = this.nodes.get(a)!, y = this.nodes.get(b)!, early: [() => AuthLink | undefined, Uint8Array][] = [];
      let up = false;
      const to = (target: () => AuthLink | undefined) => (bytes: Uint8Array) => {
        if (up) this.#busy.push(target()!.receive(bytes)); else early.push([target, bytes]);
      };
      x.links.set(b, x.gossip.connect({ did: dids[1], send: to(() => y.links.get(a)) }));
      y.links.set(a, y.gossip.connect({ did: dids[0], send: to(() => x.links.get(b)) }));
      up = true;
      for (const [target, bytes] of early) this.#busy.push(target()!.receive(bytes));
    }
    unlink(a: string, b: string) { for (const [x, y] of [[a, b], [b, a]] as const) { this.nodes.get(x)!.links.get(y)!.close(); this.nodes.get(x)!.links.delete(y); } }
    async settle() { while (this.#busy.length) await Promise.all(this.#busy.splice(0)); }
  }
  const seqOf = (store: StateStore) => store.get(alice.did)?.latest.record.seq;

  it("passes a revocation on through a peer, saving first", async () => {
    const net = new Net(), a = net.add("a", [alice.did]), b = net.add("b", [alice.did]), c = net.add("c", [alice.did]);
    net.link("a", "b"); net.link("b", "c");
    await a.gossip.publish(await issueState(alice, undefined, { revokeDevices: [{ did: phone.did }] }, now));
    await net.settle();
    expect(c.store.get(alice.did)!.revokedDevices.has(phone.did)).toBe(true);
    expect([b.saves, c.saves]).toEqual([1, 1]);
  });

  it("catches up after a partition and does not go back to an old record", async () => {
    const net = new Net(), a = net.add("a", [alice.did]), b = net.add("b", [alice.did]);
    const first = await issueState(alice, undefined, {}, now), second = await issueState(alice, first, { revokeDevices: [{ did: phone.did }] }, now + 1);
    net.link("a", "b");
    await a.gossip.publish(first); await net.settle();
    net.unlink("a", "b");
    await a.gossip.publish(second); await net.settle();
    expect(seqOf(b.store)).toBe(1);
    net.link("b", "a"); await net.settle();
    expect(seqOf(b.store)).toBe(2);
    await b.links.get("a")!.receive(text({ t: "mist-auth", v: 1, type: "state", records: [text(first)] })); await net.settle();
    expect(seqOf(b.store)).toBe(2);
    expect(b.store.get(alice.did)!.revokedDevices.has(phone.did)).toBe(true);
  });

  it("lets both sides see a conflict that arose while they were apart", async () => {
    const net = new Net(), a = net.add("a", [alice.did]), b = net.add("b", [alice.did]), c = net.add("c", [alice.did]);
    await a.gossip.publish(await issueState(alice, undefined, {}, now));
    await b.gossip.publish(await issueState(alice, undefined, {}, now + 1));
    net.link("b", "c"); await net.settle();
    net.link("a", "b"); await net.settle();
    for (const node of [a, b, c]) {
      expect(node.conflicts).toEqual([alice.did]);
      expect(node.store.get(alice.did)!.evidence).toBeDefined();
    }
  });

  it("neither names nor hands out roots that do not concern the peer, and takes none it does not know", async () => {
    const net = new Net(), a = net.add("a", [alice.did, bob.did], () => [alice.did]), sent: any[] = [];
    await a.store.add(await issueState(bob, undefined, {}, now), now);
    const link = a.gossip.connect({ did: mallory.did, send: bytes => sent.push(JSON.parse(new TextDecoder().decode(bytes))) });
    await link.receive(text({ t: "mist-auth", v: 1, type: "want", roots: [bob.did, alice.did] }));
    await link.receive(text({ t: "mist-auth", v: 1, type: "state", records: [text(await issueState(mallory, undefined, {}, now)), "{", "[]"] }));
    await link.receive(text({ t: "mist-auth", v: 1, type: "have", states: [{ root: bob.did, seq: 9, digest: "0".repeat(64), conflict: [] }] }));
    a.gossip.tick();
    expect(text(sent)).not.toContain(bob.did);
    expect(a.store.isKnown(mallory.did)).toBe(false);
  });

  it("limits a flood but asks again for what it dropped", async () => {
    const net = new Net(), a = net.add("a", [alice.did]), sent: any[] = [];
    const link = a.gossip.connect({ did: bob.did, send: bytes => sent.push(JSON.parse(new TextDecoder().decode(bytes))) });
    let last: StateV1 | undefined;
    for (let i = 0; i < 7; i++) {
      last = await issueState(alice, last, {}, now + i);
      await link.receive(text({ t: "mist-auth", v: 1, type: "state", records: [text(last)] }));
    }
    expect(seqOf(a.store)).toBe(5);
    sent.length = 0;
    a.gossip.tick();
    expect(sent).toEqual([{ t: "mist-auth", v: 1, type: "want", roots: [alice.did] }]);
    net.at += 2 * MINUTE;
    await link.receive(text({ t: "mist-auth", v: 1, type: "state", records: [text(last)] }));
    expect(seqOf(a.store)).toBe(7);
  });

  it("ignores malformed messages and hands grants to the app", async () => {
    const grants: string[] = [], gossip = createAuthGossip({ store: new StateStore(), relevantRoots: () => [], save: () => undefined, onGrant: (did, grant) => { grants.push(did, grant); } });
    const link = gossip.connect({ did: bob.did, send: () => undefined });
    for (const bad of ["", "{", "[]", "{}", text({ t: "mist-auth", v: 2, type: "grant", grants: ["x"] }), text({ t: "mist-auth", v: 1, type: "constructor" }),
      text({ t: "mist-auth", v: 1, type: "grant", grants: ["x"], more: 1 }), text({ t: "mist-auth", v: 1, type: "grant", grants: Array(9).fill("x") }), "x".repeat(600_000)]) {
      await link.receive(bad);
    }
    expect(grants).toEqual([]);
    await link.receive(text({ t: "mist-auth", v: 1, type: "grant", grants: ["g"] }));
    expect(grants).toEqual([bob.did, "g"]);
  });

  it("publishes numbered records, renews them and resends undelivered ones", async () => {
    let at = now, saved: StateV1 | undefined, online = false;
    const published: number[] = [], gossip = { publish: async (r: StateV1) => { published.push(r.seq); return online; } } as unknown as AuthGossip;
    const publisher = createStatePublisher({
      signer: alice, gossip, deviceListDisclosed: true, load: async () => saved, save: async r => { saved = r; }, lock: run => run(), now: () => at,
    });
    expect(await publisher.needsNextRoot()).toBe(true);
    await publisher.tick();
    expect(published).toEqual([]);
    await publisher.update({ next: await nextRootCommitment(spare.did) });
    expect(await publisher.needsNextRoot()).toBe(false);
    await expect(publisher.update()).rejects.toMatchObject({ reason: "too-soon" });
    at += MINUTE; await publisher.tick();
    expect(published).toEqual([1]);
    at += STATE_RETRY_MS; online = true; await publisher.tick();
    at += STATE_RETRY_MS; await publisher.tick();
    expect(published).toEqual([1, 1]);
    at = now + STATE_RENEW_MS; await publisher.tick();
    expect([published, saved!.seq]).toEqual([[1, 1, 2], 2]);
  });
});
