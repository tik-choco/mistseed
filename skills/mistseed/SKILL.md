---
name: mistseed
description: Add @tik-choco/mistseed to a browser or Node.js app in the tik-choco P2P ecosystem, pick the right entry point (shared MistNode, DID identity, peer proofs, signed envelopes, user profiles, VRM avatars), pin compatible versions and verify the result. Use when asked to share one MistLib node per page, give an app the shared tik-choco DID, sign or verify tik-choco envelopes, profiles or peer proofs, or store VRM avatars. For raw MistLib networking without these contracts, use the MistLib skills instead.
---

# mistseed

mistseed is the headless foundation that tik-choco browser apps share: one MistNode per page,
the family discovery settings, a same-origin bus, one `did:key` across apps, and the protocol's
signed data contracts. The API reference is the [README](../../README.md); this skill tells you
which part to use and how to check it. If they disagree, the README and `package.json` win.

## 1. Pick entry points and install

Version facts for mistseed 0.3.1. Re-read `package.json` (`version`, `peerDependencies`) if the
repository is newer.

| Need | Import | Install |
| --- | --- | --- |
| Shared node, rooms, messages | `@tik-choco/mistseed/node` | `npm install --save-exact @tik-choco/mistseed@0.3.1 @tik-choco/mistlib-web@0.3.1-beta.7` |
| Shared DID with storage and device pairing | `@tik-choco/mistseed/identity` | same as above |
| DID, signing, delegation only | `@tik-choco/mistseed/identity/core` | `npm install --save-exact @tik-choco/mistseed@0.3.1` |
| Peer proofs, signed envelopes, profiles | `./peer`, `./envelope`, `./profile` | identity-only install is enough |
| VRM library and conditions of use | `./avatar/library` | identity-only install is enough |
| mistai on the shared node | `./mistai` | networking install, plus `@tik-choco/mistai` |

Rules:

- Pin exact versions. mistseed is before 1.0.
- `@tik-choco/mistlib-web@0.3.1-beta.7` loads MistLib engine 0.8.0-beta.6, the engine of the
  hosted MistLib demos. Every peer in a room must load the same engine version.
- Import the narrowest entry. The package root re-exports everything and needs mistlib-web types.

## 2. Start from the README

- Networking: copy the README [quick start](../../README.md#quick-start). Call `configureNode({ app })`
  once before anything else, `await ensureNode()`, `subscribeRoom` before `acquireRoom`, and
  `await lease.ready` before sending. On leaving, call the unsubscribe and `lease.release()`.
- Do not replace the node's `onEvent` / `onRawMessage` yourself; use `subscribeRoom`.
- Identity: `ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() })`. App names are
  1–128 ASCII letters, digits, `.`, `_` or `-`.
- Signed data: `signEnvelope` / `verifyEnvelope`, `buildProfileEnvelope` / `acceptProfileRecord`,
  `buildAvatarMessage` / `acceptAvatarMessage`. Keep the original signed JSON for relay.

## 3. Keep the security rules

- Verify peer proofs and peer envelopes with the real room and the sender ID the transport
  reported, never IDs claimed inside the message.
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
3. Report what you actually ran. Do not claim a networking check from the Node.js step alone.
