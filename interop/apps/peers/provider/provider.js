// The other side of a room for apps that only use shared AI models: shares one model, as the mistai apps do.
// `app:` resolves to the packages installed in the app under test.
import { createRoomConsumers, RoomProviderService } from "app:mistai";
import { configureNode, createSharedMistaiNode } from "app:mistseed";

configureNode({ app: "model-provider" });
const { room, model, music } = Object.fromEntries(new URLSearchParams(location.search));
const consumers = createRoomConsumers(createSharedMistaiNode, { nodeIdStorageKey: "provider-node" });
const service = new RoomProviderService({
  consumers,
  config: { v: 1, presets: [], defaultPresetId: "", network: { roomId: room }, updatedAt: new Date().toISOString(),
    defaultModel: { providerId: "api", model },
    providers: [
      { id: "room", label: "Room", baseUrl: `mist-network://${room}`, apiKey: "", enabled: true, models: [] },
      { id: "api", label: "API", baseUrl: new URL("/mock/v1", location.href).href, apiKey: "dummy", enabled: true, models: [model],
        ...music && { modelInfo: { [model]: { kind: "music" } } } },
    ] },
  roomProvide: { room: { enabled: true, shared: [{ providerId: "api", model }] } },
});
globalThis.provider = () => service.states.room;
