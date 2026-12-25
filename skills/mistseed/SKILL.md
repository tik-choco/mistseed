---
name: mistseed
description: Add @tik-choco/mistseed to a browser or Node.js app in the tik-choco P2P ecosystem, pick the right entry point (shared MistNode, DID identity, peer proofs, signed envelopes, user profiles, VRM avatars), pin compatible versions and verify the result. Also the single install for mistlib, mistai, mistvault, mistsign and mistlib-mcp. Use when asked to share one MistLib node per page, give an app the shared tik-choco DID, sign or verify tik-choco envelopes, profiles or peer proofs, or store VRM avatars. For MistLib API details, use the MistLib skills.
---

# mistseed

mistseed is the headless foundation that tik-choco browser apps share: one MistNode per page,
the family discovery settings, a same-origin bus, one `did:key` across apps, and the protocol's
signed data contracts. The API reference is the [README](../../README.md); this skill tells you
which part to use and how to check it. If they disagree, the README and `package.json` win.

## 1. Pick entry points and install

Version facts for mistseed 0.4.2. Re-read `package.json` (`version`, `dependencies`) if the
repository is newer.

```sh
npm install --save-exact @tik-choco/mistseed@0.4.2
```

This is the only install. mistlib, mistai, mistvault, mistsign and mistlib-mcp are regular dependencies.

| Need | Import |
| --- | --- |
| Shared node, rooms, messages | `@tik-choco/mistseed/node` |
| Shared DID with storage and device pairing | `@tik-choco/mistseed/identity` |
| DID and signing only | `@tik-choco/mistseed/identity/core` |
| Peer proofs, signed envelopes, profiles | `./peer`, `./envelope`, `./profile` |
| Grants, revocation, `peer.person` / `peer.can` | `createAuthRoom` from `./auth` (read [docs/auth.md](../../docs/auth.md) first) |
| Show that this device has to reconnect, pairing form | `./auth/elements` |
| VRM library and conditions of use | `./avatar/library` |
| Play time, play count and achievements, synced between devices (self-reported, not proof) | `./achievements` (read [docs/achievements.md](../../docs/achievements.md) before syncing or sharing) |
| Public room list and seats for games | `./lobby` (read [docs/lobby.md](../../docs/lobby.md) first) |
| Test the app's rooms in two real browsers | `checkRoom` from `./testing` (read [docs/room-check.md](../../docs/room-check.md)) |
| MistLib itself | `./mistlib` |
| mistai, also on the shared node | `./mistai` (`Network`, `createSharedMistaiNode`) and its subpaths |
| Encrypted vaults | `./mistvault` and its subpaths |
| Signatures, trust, agreements | `./mistsign` and its subpaths |
| MCP provider in the browser | `./mistlib-mcp`, with `fromMistseed` from `./mistlib-mcp/mistseed` |

Rules:

- Pin exact versions. mistseed is before 1.0.
- Do not install `@tik-choco/mistlib`, `mistlib-web`, `mistai`, `mistvault`, `mistsign` or
  `mistlib-mcp` next to mistseed. If the app already has them, uninstall them and import from the entries above; a second
  version would load a second engine.
- The bundled MistLib engine is 0.8.0-beta.6, the engine of the hosted MistLib demos. Every peer in
  a room must load the same engine version.
- Import the narrowest entry. The package root exports mistseed's own API, not the bundled libraries.
- Preact entries use the app's own `preact`; `./mistvault/testing` needs `vitest`.

## 2. Start from the README

- Networking: copy the README [quick start](../../README.md#quick-start). Call `configureNode({ app })`
  once before anything else, `await ensureNode()`, `subscribeRoom` before `acquireRoom`, and
  `await lease.ready` before sending. On leaving, call the unsubscribe and `lease.release()`.
- Do not replace the node's `onEvent` / `onRawMessage` / `onMediaEvent` yourself; use `subscribeRoom` and
  `subscribeRoomMedia`.
- The node ID is per tab by default. `configureNode({ app, nodeId })` also takes `"page"` (new on every load)
  or `{ did }` (needed for mistai's `peerAuth`; never the same DID in two open tabs).
- Identity: `ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() })`, or
  `ensureSharedDidSigner` to keep the private key non-extractable (read the
  [migration steps](../../docs/identity-key-store.md) first). App names are
  1–128 ASCII letters, digits, `.`, `_` or `-`.
- Signed data: `signEnvelope` / `verifyEnvelope`, `buildProfileEnvelope` / `acceptProfileRecord`,
  `buildAvatarMessage` / `acceptAvatarMessage`. Keep the original signed JSON for relay.

## 3. Keep the security rules

- Verify peer proofs and peer envelopes with the real room and the sender ID the transport
  reported, never IDs claimed inside the message.
- Audio and video: choose the recipients before publishing. Join the rooms, then call
  `registerLocalTrack(id, track, { publish: false })`, `setLocalTrackAudience(id, nodeIds)` and
  `publishLocalTrack(id)`, in this order. Authenticate a peer before adding its node ID; being in the room is not
  a permission. Before joining another room, unpublish; after joining, start again from the registration
  (README [`./node`](../../README.md#node)).
- The stored identity contains the private key. Never publish it or its CID on the bus or the wire.
- Bus records and manifests are unsigned and only trusted within the same origin.
- Do not rename storage keys or wire fields; they are shared with other tik-choco apps
  (README [Compatibility](../../README.md#compatibility)).

## 4. Verify

1. Identity-only entries run in Node.js 22 or later. In an ES module project:

   ```js
   import { createDidIdentity } from "@tik-choco/mistseed/identity/core";
   import { signPeerProof, verifyPeerProof } from "@tik-choco/mistseed/peer";
   const id = await createDidIdentity();
   const proof = await signPeerProof(id, { room: "demo", peerId: "peer-a" });
   console.log(await verifyPeerProof(proof, { room: "demo", peerId: "peer-a" }));
   ```

   Expect `{ did, leaf }` with the same `did:key`. A different room or peer ID must give `null`.
2. Networking needs a browser. Serve the app, open it in two tabs with the same `app` and room,
   and confirm each tab's `subscribeRoom` handler receives the other's message.
   To automate this, with a reload and leaving, use `checkRoom` from `./testing`.
3. Report what you actually ran. Do not claim a networking check from the Node.js step alone.
