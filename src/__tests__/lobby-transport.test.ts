import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { memoryStorage } from "./fixtures.js";

const fake = vi.hoisted(() => {
  class FakeNode {
    initialized = false;
    event: ((event: number, from: string, payload: unknown, room: string) => void) | undefined;
    init = async () => { this.initialized = true; };
    setConfig = () => true;
    onEvent = (handler: NonNullable<FakeNode["event"]>) => { this.event = handler; };
    leaveAllRooms = vi.fn(() => { this.initialized = false; });
    joinRoomAsync = vi.fn(async (_room: string) => {});
    isRoomJoined = () => false;
    leaveRoom = vi.fn();
    sendMessage = vi.fn();
    constructor() { state.node = this; }
  }
  const state = { node: undefined as FakeNode | undefined, FakeNode };
  return state;
});
vi.mock("@tik-choco/mistlib-web", () => ({ MistNode: fake.FakeNode, getVersion: async () => "0.8.0-test" }));
beforeEach(() => { vi.resetModules(); vi.stubGlobal("sessionStorage", memoryStorage()); });
afterEach(() => { vi.unstubAllGlobals(); });

it("runs a lobby on the shared node and closes it when networking is disabled", async () => {
  const api = await import("../node.js");
  const { openLobby } = await import("../lobby/index.js");
  const { createDidIdentity } = await import("../identity/didKey.js");
  api.configureNode({ app: "game" });
  const lobby = await openLobby({ app: "game", signer: await createDidIdentity() });
  const node = fake.node!, room = "mistseed/lobby/v1/game/1/0.8.0-test";
  expect(node.joinRoomAsync).toHaveBeenCalledWith(room);
  lobby.host({ capacity: 2 });
  await vi.waitFor(() => expect(node.sendMessage).toHaveBeenCalledWith(null, expect.any(Uint8Array), 2, room));
  const bytes = node.sendMessage.mock.calls[0]![1] as Uint8Array;
  expect(JSON.parse(new TextDecoder().decode(bytes))).toMatchObject({ roomId: room, peerId: api.currentNodeId(), type: "mistseed:lobby-announce" });
  api.setNetworkEnabled(false);
  expect(node.leaveAllRooms).toHaveBeenCalled();
  expect(() => lobby.host({ capacity: 2 })).toThrow("closed");
});

it("leaves the lobby room on close", async () => {
  const api = await import("../node.js");
  const { openLobby } = await import("../lobby/index.js");
  const { createDidIdentity } = await import("../identity/didKey.js");
  api.configureNode({ app: "game" });
  const lobby = await openLobby({ app: "game", signer: await createDidIdentity() });
  lobby.close();
  expect(fake.node!.leaveRoom).toHaveBeenCalledWith("mistseed/lobby/v1/game/1/0.8.0-test");
});
