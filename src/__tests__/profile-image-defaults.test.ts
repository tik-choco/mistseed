import { expect, it, vi } from "vitest";
import { createProfileImageSource } from "../profile/image.js";
import { configureNode } from "../node.js";

const calls = vi.hoisted(() => ({ load: vi.fn(), init: vi.fn(), get: vi.fn(), add: vi.fn(), pinned: vi.fn() }));
vi.mock("@tik-choco/mistlib-web", () => {
  calls.load();
  return {
    MistNode: class {
      initialized = false;
      async init() { calls.init(); this.initialized = true; }
      setConfig() { return true; }
      leaveAllRooms() { this.initialized = false; }
    },
    storage_get: calls.get, storage_add: calls.add, storage_add_pinned: calls.pinned,
  };
});

it("uses the shared node and pinned storage lazily, with no injected callbacks", async () => {
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 32, height: 32, close() {} })));
  try {
    configureNode({ app: "test" });
    const source = createProfileImageSource();
    expect(calls.load).not.toHaveBeenCalled();
    const bytes = Uint8Array.of(0xff, 0xd8, 0xff);
    calls.get.mockResolvedValue(bytes);
    calls.pinned.mockResolvedValue("pinned");
    calls.add.mockResolvedValue("added");
    expect(await source.get("image")).toEqual(bytes);
    expect(await source.publish("profile.jpg", bytes)).toBe("pinned");
    expect(await source.publish("profile.jpg", bytes, { pin: false })).toBe("added");
    expect(calls.get).toHaveBeenCalledExactlyOnceWith("image");
    expect(calls.pinned).toHaveBeenCalledExactlyOnceWith("profile.jpg", bytes);
    expect(calls.add).toHaveBeenCalledExactlyOnceWith("profile.jpg", bytes);
    expect(calls.init).toHaveBeenCalledOnce();
    expect(calls.load).toHaveBeenCalledOnce();
  } finally { vi.unstubAllGlobals(); }
});
