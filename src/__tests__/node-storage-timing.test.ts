import { expect, it, vi } from "vitest";
import { nodeStorageBackend } from "../identity.js";
import { configureNode } from "../node.js";

vi.mock("@tik-choco/mistlib-web", () => ({
  MistNode: class {
    initialized = false;
    async init() { this.initialized = true; }
    setConfig() { return true; }
  },
  storage_add: async () => "test-cid",
  storage_get: async () => undefined,
}));

it("locks the active node configuration when nodeStorageBackend is invoked", async () => {
  configureNode({ app: "first-app" });
  const pending = nodeStorageBackend();
  let configurationError: unknown;
  try { configureNode({ app: "second-app" }); }
  catch (error) { configurationError = error; }
  // Finish the in-memory node setup before asserting; no real transport runs.
  expect(await pending).toBeDefined();
  expect(configurationError).toBeInstanceOf(Error);
  expect((configurationError as Error).message).toMatch(/configuration is already in use/);
});
