import { expect, it, vi } from "vitest";
import { createAvatarSource, sealAvatar } from "../avatar.js";
import { configureNode, setNetworkEnabled } from "../node.js";

const calls = vi.hoisted(() => ({
  load: vi.fn(), init: vi.fn(), get: vi.fn(), add: vi.fn(), pinned: vi.fn(), owned: vi.fn(),
  pinnedOwned: vi.fn(), pin: vi.fn(), unpin: vi.fn(),
}));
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
    storage_add_owned: calls.owned, storage_add_pinned_owned: calls.pinnedOwned,
    storage_pin: calls.pin, storage_unpin: calls.unpin,
  };
});

it("uses the shared node's storage lazily with no injected options", async () => {
  configureNode({ app: "test" });
  const source = createAvatarSource();
  const bytes = Uint8Array.of(1);
  await sealAvatar(bytes);
  expect(calls.load).not.toHaveBeenCalled();
  setNetworkEnabled(false);
  await expect(source.get("missing")).rejects.toThrow("Content is not available on this device");
  expect(calls.load).not.toHaveBeenCalled();
  setNetworkEnabled(true);
  calls.get.mockResolvedValue(bytes);
  calls.add.mockResolvedValue("added"); calls.pinned.mockResolvedValue("pinned");
  calls.owned.mockResolvedValue("owned"); calls.pinnedOwned.mockResolvedValue("pinned-owned");
  expect(await source.get("download")).toBe(bytes);
  expect(calls.get).toHaveBeenCalledExactlyOnceWith("download");
  expect(await source.publish("name", bytes)).toBe("added");
  expect(await source.publish("name", bytes, { pin: true })).toBe("pinned");
  expect(await source.publish("name", bytes, { fromVault: true })).toBe("owned");
  expect(await source.publish("name", bytes, { fromVault: true, pin: true })).toBe("pinned-owned");
  for (const store of [calls.add, calls.pinned, calls.owned, calls.pinnedOwned])
    expect(store).toHaveBeenCalledExactlyOnceWith("name", bytes);
  await source.retain("download"); await source.release("download");
  expect(calls.pin).toHaveBeenCalledExactlyOnceWith("download");
  expect(calls.unpin).toHaveBeenCalledExactlyOnceWith("download");
  expect(calls.init).toHaveBeenCalledOnce(); expect(calls.load).toHaveBeenCalledOnce();
});
