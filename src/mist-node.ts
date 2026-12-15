// Mirrors mistlib-web's numbering so pure modules need not import it.
export const EVENT_RAW = 0;
export const EVENT_PEER_CONNECTED = 2;
export const EVENT_PEER_DISCONNECTED = 3;
export const DELIVERY_RELIABLE = 0;
export const DELIVERY_UNRELIABLE_ORDERED = 1;
export const DELIVERY_UNRELIABLE = 2;
export const DELIVERY_RELIABLE_UNORDERED = 3;

/** mistlib delivery methods: reliable, unreliable-ordered, unreliable, reliable-unordered. */
export type MistDelivery = 0 | 1 | 2 | 3;

/** Structural transport handle; same shape as mistai's `MistNodeLike`, so handles are interchangeable. */
export interface MistNodeLike {
  init(): Promise<void>;
  onEvent(handler: (eventType: number, fromId: string, payload: unknown, roomId?: string) => void): void;
  joinRoom(roomId: string): void | Promise<void>;
  joinRoomAsync?(roomId: string): Promise<void>;
  /** No argument leaves every room this handle joined. */
  leaveRoom(roomId?: string): void;
  /** Called by mistai's `Network` with peerAuth; throws if this handle cannot use that wire id. */
  requireNodeId?(nodeId: string): void;
  sendMessage(toId: string | null | undefined, payload: Uint8Array, delivery?: MistDelivery, roomId?: string): void;
}
