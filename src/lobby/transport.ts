import { acquireRoom, currentNodeId, ensureNode, onNetworkDisabled, subscribeRoom, type RoomEventHandler } from "../node.js";
import type { MistDelivery } from "../mist-node.js";

export interface LobbyConnection {
  /** `null` broadcasts to the lobby. */
  send(toId: string | null, bytes: Uint8Array, delivery: MistDelivery): void;
  leave(): void;
}

/** What a lobby needs from the network. The default is the page's shared node. */
export interface LobbyTransport {
  selfId: string;
  /** Engine version. Part of the lobby's room name, because different engines cannot play together. */
  engine: string;
  join(roomId: string, onEvent: RoomEventHandler, onDisabled: () => void): Promise<LobbyConnection>;
}

/** Needs configureNode() first, like every use of the shared node. */
export async function sharedLobbyTransport({ timeoutMs = 30_000 }: { timeoutMs?: number } = {}): Promise<LobbyTransport> {
  const node = await ensureNode();
  const { getVersion } = await import("@tik-choco/mistlib-web");
  return {
    selfId: currentNodeId(),
    engine: await getVersion(),
    async join(roomId, onEvent, onDisabled) {
      const unsubscribe = subscribeRoom(roomId, onEvent);
      const offDisabled = onNetworkDisabled(onDisabled);
      let lease: ReturnType<typeof acquireRoom> | undefined;
      const leave = () => { offDisabled(); unsubscribe(); lease?.release(); };
      try {
        lease = acquireRoom(roomId, { timeoutMs });
        await lease.ready;
      } catch (error) { leave(); throw error; }
      return { send: (toId, bytes, delivery) => node.sendMessage(toId, bytes, delivery, roomId), leave };
    },
  };
}
