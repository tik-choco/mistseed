import { describe, expect, it } from "vitest";
import { AuthError, createAuthGossip, StateStore } from "../auth/index.js";
import { stateDigest } from "../auth/state.js";
import { parseAuthMessage, parseReopenMessage, REOPEN_REQUEST, type AuthMessage, type HaveEntry } from "../auth/message.js";
import type { StateV1 } from "../auth/index.js";
import { loadVectors } from "./auth-vectors.js";

type ParseCase = { id: string; kind: "parse" | "reopen"; input: { message: string; padTo?: number }; expected: unknown };
type ExchangeCase = {
  id: string; kind: "exchange"; expected: unknown;
  input: { knownRoots: string[]; sharedRoots: string[]; now: number; records: string[]; message: string | null };
};
type TakeoverCase = { id: string; kind: "takeover"; expected: unknown; input: { knownRoots: string[]; now: number; records: string[]; peer: string } };
const { cases } = loadVectors<{ cases: (ParseCase | ExchangeCase | TakeoverCase)[] }>("auth-message-v1.json");
const PEER = "did:key:z6Mko9hTggMwjSTEaJaPUfE6tqcy2xvU6BnNq3e3o8qVBiyH";

function parse(message: string | Uint8Array, kind: ParseCase["kind"] = "parse"): unknown {
  try {
    if (kind === "reopen") return { accepted: true, ...parseReopenMessage(message) };
    const read = parseAuthMessage(message);
    const items = read.type === "have" ? read.states : read.type === "want" ? read.roots : read.type === "state" ? read.records : read.grants;
    return { accepted: true, type: read.type, count: items.length };
  } catch (error) {
    if (!(error instanceof AuthError)) throw error;
    return { accepted: false, reason: error.reason };
  }
}

async function exchange({ knownRoots, sharedRoots, now, records, message }: ExchangeCase["input"]): Promise<unknown> {
  const store = new StateStore(knownRoots);
  for (const record of records) await store.add(record, now);
  let sent: AuthMessage[] = [];
  const link = createAuthGossip({ store, relevantRoots: () => sharedRoots, save: () => {}, now: () => now })
    .connect({ did: PEER, send: bytes => { sent.push(parseAuthMessage(bytes)); } });
  if (message !== null) {
    sent = [];
    await link.receive(new TextEncoder().encode(message));
  }
  const want = sent.flatMap(m => m.type === "want" ? m.roots : []).sort();
  if (message === null) {
    const have = sent.flatMap(m => m.type === "have" ? m.states : []).map((e): HaveEntry => ({ ...e, conflict: [...e.conflict].sort() }));
    expect(sent.filter(m => m.type === "have")).toHaveLength(1);
    return { accepted: true, have, want };
  }
  return { accepted: true, want, sends: await digestsOf(sent) };
}

async function digestsOf(sent: AuthMessage[]): Promise<Record<string, string[]>> {
  const sends: Record<string, string[]> = {};
  for (const raw of sent.flatMap(m => m.type === "state" ? m.records : [])) {
    const record = JSON.parse(raw) as StateV1;
    (sends[record.root] ??= []).push(await stateDigest(record));
  }
  for (const digests of Object.values(sends)) digests.sort();
  return sends;
}

/** What the peer is sent when it connects, or when its own record arrives while it is connected. */
async function takeover({ knownRoots, now, records, peer }: TakeoverCase["input"], connected: boolean): Promise<unknown> {
  const store = new StateStore(knownRoots), sent: AuthMessage[] = [];
  const gossip = createAuthGossip({ store, relevantRoots: () => [], save: () => {}, now: () => now });
  const connect = () => gossip.connect({ did: peer, send: bytes => { sent.push(parseAuthMessage(bytes)); } });
  const own = records.findIndex(r => (JSON.parse(r) as StateV1).root === peer), split = connected && own >= 0 ? own : records.length;
  for (const record of records.slice(0, split)) await store.add(record, now);
  const later = records.slice(split);
  const link = connect();
  if (later.length) await link.receive(new TextEncoder().encode(JSON.stringify({ t: "mist-auth", v: 1, type: "state", records: later })));
  const sends = await digestsOf(sent);
  // Asking for every root afterwards gets the same answer.
  sent.length = 0;
  await link.receive(new TextEncoder().encode(JSON.stringify({ t: "mist-auth", v: 1, type: "want", roots: store.roots() })));
  expect(await digestsOf(sent)).toEqual(sends);
  return { accepted: true, sends };
}

describe("auth-message-v1.json", () => {
  it.each(cases.filter((c): c is ParseCase => c.kind === "parse" || c.kind === "reopen"))("$kind $id", ({ id, kind, input: { message, padTo = 0 }, expected }) => {
    const bytes = new TextEncoder().encode(message);
    const padded = new Uint8Array(Math.max(bytes.length, padTo)).fill(0x20);
    padded.set(bytes);
    if (id === "reopen-request") expect(JSON.stringify(REOPEN_REQUEST)).toBe(message);
    expect(parse(padded, kind)).toEqual(expected);
    expect(parse(new TextDecoder().decode(padded), kind)).toEqual(expected);
  });

  it.each(cases.filter(c => c.kind === "exchange"))("exchange $id", async ({ input, expected }) => {
    expect(await exchange(input)).toEqual(expected);
  });

  it.each(cases.filter(c => c.kind === "takeover"))("takeover $id", async ({ input, expected }) => {
    expect(await takeover(input, false)).toEqual(expected);
    expect(await takeover(input, true)).toEqual(expected);
  });

  it("runs every case", () => expect(cases.every(c => ["parse", "exchange", "takeover", "reopen"].includes(c.kind))).toBe(true));

  it("counts bytes, not characters, and takes only a string as type", () => {
    const text = JSON.stringify({ t: "mist-auth", v: 1, type: "grant", grants: ["あ".repeat(200_000)] });
    expect(parse(text)).toEqual({ accepted: false, reason: "size" });
    expect(parse('{"t":"mist-auth","v":1,"type":["want"],"roots":[]}')).toEqual({ accepted: false, reason: "schema" });
  });
});
