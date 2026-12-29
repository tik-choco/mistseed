// Shares one file in a room, in the message format of tc-storage that tc-vrm-viewer receives.
import init, * as mist from "app:mistlib";
import { MIST_INVITE_CODE, MIST_INVITE_SALT } from "app:mistseed/signaling";

const { room } = Object.fromEntries(new URLSearchParams(location.search));
await init();
mist.init_with_config(`sender-${crypto.randomUUID()}`, JSON.stringify({ signaling: { mode: "nostr_auto",
  nostr: { relays: [], inviteSalt: MIST_INVITE_SALT, inviteCode: MIST_INVITE_CODE } } }));
mist.register_event_callback(() => {});
mist.join_room(room);
let clock = 0;
globalThis.share = (name, sender) => {
  const now = new Date().toISOString(), text = `dummy ${name}`;
  const envelope = { type: "file-share", from: "did:key:dummy", roomId: room, sentAt: now, clock: ++clock, senderProfile: { name: sender }, fileId: name, fileName: name,
    file: { id: name, name, mimeType: "model/gltf-binary", size: text.length, dataUrl: `data:model/gltf-binary;base64,${btoa(text)}`, checksum: name, createdAt: now, updatedAt: now } };
  mist.send_message("", new TextEncoder().encode(JSON.stringify(envelope)), 0);
};
