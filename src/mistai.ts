import type { DeliveryMethod, MistNode } from "@tik-choco/mistlib-web";
import { EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW, type MistNodeLike } from "./mist-node.js";
import { acquireRoom, currentNodeId, ensureNode, networkEnabled, onNetworkDisabled, subscribeRoom, type RoomLease } from "./node.js";

type EventHandler = (eventType: number, fromId: string, payload: unknown, roomId?: string) => void;
type MistaiEvents = {
  raw?: number;
  connected?: number;
  disconnected?: number;
  /** Optional join deadline per room; a timed-out room is left and can be rejoined with joinRoom(). */
  joinTimeoutMs?: number;
};
type PendingSend = { toId: string | null | undefined; payload: Uint8Array; delivery?: number };
const MAX_PENDING_SENDS = 32;

class MistaiNodeHandle implements MistNodeLike {
  private node: MistNode | null = null;
  private stop: (() => void) | null = null;
  private handler: EventHandler | null = null;
  private readonly leases = new Map<string, RoomLease>();
  private readonly unsubscribes = new Map<string, () => void>();
  private readonly readyRooms = new Set<string>();
  private readonly pending = new Map<string, PendingSend[]>();
  private sendRoomId: string | null = null;
  private readonly events: Required<Omit<MistaiEvents, "joinTimeoutMs">>;
  private readonly joinTimeoutMs: number | undefined;

  constructor(events: MistaiEvents) {
    this.joinTimeoutMs = events.joinTimeoutMs;
    this.events = { raw: events.raw ?? EVENT_RAW, connected: events.connected ?? EVENT_PEER_CONNECTED, disconnected: events.disconnected ?? EVENT_PEER_DISCONNECTED };
  }

  async init(): Promise<void> {
    if (!networkEnabled()) throw new Error("Networking is disabled");
    this.node = await ensureNode();
    if (!networkEnabled()) throw new Error("Networking is disabled");
  }

  /** The page node has one wire id, so a required id must already be it. */
  requireNodeId(nodeId: string): void {
    if (nodeId !== currentNodeId()) throw new Error("shared page node id differs from the required DID-derived node id");
  }

  onEvent(handler: EventHandler): void { this.handler = handler; }

  joinRoom(roomId: string): void {
    if (!networkEnabled()) throw new Error("Networking is disabled");
    if (!this.node) throw new Error("joinRoom() called before init() resolved");
    if (!this.leases.has(roomId)) {
      const lease = acquireRoom(roomId, { timeoutMs: this.joinTimeoutMs });
      this.leases.set(roomId, lease);
      this.stop ??= onNetworkDisabled(() => this.leaveRoom());
      this.unsubscribes.set(roomId, subscribeRoom(roomId, (eventType, fromId, payload) => {
        const mapped = eventType === EVENT_RAW ? this.events.raw : eventType === EVENT_PEER_CONNECTED ? this.events.connected
          : eventType === EVENT_PEER_DISCONNECTED ? this.events.disconnected : undefined;
        if (mapped !== undefined) this.handler?.(mapped, fromId, payload, roomId);
      }));
      this.trackJoinCompletion(roomId, lease);
    }
    this.sendRoomId = roomId;
  }

  // Handles release only their own leases, never the page-wide real node.
  leaveRoom(roomId?: string): void {
    const rooms = roomId !== undefined ? [roomId] : [...this.leases.keys()];
    for (const room of rooms) {
      const lease = this.leases.get(room);
      if (!lease) continue;
      this.leases.delete(room);
      this.unsubscribes.get(room)?.();
      this.unsubscribes.delete(room);
      this.pending.delete(room);
      this.readyRooms.delete(room);
      if (this.sendRoomId === room) this.sendRoomId = [...this.leases.keys()].at(-1) ?? null;
      lease.release();
    }
    if (!this.leases.size) { this.stop?.(); this.stop = null; }
  }

  private trackJoinCompletion(roomId: string, lease: RoomLease): void {
    if (!lease.ready) { this.readyRooms.add(roomId); return; }
    void lease.ready.then(() => {
      if (this.leases.get(roomId) !== lease) return;
      this.readyRooms.add(roomId);
      this.flushPending(roomId);
    }).catch((error: unknown) => {
      if (this.leases.get(roomId) !== lease) return;
      this.leaveRoom(roomId);
      console.debug("mistseed: room join did not complete", roomId, error);
    });
  }

  private flushPending(roomId: string): void {
    const queued = this.pending.get(roomId);
    this.pending.delete(roomId);
    if (!queued || !this.node) return;
    for (const message of queued) {
      try { this.node.sendMessage(message.toId, message.payload, message.delivery as DeliveryMethod | undefined, roomId); }
      catch (error) { console.debug("mistseed: queued send failed after join", roomId, error); }
    }
  }

  sendMessage(toId: string | null | undefined, payload: Uint8Array, delivery?: number, roomId = this.sendRoomId ?? undefined): void {
    if (!networkEnabled() || !this.node || !roomId || !this.leases.has(roomId)) return;
    // Mistai announces immediately after joinRoom(); hold those sends until the join settles.
    if (!this.readyRooms.has(roomId)) {
      const queued = this.pending.get(roomId) ?? [];
      if (queued.length >= MAX_PENDING_SENDS) queued.shift();
      queued.push({ toId, payload, delivery });
      this.pending.set(roomId, queued);
      return;
    }
    try { this.node.sendMessage(toId, payload, delivery as DeliveryMethod | undefined, roomId); }
    catch (error) {
      if ((error instanceof Error ? error.message : String(error)).includes("Room not joined")) return;
      throw error;
    }
  }
}

/** The requested node id is bookkeeping only; every handle uses currentNodeId() on the wire. */
export function createSharedMistaiNode(_nodeId: string, events: MistaiEvents = {}): MistNodeLike {
  return new MistaiNodeHandle(events);
}

export * from "./mist-node.js";
