import { describe, expect, it } from "vitest";
import {
  AuthError, issueGrant, issueState, issueSuccession, mistsignRevocation, nextRootCommitment, stateDigest, StateStore, STATE_DOMAIN, verifyGrant,
  type StateOutcome, type StateV1,
} from "../auth/index.js";
import { canonicalJson } from "../envelope/json.js";
import { signStringWithDidIdentity } from "../identity/didKey.js";
import { dummySigner, loadVectors } from "./auth-vectors.js";

type MergeInput = { knownRoots: string[]; now: number; records: string[] };
type Case = { id: string; anyOrder?: boolean; expected: unknown } & (
  { kind: "merge"; input: MergeInput } | { kind: "mistsign-revocation"; input: { record: string; dummySeedByte: number } });
const vectors = loadVectors<{
  keys: Record<string, { did: string; dummySeedByte: number }>;
  signing: { input: StateV1; signingString: string; signature: string; digest: string };
  cases: Case[];
}>("auth-state-v1.json");
const refusal = (reason: string) => expect.objectContaining({ name: "AuthError", reason });

function view(store: StateStore) {
  const pairs = (map: ReadonlyMap<string, number>, key: string) => [...map].sort(([a], [b]) => a < b ? -1 : 1).map(([id, at]) => ({ [key]: id, at }));
  return Object.fromEntries(store.roots().map(root => {
    const state = store.get(root)!;
    return [root, {
      latestSeq: state.latest.record.seq, latestDigest: state.latest.digest, conflict: state.evidence !== undefined, ...store.succession(root),
      revokedDevices: pairs(state.revokedDevices, "did"), revokedGrants: pairs(state.revokedGrants, "id"),
    }];
  }));
}

async function merge({ knownRoots, now, records }: MergeInput) {
  const store = new StateStore(knownRoots), outcomes: Pick<StateOutcome, "outcome" | "digest">[] = [];
  for (const [index, record] of records.entries()) {
    try {
      const { outcome, digest } = await store.add(record, now);
      outcomes.push({ outcome, digest });
    } catch (error) {
      if (!(error instanceof AuthError)) throw error;
      return { result: { accepted: false, reason: error.reason, index }, store };
    }
  }
  return { result: { accepted: true, outcomes, stores: view(store) }, store };
}

function permutations<T>(items: T[]): T[][] {
  return items.length === 0 ? [[]] : items.flatMap((item, i) => permutations(items.filter((_, j) => j !== i)).map(rest => [item, ...rest]));
}

describe("State v1 vectors", () => {
  it.each(vectors.cases)("$id", async test => {
    if (test.kind === "mistsign-revocation") {
      let actual: unknown;
      try {
        const document = await mistsignRevocation(await dummySigner(test.input.dummySeedByte), test.input.record), { signature: _, ...body } = document;
        actual = { accepted: true, signingString: canonicalJson(body), document };
      } catch (error) {
        if (!(error instanceof AuthError)) throw error;
        actual = { accepted: false, reason: error.reason };
      }
      expect(actual).toEqual(test.expected);
      return;
    }
    const { result, store } = await merge(test.input);
    expect(result).toEqual(test.expected);
    // Nothing may get lost by saving and loading.
    expect(view(await StateStore.restore(JSON.parse(JSON.stringify(store))))).toEqual(view(store));
    if (!test.anyOrder) return;
    const stable = (s: StateStore) => Object.fromEntries(Object.entries(view(s)).map(([root, { latestSeq: _s, latestDigest: _d, ...rest }]) => [root, rest]));
    for (const records of permutations(test.input.records)) expect(stable((await merge({ ...test.input, records })).store)).toEqual(stable(store));
  });

  it("signs the fixture to the same bytes and digest", async () => {
    const { input, signingString, signature, digest } = vectors.signing, { sig, ...body } = input;
    const key = Object.values(vectors.keys).find(k => k.did === input.root)!;
    expect(STATE_DOMAIN + canonicalJson(body)).toBe(signingString);
    expect(await signStringWithDidIdentity(await dummySigner(key.dummySeedByte), signingString)).toBe(signature);
    expect(sig).toBe(signature);
    expect(await stateDigest(input)).toBe(digest);
  });
});

describe("issuing and keeping state records", async () => {
  const [alice, phone, spare, other] = [await dummySigner(1), await dummySigner(2), await dummySigner(3), await dummySigner(4)];
  const now = 1_800_000_000_000;
  const id = (n: number) => n.toString(16).padStart(32, "0");

  it("carries devices and revocations over, and never undoes them", async () => {
    const next = await nextRootCommitment(spare.did);
    const first = await issueState(alice, undefined, { addDevices: [{ did: phone.did, kind: "browser" }], next, revokeGrants: [{ id: id(1), at: now - 5 }, { id: id(2) }] }, now);
    const second = await issueState(alice, first, { revokeDevices: [{ did: phone.did }], revokeGrants: [{ id: id(1), at: now + 9 }], dropExpiredGrants: [id(2)] }, now + 10);
    expect(second).toMatchObject({ seq: 2, prev: await stateDigest(first), next, devices: [], revoked: { devices: [{ did: phone.did, at: now + 10 }], grants: [{ id: id(1), at: now - 5 }] } });
    await expect(issueState(alice, second, { addDevices: [{ did: phone.did, kind: "browser" }] }, now)).rejects.toEqual(refusal("revoked"));
    await expect(issueState(alice, second, { next: "0".repeat(64) }, now)).rejects.toEqual(refusal("next"));
    await expect(issueState(alice, undefined, { addDevices: [{ did: alice.did, kind: "native" }] }, now)).rejects.toEqual(refusal("schema"));
    await expect(issueState(phone, second, {}, now)).rejects.toEqual(refusal("root"));

    const store = new StateStore([alice.did]);
    expect((await store.add(first, now)).outcome).toBe("updated");
    expect((await store.add(second, now + 10)).outcome).toBe("updated");
    const taken = await issueSuccession(spare, { predecessor: alice.did, at: now + 5 }, now + 20);
    await store.add(taken, now + 20);
    expect(store.succession(alice.did)).toEqual({ successors: [spare.did], retiredAt: now + 5 });
    await expect(store.add(await issueSuccession(other, { predecessor: alice.did, at: 0 }, now), now)).rejects.toEqual(refusal("succession"));
  });

  it("remembers the revocations of records it no longer keeps", async () => {
    const store = new StateStore([alice.did]);
    let last = await issueState(alice, undefined, { revokeGrants: [{ id: id(7) }] }, now);
    await store.add(last, now);
    for (let i = 1; i <= 20; i++) {
      last = await issueState(alice, last, { dropExpiredGrants: [id(7)] }, now + i);
      await store.add(last, now + i);
    }
    expect(store.toJSON().roots[0]!.history.map(r => r.seq)).toEqual(Array.from({ length: 16 }, (_, i) => i + 6));
    expect((await StateStore.restore(JSON.parse(JSON.stringify(store)))).get(alice.did)!.revokedGrants.get(id(7))).toBe(now);
  });

  it("refuses every grant of a root with more revocations than it can remember", async () => {
    const store = new StateStore([alice.did]);
    let last: StateV1 | undefined;
    for (let batch = 0; batch < 9; batch++) {
      const known = last?.revoked.grants.map(g => g.id) ?? [];
      last = await issueState(alice, last, { dropExpiredGrants: known, revokeGrants: Array.from({ length: 128 }, (_, i) => ({ id: id(batch * 128 + i + 1) })) }, now);
      await store.add(last, now);
    }
    expect(store.get(alice.did)).toMatchObject({ overflow: true });
    expect(store.get(alice.did)!.revokedGrants.size).toBe(1024);
    const grant = await issueGrant(alice, { aud: phone.did, rel: "device", use: "chat", res: "*", nbf: now });
    await expect(verifyGrant(grant, { holder: phone.did, use: "chat", act: "post", res: "r", at: now }, store)).rejects.toEqual(refusal("revoked"));
  });

  it("does not start empty from damaged data", async () => {
    const store = new StateStore([alice.did]);
    await store.add(await issueState(alice, undefined, { revokeDevices: [{ did: phone.did }] }, now), now);
    const saved = () => JSON.parse(JSON.stringify(store));
    const root = (change: (r: any) => void) => { const s = saved(); change(s.roots[0]); return s; };
    for (const bad of [null, {}, "x", { ...saved(), v: 2 }, root(r => { r.devices = []; }), root(r => { r.devices[0][1] += 1; }), root(r => { r.history = []; }),
      root(r => { r.history[0].ts += 1; }), root(r => { r.root = other.did; }), root(r => { delete r.overflow; }), { ...saved(), roots: [...saved().roots, ...saved().roots] }]) {
      await expect(StateStore.restore(bad)).rejects.toEqual(refusal("store-damaged"));
    }
  });

  it("merges records that arrive at the same time", async () => {
    const store = new StateStore([alice.did]), first = await issueState(alice, undefined, {}, now), second = await issueState(alice, first, {}, now + 1);
    const outcomes = await Promise.all([second, first, second, first].map(record => store.add(record, now + 1)));
    expect(outcomes.map(o => o.outcome).sort()).toEqual(["duplicate", "duplicate", "stale", "updated"]);
    expect(store.get(alice.did)!.evidence).toBeUndefined();
  });

  it("ends a conflict only by the person's choice, and keeps both sides' revocations", async () => {
    const mine = await issueState(alice, undefined, { revokeGrants: [{ id: id(1) }] }, now), theirs = await issueState(alice, undefined, { revokeGrants: [{ id: id(2) }] }, now);
    const store = new StateStore([alice.did]);
    await store.add(theirs, now);
    expect(await store.add(mine, now)).toMatchObject({ outcome: "conflict", news: true });
    expect(store.recordsToShare(alice.did)).toHaveLength(2);
    expect(() => store.clearConflict(alice.did, "0".repeat(64))).toThrow(AuthError);
    store.clearConflict(alice.did, await stateDigest(mine));
    const state = store.get(alice.did)!;
    expect(state.evidence).toBeUndefined();
    expect(state.latest.record).toEqual(mine);
    expect(state.revokedGrants.size).toBe(2);
    expect((await store.add(theirs, now)).outcome).toBe("duplicate");
    expect((await store.add(await issueState(alice, mine, {}, now), now)).outcome).toBe("updated");
  });

  it("follows the issuers of a presented grant until it expires", async () => {
    const store = new StateStore(), grant = await issueGrant(alice, { aud: phone.did, rel: "device", use: "chat", res: "*", nbf: now });
    const record = await issueState(alice, undefined, {}, now);
    await expect(store.add(record, now)).rejects.toEqual(refusal("unknown-root"));
    expect(store.trackGrant([grant], now)).toBe(true);
    await store.add(record, now);
    store.prune(grant.exp - 1);
    expect(store.get(alice.did)).toBeDefined();
    store.prune(grant.exp);
    expect(store.isKnown(alice.did)).toBe(false);

    for (let i = 0; i < 256; i++) expect(store.trackGrant([{ ...grant, iss: `did:key:zdummy${i}` }], now)).toBe(true);
    expect(store.trackGrant([grant], now)).toBe(false);
    expect(store.trackGrant([grant], grant.exp)).toBe(true);
  });
});
