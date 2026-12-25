import type { RoomSession, RoomSessionListener, RoomSessions, SessionPurpose } from "../auth/index.js";
import { nodeIdsForDid } from "../auth/index.js";

/** Rooms whose sessions already proved each DID, as a session library would report them. Nodes are named by DID. */
export class SessionNet {
  #nodes = new Map<string, { did: string; listeners: Set<RoomSessionListener> }>();
  #open = new Set<string>();
  #busy = 0;
  readonly sent: { from: string; to: string; purpose: SessionPurpose; text: string }[] = [];

  async add(did: string): Promise<{ node: string; sessions: RoomSessions; enter(): void; leave(): void }> {
    const node = (await nodeIdsForDid(did)).legacy, listeners = new Set<RoomSessionListener>();
    const key = (a: string, b: string, use: string) => [...[a, b].sort(), use].join("|");
    const later = (run: () => void) => { this.#busy++; queueMicrotask(() => { this.#busy--; run(); }); };
    const tell = (to: string, run: (l: RoomSessionListener) => void) => { for (const l of this.#nodes.get(to)?.listeners ?? []) run(l); };
    const session = (peer: string, purpose: SessionPurpose): RoomSession => ({ node: peer, purpose, did: this.#nodes.get(peer)!.did });
    const isOpen = (peer: string, use: SessionPurpose) => this.#nodes.has(node) && this.#nodes.has(peer) && this.#open.has(key(node, peer, use));
    const open = (peer: string, purpose: SessionPurpose) => {
      if (!this.#nodes.has(peer) || !this.#nodes.has(node)) throw new Error("no answer");
      if (isOpen(peer, purpose)) return;
      this.#open.add(key(node, peer, purpose));
      tell(node, l => l.established?.(session(peer, purpose)));
      tell(peer, l => l.established?.(session(node, purpose)));
    };
    return {
      node,
      sessions: {
        subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        did: (peer, use) => isOpen(peer, use) ? this.#nodes.get(peer)!.did : undefined,
        open: async (peer, use) => open(peer, use),
        send: (peer, purpose, data) => {
          this.sent.push({ from: did, to: this.#nodes.get(peer)?.did ?? peer, purpose, text: new TextDecoder().decode(data) });
          later(() => { try { open(peer, purpose); } catch { return; } tell(peer, l => l.message?.(session(node, purpose), data)); });
        },
      },
      enter: () => {
        this.#nodes.set(node, { did, listeners });
        for (const other of this.#nodes.keys()) if (other !== node) { tell(other, l => l.joined?.(node)); for (const l of listeners) l.joined?.(other); }
      },
      leave: () => {
        this.#nodes.delete(node);
        for (const k of [...this.#open]) if (k.includes(node)) this.#open.delete(k);
        for (const other of this.#nodes.keys()) { tell(other, l => l.left?.(node)); for (const l of listeners) l.left?.(other); }
      },
    };
  }

  /** Waits until nothing has been under way for a while; signature checks take real time. */
  async settle(): Promise<void> {
    for (let quiet = 0, seen = -1; quiet < 5;) {
      await new Promise(resolve => setTimeout(resolve, 4));
      if (this.#busy === 0 && this.sent.length === seen) quiet++; else quiet = 0;
      seen = this.sent.length;
    }
  }
}
