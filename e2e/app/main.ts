// The smallest app on ./node, built by Vite like the real ones.
import { DELIVERY_RELIABLE, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW } from "../../src/mist-node.js";
import { acquireRoom, configureNode, currentNodeId, ensureNode, subscribeRoom, toBytes } from "../../src/node.js";

configureNode({ app: "room-check" });
const received: string[] = [];
const peers = new Set<string>();
let leave = () => {};

const app = {
  received, leave: () => leave(),
  id: () => currentNodeId(),
  peers: () => [...peers],
  async join(room: string) {
    await ensureNode();
    const off = subscribeRoom(room, (event, from, payload) => {
      if (event === EVENT_PEER_CONNECTED) peers.add(from);
      if (event === EVENT_PEER_DISCONNECTED) peers.delete(from);
      if (event === EVENT_RAW) received.push(new TextDecoder().decode(toBytes(payload)!));
    });
    const lease = acquireRoom(room);
    leave = () => { off(); lease.release(); };
    await lease.ready;
  },
  async send(room: string, text: string) {
    (await ensureNode()).sendMessage(null, new TextEncoder().encode(text), DELIVERY_RELIABLE, room);
  },
};
declare global { interface Window { app: typeof app } }
window.app = app;
