import type { MistNodeLike } from "../mist-node.js";

export class FakeMistNode implements MistNodeLike {
  readonly nodeId: string;
  handler: ((eventType: number, fromId: string, payload: unknown, roomId?: string) => void) | null = null;
  joinedRooms: string[] = [];
  leftRooms: (string | undefined)[] = [];
  sent: { toId: string | null | undefined; payload: Uint8Array; delivery?: number; roomId?: string }[] = [];
  constructor(nodeId: string) { this.nodeId = nodeId; }
  async init(): Promise<void> {}
  onEvent(handler: (eventType: number, fromId: string, payload: unknown, roomId?: string) => void): void { this.handler = handler; }
  joinRoom(roomId: string): void { this.joinedRooms.push(roomId); }
  leaveRoom(roomId?: string): void { this.leftRooms.push(roomId); }
  sendMessage(toId: string | null | undefined, payload: Uint8Array, delivery?: number, roomId?: string): void { this.sent.push({ toId, payload, delivery, roomId }); }
  emit(eventType: number, fromId: string, payload: unknown, roomId?: string): void { this.handler?.(eventType, fromId, payload, roomId); }
}
