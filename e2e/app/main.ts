// The smallest app on ./node, built by Vite like the real ones.
import { DELIVERY_RELIABLE, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW } from "../../src/mist-node.js";
import { MEDIA_EVENT_TRACK_ADDED } from "../../src/mistlib.js";
import { acquireRoom, configureNode, currentNodeId, ensureNode, subscribeRoom, subscribeRoomMedia, toBytes } from "../../src/node.js";

configureNode({ app: "room-check" });
const received: string[] = [];
const peers = new Set<string>();
let leave = () => {};

// Two subscribers per room; "nobody" is a room this page never joins.
const tracks: Record<string, string[]> = {};
const watch = (name: string, room: string) => {
  const seen: string[] = tracks[name] = [];
  return subscribeRoomMedia(room, (event, { fromId, track }) => {
    if (event === MEDIA_EVENT_TRACK_ADDED && track.readyState === "live") seen.push(fromId);
  });
};

/** A picture that keeps moving, so it is sent all the time. */
const movingPicture = () => {
  const canvas = document.createElement("canvas"), context = canvas.getContext("2d")!;
  const timer = setInterval(() => { context.fillStyle = `hsl(${Date.now() % 360} 90% 50%)`; context.fillRect(0, 0, 300, 150); }, 50);
  return { track: canvas.captureStream(10).getVideoTracks()[0]!, stop: () => clearInterval(timer) };
};

const app = {
  tracks,
  /** Joins the room and records in `tracks.main` who sends it a track. */
  async joinWatching(room: string) {
    await ensureNode();
    watch("main", room);
    await app.join(room);
  },
  /** Publishes a picture in the order the README gives: register, choose the recipients, publish. */
  async publishTo(nodeIds: string[]) {
    const node = await ensureNode();
    node.registerLocalTrack("limited", movingPicture().track, { publish: false });
    node.setLocalTrackAudience("limited", nodeIds);
    node.publishLocalTrack("limited");
  },
  async setAudience(nodeIds: string[] | null) { (await ensureNode()).setLocalTrackAudience("limited", nodeIds); },
  /** Joins the room and a second one, and publishes a moving picture to both. */
  async joinWithMedia(room: string) {
    const node = await ensureNode(), side = `${room}-side`;
    const offs = [watch("main1", room), watch("main2", room), watch("side", side), watch("nobody", `${room}-nobody`)];
    await app.join(room);
    const lease = acquireRoom(side), leaveMain = leave;
    await lease.ready;
    const picture = movingPicture();
    node.registerLocalTrack("picture", picture.track);
    leave = () => { picture.stop(); offs.forEach(off => off()); lease.release(); leaveMain(); };
  },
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
