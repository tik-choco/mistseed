import { afterEach, expect, it, vi } from "vitest";
import { AVATAR_FETCH_TIMEOUT_MS, createAvatarSource, formatAvatarRef } from "../avatar.js";

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

afterEach(() => vi.useRealTimers());
const bytes = Uint8Array.of(1, 2), ref = formatAvatarRef("original", "A".repeat(43));

it("gives retries a fresh deadline while sharing the timed-out underlying transfer", async () => {
  vi.useFakeTimers();
  const gate = deferred<Uint8Array>(), fetch = vi.fn(() => gate.promise);
  const source = createAvatarSource({ fetch });
  const expired = source.get(ref).catch(error => error.message);
  await vi.advanceTimersByTimeAsync(AVATAR_FETCH_TIMEOUT_MS);
  expect(await expired).toMatch(/timed out/);
  const retry = source.get("original");
  await vi.advanceTimersByTimeAsync(1000);
  gate.resolve(bytes);
  expect(await retry).toBe(bytes);
  expect(await source.get(ref)).toBe(bytes);
  expect(fetch).toHaveBeenCalledExactlyOnceWith("original");
});

it("caches a late result after every caller has timed out, even after clear()", async () => {
  vi.useFakeTimers();
  const gate = deferred<Uint8Array>(), fetch = vi.fn(() => gate.promise);
  const source = createAvatarSource({ fetch, timeoutMs: 10 });
  const expired = source.get("late").catch(() => null);
  await vi.advanceTimersByTimeAsync(10);
  expect(await expired).toBeNull();
  source.clear();
  gate.resolve(bytes);
  await vi.advanceTimersByTimeAsync(0);
  expect(await source.get("late")).toBe(bytes);
  expect(fetch).toHaveBeenCalledOnce();
});

it("propagates a shared error to every caller and permits a retry after settlement", async () => {
  const gate = deferred<Uint8Array>(), fetch = vi.fn(() => gate.promise);
  const source = createAvatarSource({ fetch });
  const first = source.get("error").catch(error => error), second = source.get("error").catch(error => error);
  const error = new Error("unavailable");
  gate.reject(error);
  expect(await first).toBe(error); expect(await second).toBe(error);
  fetch.mockResolvedValueOnce(bytes);
  expect(await source.get("error")).toBe(bytes);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("uses configurable cache limits and keeps separate factory instances", async () => {
  const fetch = vi.fn(async () => bytes);
  const source = createAvatarSource({ fetch, cacheBytes: 4, maxEntries: 2 });
  const other = createAvatarSource({ fetch });
  await source.get("a"); await source.get("b"); await source.get("a"); await source.get("c");
  await source.get("a"); await source.get("b");
  expect(fetch.mock.calls).toHaveLength(4);
  await other.get("a");
  expect(fetch).toHaveBeenCalledTimes(5);
  source.clear();
  await source.get("a");
  expect(fetch).toHaveBeenCalledTimes(6);
  const noCache = createAvatarSource({ fetch, maxEntries: 0 });
  await noCache.get("a"); await noCache.get("a");
  expect(fetch).toHaveBeenCalledTimes(8);
});

it("forwards publish options, caches by content CID and skips vault-owned transfers", async () => {
  const fetch = vi.fn(async () => Uint8Array.of(3)), store = vi.fn(async () => ref);
  const source = createAvatarSource({ fetch, store });
  expect(await source.publish("avatar.tcav", bytes)).toBe(ref);
  expect(store).toHaveBeenCalledExactlyOnceWith("avatar.tcav", bytes, false, false);
  expect(await source.get("original")).toBe(bytes);
  expect(fetch).not.toHaveBeenCalled();
  source.clear();
  await source.publish("avatar.tcav", bytes, { pin: true, fromVault: true });
  expect(store).toHaveBeenLastCalledWith("avatar.tcav", bytes, true, true);
  expect(await source.get(ref)).toEqual(Uint8Array.of(3));
  expect(fetch).toHaveBeenCalledExactlyOnceWith("original");
});

it("uses only the local backend while networking is disabled and normalizes refs", async () => {
  const fetch = vi.fn(async () => bytes), pin = vi.fn(async () => {});
  const offlineGet = vi.fn(async (cid: string) => cid === "original" ? bytes : null), offlinePin = vi.fn(async () => {});
  const source = createAvatarSource({ fetch, pin, offlineGet, offlinePin, networkEnabled: () => false });
  expect(await source.get(ref)).toBe(bytes);
  expect(await source.get("original")).toBe(bytes);
  expect(offlineGet).toHaveBeenCalledExactlyOnceWith("original");
  await expect(source.get("missing")).rejects.toThrow("Content is not available on this device");
  await source.retain(ref); await source.release(ref);
  expect(offlinePin.mock.calls).toEqual([["original", true], ["original", false]]);
  expect(fetch).not.toHaveBeenCalled(); expect(pin).not.toHaveBeenCalled();
  const noLocal = createAvatarSource({ networkEnabled: () => false });
  await expect(noLocal.get("original")).rejects.toThrow("Content is not available on this device");
  await expect(noLocal.retain("original")).rejects.toThrow("Content is not available on this device");
});

it("serializes pins by content CID, even after both callers have timed out", async () => {
  vi.useFakeTimers();
  const gate = deferred<void>();
  const pin = vi.fn(async (cid: string, on: boolean) => { if (cid === "original" && on) await gate.promise; });
  const source = createAvatarSource({ pin, timeoutMs: 10 });
  const retain = source.retain(ref).catch(error => error.message), release = source.release("original").catch(error => error.message);
  await source.retain("independent");
  await vi.advanceTimersByTimeAsync(10);
  expect(await retain).toMatch(/timed out/); expect(await release).toMatch(/timed out/);
  expect(pin.mock.calls).toEqual([["original", true], ["independent", true]]);
  gate.resolve(undefined);
  await vi.advanceTimersByTimeAsync(0);
  expect(pin.mock.calls).toEqual([["original", true], ["independent", true], ["original", false]]);
});

it("serializes offline pins and selects the backend when a queued change starts, even after failure", async () => {
  const gate = deferred<void>();
  let online = true;
  const pin = vi.fn(() => gate.promise), offlinePin = vi.fn(async () => {});
  const source = createAvatarSource({ pin, offlinePin, networkEnabled: () => online });
  const first = source.retain(ref).catch(error => error), second = source.release("original");
  await Promise.resolve(); await Promise.resolve();
  expect(pin).toHaveBeenCalledExactlyOnceWith("original", true);
  online = false;
  gate.reject(new Error("offline"));
  expect(await first).toBeInstanceOf(Error);
  await second;
  expect(offlinePin).toHaveBeenCalledExactlyOnceWith("original", false);
});
