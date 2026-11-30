<div align="center">

# mistseed

**Headless app foundation for browser apps on mistlib.**

[![npm](https://img.shields.io/npm/v/@tik-choco/mistseed?logo=npm&logoColor=white&label=npm&color=cb3837)](https://www.npmjs.com/package/@tik-choco/mistseed)
[![license](https://img.shields.io/badge/license-MPL--2.0-blue)](LICENSE)

English · [日本語](README.ja.md) · [简体中文](README.zh.md)

</div>

---

`@tik-choco/mistseed` is a headless TypeScript foundation for browser apps in the tik-choco P2P ecosystem. It shares one MistNode per page, the family discovery namespace, a same-origin notification bus, a DID identity and room-bound peer proofs. It has no UI or framework dependency.

## Features

|  |  |
| --- | --- |
| **One node per page** | Every part of an app shares a single MistNode, with room leases and per-room event routing |
| **Shared discovery** | The family's signaling settings, so apps in the family find each other's peers |
| **Notification bus** | Same-origin publish/subscribe over localStorage, BroadcastChannel and window events |
| **DID identity** | One Ed25519 `did:key` shared across apps, with device delegation and code-based pairing |
| **Peer proofs** | Bind a DID to a room and transport peer ID, verified against what the transport reports |
| **mistai adapter** | Use the shared node as a `createNode` factory for `@tik-choco/mistai` |

## Install

```sh
npm install @tik-choco/mistseed @tik-choco/mistlib-web
```

The optional peer dependency `@tik-choco/mistlib-web` 0.3.1-beta.4 or compatible 0.3.x is needed for shared-node networking. Identity-only consumers can install just `@tik-choco/mistseed` and import `@tik-choco/mistseed/identity/core`, which uses Web Crypto Ed25519 and Web Storage without the mistlib browser runtime or types. The package root (`.`) also requires `@tik-choco/mistlib-web` types.

## Quick start

```ts
import { configureNode, ensureNode, acquireRoom, subscribeRoom, currentNodeId,
  createSharedBus, ensureSharedDidIdentity, nodeStorageBackend, signPeerProof
} from "@tik-choco/mistseed";
const app = "my-app", room = "demo";
configureNode({ app });
const node = await ensureNode();
const off = subscribeRoom(room, (event, from, payload) => console.log(event, from, payload));
const lease = acquireRoom(room);
await lease.ready;
const identity = await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() });
const proof = await signPeerProof(identity, { room, peerId: currentNodeId() });
const payload = new TextEncoder().encode(JSON.stringify(proof));
node.sendMessage(null, payload, 0, room);
createSharedBus(app).publish("activity", "", { did: proof.did });
// On room exit: off(); lease.release();
```

## `./node`

- `configureNode({ app, nodeIdKey?, config?, onReady?, onError? })` — call before obtaining a node or node ID. Configuration locks on first use. `config` is shallow-merged over `mistSignalingConfig()`; `onReady(node)` can be async and runs on every successful initialization. Do not await `ensureNode()` from within the hook. `onError(error)` observes initialization failures in the current enabled generation (not cancellations); it does not replace the original rejection.
- `ensureNode()` lazily loads and initializes the single real node; concurrent calls await the same initialization. `currentNodeId()` returns its session-storage-backed, per-tab ID (in-memory fallback if storage is blocked).
- `subscribeRoom(roomId, handler)` returns an unsubscribe function. Only events tagged with that room reach it; unattributed topology hints become `(4, "", null)` refreshes, not data. Do not replace the node's `onEvent`/`onRawMessage` slot yourself.
- After `ensureNode()`, `acquireRoom(roomId)` returns a lease `{ ready: Promise<void> | null, release(): void }`. Await `ready` before sending. Release is idempotent; the last lease leaves an owned room, but never a room the node already joined independently. `acquireExtraRoom(node, roomId)` is the lower-level structural helper.
- Networking starts enabled. `setNetworkEnabled(false)` calls `onNetworkDisabled(callback)` listeners in reverse registration order, invalidates pending initialization/leases and tears down the node with `leaveAllRooms()`. Re-enable before calling `ensureNode()` again. Call the unsubscribe returned by `onNetworkDisabled` when no longer interested.
- `toBytes(payload)` normalizes typed views, ArrayBuffers and valid byte arrays, or returns `null`.

## `./mistai`

Pass optional `{ raw, connected, disconnected }` event codes as the second argument to `createSharedMistaiNode` to match the consumer's constants; omitted codes use mistlib's values, and other event types are ignored.

`MistNodeLike` is a structural transport interface, the same shape as `@tik-choco/mistai`'s, so handles work with either package. `EVENT_RAW`, `EVENT_PEER_CONNECTED`, `EVENT_PEER_DISCONNECTED` and `DELIVERY_*` mirror mistlib-web's values. Pass `createSharedMistaiNode` as a `createNode` factory (mistai's `Network`, or `pairWithDevice`). Each call returns a fresh `MistNodeLike` handle over the shared node, not a separate engine. The requested ID is ignored in favor of `currentNodeId()`. Handles share room leases, route events and sends by room, and buffer up to 32 outgoing messages per room during asynchronous joins. Leaving a handle never tears down other consumers.

## `./signaling`

`mistSignalingConfig()` returns a fresh copy of the canonical family's discovery settings. The public salt and invite code are not credentials. Override transport options via `configureNode`; overriding signaling itself must retain matching discovery settings if interoperability is wanted.

## `./bus`

`createSharedBus(appName)` returns `publish(topic, cid, meta)`, `read(topic)` and `subscribe(topic, callback)` (returns unsubscribe). The caller resolves CIDs; use `""` when metadata is inline. Subscribers read the latest record and may be notified more than once via the local event, BroadcastChannel and storage event. `read` returns `null` for missing/invalid records. App names are 1–128 ASCII letters, digits, dots, underscores or hyphens, starting with a letter or digit.

## `./manifest`

`writeAppManifest({ app, version?, busVersion?, publishes, consumes, reads })` stamps `v: 1` and `updatedAt`. `readAppManifest(app)` and `listAppManifests()` read valid records. Manifests are self-reported capabilities, not authorization. `BUS_VERSION` from `./bus` is a diagnostic version.

## `./identity`

Choose the entry point according to your needs:

- `@tik-choco/mistseed/identity/core` (`./identity/core`) exports the pure did:key, signing (including `DidSigner`), delegation, signed wire, pairing and delegation store primitives. It does not require `@tik-choco/mistlib-web`; low-level pairing accepts a caller-provided transport.
- `@tik-choco/mistseed/identity` (`./identity`) re-exports the core primitives and adds shared identity storage, node-backed storage and pairing helpers. Install `@tik-choco/mistlib-web` when using this convenience entry.

`ensureSharedDidIdentity({ app, backend?, storage?, legacyKeys? })` resolves the shared CID record when a backend is supplied, then the app's own mirror and legacy keys, then generates a DID. It best-effort persists the result and writes the mirror. With no backend, resolution is local-only. `legacyKeys` replaces the default migration list, not the app's own mirror. `getStoredDidIdentity({ app, storage? })` reads that mirror synchronously; optional storage is a `getItem`/`setItem` implementation.

`await nodeStorageBackend({ retrieve? })` supplies `storage_add`/`storage_get` through the shared node, returning `undefined` if unavailable. A custom `retrieve(cid)` can use an application's download queue. The persisted identity contains the private key: keep it within the same-origin storage trust boundary; never put its CID or record on the notification bus or on the wire.

`pairWithDevice({ code, leaf, app, timeoutMs?, createNode? })` runs the did-delegation.md pairing exchange with a device holding the root key (for example `mistl key pair`), verifies the delegation for `leaf`, saves it and returns it. `createNode` defaults to `createSharedMistaiNode`. `pairWithMistl` is an alias. `pairingError(error)` maps failures to `"code" | "timeout" | "rejected" | "network" | "failed"`.

`./identity/core` contains the canonical TypeScript implementation of `did-identity.md` and `did-delegation.md`. Its DID identity, delegation and pairing primitives are wire-compatible with `@tik-choco/mistai/identity` (a compatibility test covers both directions) and with mistl's Rust port:

- did:key — `createDidIdentity`, `parseStoredDidIdentity`, `publicDidIdentity`, `signStringWithDidIdentity`, `verifyStringWithDid`, `publicKeyMultibaseFromEd25519`, `didKeyFromEd25519PublicKey`, `didKeyFromPublicKeyMultibase`, `ed25519PublicKeyFromDidKey`, `isEd25519DidKey`; types `DidIdentity`, `PublicDidIdentity`.
- Delegation — `DelegationV1`, `delegationSigningPayload`, `signDelegation`, `verifyDelegation`, `parseDelegation`, `stableStringify`.
- Shared store (localStorage `tc-shared-did-delegation-v1`) — `SHARED_DELEGATION_KEY`, `loadDelegation`, `saveDelegation`, `clearDelegation`, `loadDelegationFor`, `subscribeDelegation`.
- Signed wire — `signWireWithDelegation`, `verifyWire`, `resolveWireSender`, `ResolvedSender`.
- Pairing — `normalizePairingCode`, `formatPairingCode`, `generatePairingCode`, `pairingRoomId`, `pairingMacKey`, `computePairingMac`, `requestDelegation`, `RequestDelegationOptions`, `PairRequest`, `PairResponse`, `PairError`. Failures are `IdentityError`s with `code` `INVALID_PAIRING_CODE`, `PAIRING_TIMEOUT`, `PAIRING_REJECTED` (remote code in `details.code`), `PAIRING_INVALID_DELEGATION` or `JOIN_FAILED`.

`signStringWithDidIdentity`, `signDelegation`, `signWireWithDelegation` and `./peer`'s `signPeerProof` accept either a `DidIdentity` or a `DidSigner` (also exported as `PeerIdentitySigner`). A signer has a `did` and an async `sign(payload: Uint8Array): Promise<Uint8Array>` method returning a raw 64-byte Ed25519 signature. String payloads are encoded as UTF-8 and signatures remain unpadded base64url. Use `await didSignerFromIdentity(identity)` to reuse a cached, non-extractable private key imported from PKCS8, or `didSignerFromCryptoKey(did, privateKey)` to wrap an existing Ed25519 `CryptoKey` without exporting it. The caller must supply the DID corresponding to the signing key.

## `./peer`

`signPeerProof(identity, { room, peerId, context?, delegation? })` signs the binding. `verifyPeerProof(proof, { room, peerId, contexts? })` yields `{ did, leaf }` or `null`; use the real room and transport-supplied sender ID, not IDs claimed in the message. `parseWireDelegation` extracts bounded delegation fields; `proofDid` is for locally produced, previously verified delegations. `attachProof(profile, proof, { maxBytes? })` drops only the delegation when the combined JSON exceeds the default 7,800-byte budget. See [the peer-proof contract](docs/peer-proof.md).

For migration, sign using your legacy context and list the contexts you accept explicitly (for example `contexts: ["mistseed/peer-did/v1", "tc-linkai/peer-did/v1"]`). The root entry (`@tik-choco/mistseed`) re-exports every subpath.

## Compatibility

These modules implement the tik-choco protocol's existing data contracts; no wire versions or keys are renamed.

| Module | Contract / storage |
| --- | --- |
| `./node` | One page-wide MistNode; sessionStorage `${app}:node-id` (or `nodeIdKey`) |
| `./signaling` | Canonical discovery settings: `nostr_auto` mode (meets `nostr` peers; protocol reference still says `nostr`), public `tik-choco-v1` / `tik-choco-public-v1` invite pair; no storage |
| `./mistai` | `MistNodeLike` adapter (mistai-compatible shape); no additional storage keys |
| `./bus` | `SHARED_BUS.md` v1: localStorage `tc-shared-<topic>-v1`, BroadcastChannel `tc-shared-bus-v1`, window event `tc-shared-bus-local-update` |
| `./manifest` | `app-manifest.md` v1: localStorage `tc-app-manifest:<app>` |
| `./identity` | `did-identity.md`: localStorage `tc-shared-did-identity-cid-v1` and `${app}-did-identity-v1`; mistlib record stored under name `tc-shared`. Migration reads the eight legacy keys listed below. |
| `./identity/core` | `did-identity.md` and `did-delegation.md` v1 primitives: `tc-shared-did-delegation-v1` (localStorage) and the code-derived `tc-did-pair-…` pairing room; no mistlib-web dependency |
| `./peer` | Room/transport-peer proof from `did-identity.md`, generalized context; delegation v1; no storage |

Default legacy DID keys (read-only): `tc-linkai-did-identity-v1`, `tc-storage-did-identity-v1`, `tc-chat-did-identity-v1`, `tc-vrm-viewer-did-identity-v1`, `tc-news-did-identity-v1`, `tc-vrsns2-did-identity-v1`, `tc-town-did-identity-v1`, `tc-lingo-did-identity-v1`. Own mirrors are writable. Shared-bus and manifest values rely on the same-origin trust boundary; they are not signed.

## Development

`npm install`, `npm run build`, `npx tsc --noEmit`, `npm test`, `npm pack --dry-run`. `@tik-choco/mistai` is a devDependency used only by the compatibility test. Only compiled `dist`, README, LICENSE and package metadata are packed.

## Status

Under active development; the API is not yet stable before 1.0. Storage keys and wire formats follow the existing protocol contracts and are not renamed.

## License

[Mozilla Public License 2.0](LICENSE)
