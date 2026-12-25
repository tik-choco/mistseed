import { describe, expect, it } from "vitest";
import {
  AuthError, BROWSER_DEFAULT_PURPOSES, encodeResourceSegment, GRANT_DOMAIN, GRANT_PURPOSES, grantNeedsRenewal, grantResource, issueGrant, StateStore, verifyGrant,
  type GrantRequest, type GrantV1,
} from "../auth/index.js";
import { canonicalJson } from "../envelope/json.js";
import { signStringWithDidIdentity, type DidSigner } from "../identity/didKey.js";
import { dummySigner, loadVectors } from "./auth-vectors.js";

type Case = { id: string; input: string; context: GrantRequest & { now: number; states: string[] }; expected: unknown };
const vectors = loadVectors<{
  keys: Record<string, { did: string; dummySeedByte: number }>;
  signing: { input: GrantV1; signingString: string; signature: string };
  cases: Case[];
  purposes: Record<string, { act: string[]; rel: string[]; maxMs: number; defaultMs: number; browserDefault: boolean }>;
}>("auth-grant-v1.json");
const DAY = 86_400_000;
const refusal = (reason: string) => expect.objectContaining({ name: "AuthError", reason });

describe("Grant v1 vectors", () => {
  it("has the purposes, lifetimes and defaults of the specification", () => {
    expect(Object.fromEntries(Object.entries(GRANT_PURPOSES).map(([use, { actions, guest, maxMs, defaultMs, browserDefault }]) =>
      [use, { act: actions, rel: guest ? ["device", "guest"] : ["device"], maxMs, defaultMs, browserDefault }]))).toEqual(vectors.purposes);
  });

  it.each(vectors.cases)("$id", async ({ input, context: { now, states, ...request }, expected }) => {
    const store = new StateStore(Object.values(vectors.keys).map(key => key.did));
    for (const state of states) await store.add(state, now);
    let actual: unknown;
    try {
      const { holder, person, authority } = await verifyGrant(input, request, store);
      actual = { accepted: true, identity: { holder, person, authority } };
    } catch (error) {
      if (!(error instanceof AuthError)) throw error;
      actual = { accepted: false, reason: error.reason };
    }
    expect(actual).toEqual(expected);
  });

  it("signs the fixture to the same bytes", async () => {
    const { input, signingString, signature } = vectors.signing, { sig, ...body } = input;
    const key = Object.values(vectors.keys).find(k => k.did === input.iss)!;
    expect(GRANT_DOMAIN + canonicalJson(body)).toBe(signingString);
    expect(await signStringWithDidIdentity(await dummySigner(key.dummySeedByte), signingString)).toBe(signature);
    expect(sig).toBe(signature);
  });
});

describe("issueGrant", async () => {
  const [alice, phone, bob, carol] = await Promise.all([1, 2, 3, 4].map(dummySigner)) as [DidSigner, DidSigner, DidSigner, DidSigner];
  const nbf = 1_800_000_000_000, store = new StateStore();
  const ask = (holder: string, use: GrantRequest["use"], act: string, res: string): GrantRequest => ({ holder, verifier: alice.did, use, act, res, at: nbf + 1, trustedRoots: [alice.did] });

  it("issues what verifyGrant accepts, sorted and with the default lifetime", async () => {
    const grant = await issueGrant(alice, { aud: bob.did, rel: "guest", use: "escrow", act: ["write", "read", "write"], res: grantResource("部屋/1", "slot"), nbf });
    expect(grant).toMatchObject({ act: ["read", "write"], exp: nbf + 7 * DAY, par: null, res: "%E9%83%A8%E5%B1%8B%2F1/slot" });
    await expect(verifyGrant(JSON.stringify(grant), ask(bob.did, "escrow", "read", grant.res), store)).resolves.toMatchObject({ person: bob.did, authority: alice.did });
    expect((await issueGrant(alice, { aud: phone.did, rel: "device", use: "agreement", res: "*", nbf })).exp).toBe(nbf + DAY);
  });

  it("passes on no more than it was given", async () => {
    const par = await issueGrant(alice, { aud: bob.did, rel: "guest", use: "escrow", act: ["read"], res: "room/*", nbf, to: [alice.did], lim: { period: "day", max_requests: 5 } });
    const give = (more: object) => issueGrant(bob, { aud: carol.did, rel: "device", use: "escrow", act: ["read"], res: "room/a", nbf, par, to: [alice.did], lim: { period: "day", max_requests: 5 }, ...more });
    const child = await give({});
    await expect(verifyGrant(child, ask(carol.did, "escrow", "read", "room/a"), store)).resolves.toMatchObject({ person: bob.did });
    for (const more of [{ act: ["write"] }, { res: "*" }, { ttlMs: 8 * DAY }, { nbf: nbf - 1 }, { to: undefined }, { to: [alice.did, bob.did] }, { lim: undefined }, { lim: { period: "day", max_requests: 6 } }, { lim: { period: "day", max_output_chars: 1 } }]) {
      await expect(give(more)).rejects.toEqual(refusal("attenuation"));
    }
    await expect(issueGrant(alice, { aud: carol.did, rel: "device", use: "escrow", act: ["read"], res: "room/a", nbf, par, to: [alice.did], lim: par.lim })).rejects.toEqual(refusal("attenuation"));
  });

  it("refuses to sign what a receiver would refuse", async () => {
    const good = { aud: phone.did, rel: "device", use: "chat", res: "*", nbf } as const;
    await expect(issueGrant(alice, { ...good, aud: alice.did })).rejects.toEqual(refusal("schema"));
    await expect(issueGrant(alice, { ...good, ttlMs: 15 * DAY })).rejects.toEqual(refusal("lifetime"));
    await expect(issueGrant(alice, { ...good, rel: "guest" })).rejects.toEqual(refusal("rel"));
    await expect(issueGrant(alice, { ...good, act: ["infer"] })).rejects.toEqual(refusal("unknown-action"));
    await expect(issueGrant(alice, { ...good, use: "mcp" as never })).rejects.toEqual(refusal("unknown-purpose"));
    await expect(issueGrant(alice, { ...good, res: "a b" })).rejects.toEqual(refusal("schema"));
  });

  it("knows when to renew and what a browser gets by default", async () => {
    const grant = { nbf: 0, exp: 100 };
    expect([50, 51].map(at => grantNeedsRenewal(grant, at))).toEqual([false, true]);
    expect(BROWSER_DEFAULT_PURPOSES).toEqual(["chat", "profile", "ai", "escrow"]);
  });

  it("encodes every resource segment the way the parser wants it", async () => {
    for (const text of ["*", "a*b", "a:b~c", "!'()", "日本 語", "100%"]) {
      await expect(issueGrant(alice, { aud: phone.did, rel: "device", use: "chat", res: encodeResourceSegment(text), nbf })).resolves.toBeTruthy();
    }
    expect(() => encodeResourceSegment("")).toThrow(AuthError);
  });
});
