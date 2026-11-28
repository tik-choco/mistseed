import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUS_VERSION, createSharedBus } from "../bus.js";
import { listAppManifests, readAppManifest, writeAppManifest } from "../manifest.js";
import { mistSignalingConfig } from "../signaling.js";
import { memoryStorage } from "./fixtures.js";

class FakeChannel extends EventTarget {
  static opened = new Set<FakeChannel>();
  static posted: { name: string; message: unknown }[] = [];
  name: string;
  constructor(name: string) { super(); this.name = name; FakeChannel.opened.add(this); }
  postMessage(message: unknown) {
    FakeChannel.posted.push({ name: this.name, message });
    for (const channel of FakeChannel.opened) if (channel !== this && channel.name === this.name) {
      channel.dispatchEvent(new MessageEvent("message", { data: message }));
    }
  }
  close() { FakeChannel.opened.delete(this); }
}

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("BroadcastChannel", FakeChannel);
  FakeChannel.opened.clear(); FakeChannel.posted = [];
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("shared bus v1", () => {
  it("uses the exact v1 record, channel and local event shapes", () => {
    expect(BUS_VERSION).toBe(1);
    const local = vi.fn(); window.addEventListener("tc-shared-bus-local-update", local);
    const writer = createSharedBus("new-app"), reader = createSharedBus("other-app"), listener = vi.fn();
    const off = reader.subscribe("docs", listener);
    writer.publish("docs", "cid-123", { title: "Draft", count: 2 });
    const raw = localStorage.getItem("tc-shared-docs-v1")!;
    const { updatedAt } = JSON.parse(raw) as { updatedAt: string };
    expect(new Date(updatedAt).toISOString()).toBe(updatedAt);
    const record = { cid: "cid-123", meta: { title: "Draft", count: 2 }, updatedAt, from: "new-app" };
    const message = { v: 1, type: "updated", topic: "docs", cid: "cid-123", from: "new-app", updatedAt };
    expect(raw).toBe(JSON.stringify(record)); expect(reader.read("docs")).toEqual(record);
    expect(local).toHaveBeenCalledOnce(); expect(local.mock.calls[0][0].detail).toEqual(message);
    expect(FakeChannel.posted).toEqual([{ name: "tc-shared-bus-v1", message }]);
    expect(listener.mock.calls).toEqual([[record], [record]]); // local + channel delivery are both permitted
    expect(FakeChannel.opened.size).toBe(1);
    off(); writer.publish("docs", "", { text: "inline" });
    expect(listener).toHaveBeenCalledTimes(2); expect(FakeChannel.opened.size).toBe(0);
    expect(reader.read("docs")?.cid).toBe("");
  });

  it("reads records and notifications produced by the vendored v1 contract", () => {
    const reader = createSharedBus("new-app"), listen = vi.fn();
    const off = reader.subscribe("docs", listen);
    const record = { cid: "", meta: { text: "from legacy" }, updatedAt: "2026-01-01T00:00:00.000Z", from: "tc-note" };
    const message = { v: 1, type: "updated", topic: "docs", cid: "", from: record.from, updatedAt: record.updatedAt };
    localStorage.setItem("tc-shared-docs-v1", JSON.stringify(record));
    expect(reader.read("docs")).toEqual(record);
    const channel = new FakeChannel("tc-shared-bus-v1");
    channel.postMessage({ ...message, v: 2 }); channel.postMessage({ ...message, topic: "other" });
    window.dispatchEvent(new CustomEvent("tc-shared-bus-local-update", { detail: { ...message, type: "bad" } }));
    window.dispatchEvent(Object.assign(new Event("storage"), { key: "tc-shared-other-v1" }));
    expect(listen).not.toHaveBeenCalled();
    channel.postMessage(message);
    window.dispatchEvent(new CustomEvent("tc-shared-bus-local-update", { detail: message }));
    window.dispatchEvent(Object.assign(new Event("storage"), { key: "tc-shared-docs-v1" }));
    expect(listen.mock.calls).toEqual([[record], [record], [record]]);
    off(); channel.postMessage(message); channel.close();
    expect(listen).toHaveBeenCalledTimes(3);
  });

  it("falls back to same-tab and storage notifications without BroadcastChannel", () => {
    vi.stubGlobal("BroadcastChannel", undefined);
    const bus = createSharedBus("generic-app"), callback = vi.fn();
    const off = bus.subscribe("topic", callback);
    bus.publish("topic", "", { value: 3 });
    expect(callback).toHaveBeenCalledExactlyOnceWith(bus.read("topic"));
    window.dispatchEvent(Object.assign(new Event("storage"), { key: "tc-shared-topic-v1" }));
    expect(callback).toHaveBeenCalledTimes(2); off();
  });

  it("rejects invalid app names and reads missing, malformed or blocked storage safely", () => {
    for (const invalid of ["", " ", "bad/name", "bad:app", "x\n", "a".repeat(129), null]) {
      expect(() => createSharedBus(invalid as string)).toThrow(/app name/);
    }
    const bus = createSharedBus("Generic.App_1");
    expect(bus.read("missing")).toBeNull();
    for (const raw of ["{", "null", "{}", '{"cid":"","meta":[],"updatedAt":"","from":"app"}']) {
      localStorage.setItem("tc-shared-test-v1", raw); expect(bus.read("test")).toBeNull();
    }
    vi.stubGlobal("localStorage", undefined); expect(bus.read("test")).toBeNull();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() => bus.publish("test", "", {})).not.toThrow();
  });
});

describe("app manifest v1", () => {
  it("stamps exact key and record shape, and lists only valid manifests", () => {
    const input = { app: "new-app", version: "1", busVersion: BUS_VERSION, publishes: ["docs"], consumes: [], reads: [] };
    writeAppManifest(input);
    const raw = localStorage.getItem("tc-app-manifest:new-app")!;
    const parsed = JSON.parse(raw);
    expect(parsed).toEqual({ ...input, v: 1, updatedAt: expect.any(String) });
    expect(readAppManifest("new-app")).toEqual(parsed);
    const legacy = { v: 1, app: "tc-note", publishes: [], consumes: ["docs"], reads: [], updatedAt: "2026-01-01T00:00:00.000Z" };
    localStorage.setItem("tc-app-manifest:tc-note", JSON.stringify(legacy));
    localStorage.setItem("tc-app-manifest:invalid", "{}"); localStorage.setItem("unrelated", JSON.stringify(legacy));
    expect(readAppManifest("invalid")).toBeNull(); expect(listAppManifests()).toEqual([parsed, legacy]);
  });

  it("never throws on missing or unavailable storage", () => {
    vi.stubGlobal("localStorage", undefined); vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(readAppManifest("app")).toBeNull(); expect(listAppManifests()).toEqual([]);
    expect(() => writeAppManifest({ app: "app", publishes: [], consumes: [], reads: [] })).not.toThrow();
  });
});

it("returns a fresh configuration matching the canonical signaling reference", () => {
  const canonical = { signaling: { mode: "nostr_auto", nostr: { relays: [], discoveryKind: 25049, messageKind: 25050, ttlSeconds: 600, inviteSalt: "tik-choco-v1", inviteCode: "tik-choco-public-v1" } } };
  const config = mistSignalingConfig(); expect(JSON.stringify(config)).toBe(JSON.stringify(canonical));
  config.signaling.nostr.relays.push("wss://example.invalid"); expect(mistSignalingConfig()).toEqual(canonical);
});
