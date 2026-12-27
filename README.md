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
| **DID identity** | One Ed25519 `did:key` shared across apps, with code-based pairing of devices |
| **Permissions** | Grants limited by purpose, resource and time, revocation without a server, and `peer.person` / `peer.can` |
| **Peer proofs** | Bind a DID to a room and transport peer ID, verified against what the transport reports |
| **One install** | mistlib, mistai, mistvault, mistsign and mistlib-mcp come with mistseed at versions tested together |
| **Public lobby** | List a game's public rooms and hold seats for guests, without a game server |
| **mistai adapter** | Use the shared node as a `createNode` factory for `@tik-choco/mistai` |

## Install

```sh
npm install --save-exact @tik-choco/mistseed@0.4.4
```

This one package is all an app installs. It brings mistlib, mistai, mistvault, mistsign and mistlib-mcp at fixed versions and exports them under `@tik-choco/mistseed/...`; see [Bundled libraries](#bundled-libraries). The bundled MistLib engine is 0.8.0-beta.10. Every peer in a room must load the same engine version.

If your app already installs any of these libraries, uninstall them and import them from mistseed instead. A second copy at another version would load a second engine, and mistlib supports only one active node per page.

Import only the entries you use. `@tik-choco/mistseed/identity/core`, for example, uses Web Crypto Ed25519 and Web Storage and never loads mistlib. The bus and the manifest do not initialize it either.

For AI agents: [llms.txt](llms.txt) summarizes the package, [skills/mistseed](skills/mistseed/SKILL.md) is an [Agent Skill](https://agentskills.io) for adding it to an app, and [AGENTS.md](AGENTS.md) covers changes to this repository. The first two are also in the npm package.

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

## Bundled libraries

| Library | Version | Import from `@tik-choco/mistseed` |
| --- | --- | --- |
| mistlib | `@tik-choco/mistlib-web` 0.3.1-beta.9, `@tik-choco/mistlib` 0.8.0-beta.10 | `./mistlib`, `./mistlib/engine` |
| mistai | `@tik-choco/mistai` 0.11.0 | `./mistai`, `./mistai/preact`, `./mistai/dom`, `./mistai/llm-config`, `./mistai/identity`, `./mistai/service-api`, `./mistai/ui.css` |
| mistvault | `@tik-choco/mistvault` 0.4.2 | `./mistvault`, `./mistvault/preact`, `./mistvault/elements`, `./mistvault/testing`, `./mistvault/ui.css`, `./mistvault/elements.css` |
| mistsign | `@tik-choco/mistsign` 0.1.2 | `./mistsign`, `./mistsign/trust`, `./mistsign/agreement`, `./mistsign/timestamp`, `./mistsign/testing` |
| mistlib-mcp | `@tik-choco/mistlib-mcp` 0.2.0 | `./mistlib-mcp`, `./mistlib-mcp/mcp`, `./mistlib-mcp/wire`, `./mistlib-mcp/mistseed` |

```ts
import * as node from "@tik-choco/mistseed/node";
import { MistNode } from "@tik-choco/mistseed/mistlib";
import { Network, createSharedMistaiNode } from "@tik-choco/mistseed/mistai";
import { createMistVaultTransport } from "@tik-choco/mistseed/mistvault";
import { createProvider } from "@tik-choco/mistseed/mistlib-mcp";
import { fromMistseed } from "@tik-choco/mistseed/mistlib-mcp/mistseed";
import "@tik-choco/mistseed/mistai/ui.css";

const transport = fromMistseed(node); // mistlib-mcp on the shared node
```

- Each entry exports everything the library's own entry does, as the same objects. `./mistlib` is the browser wrapper (`MistNode`, storage, media); `./mistlib/engine` is the raw WASM binding. For API details see each library's README.
- The package root does not re-export the libraries, because some names overlap. Use the subpaths.
- `./mistai/preact` and `./mistvault/preact` are for Preact apps and use the app's own `preact` 10. `./mistvault/testing` is for tests and needs `vitest`; `./testing` is given the app's Playwright. The other entries need nothing else.
- `./mistsign` creates and verifies detached signatures, trust decisions, multi-party agreements and RFC 3161 timestamps. It accepts the `DidSigner` of `./identity`. The `preact`, `elements` and `transport` entries of mistsign are still empty, so mistseed does not export them.
- Vite works without extra settings. If your configuration lists packages in `optimizeDeps.exclude`, do not add `@tik-choco/mistseed` when you use `./mistlib-mcp`: its CommonJS dependency `ajv` needs pre-bundling. Excluding `@tik-choco/mistlib` and `@tik-choco/mistlib-web` is fine.

## `./node`

- `configureNode({ app, nodeId?, nodeIdKey?, config?, onReady?, onError? })` — call before obtaining a node or node ID. Configuration locks on first use. `config` is shallow-merged over `mistSignalingConfig()`; `onReady(node)` can be async and runs on every successful initialization. Do not await `ensureNode()` from within the hook. `onError(error)` observes initialization failures in the current enabled generation (not cancellations); it does not replace the original rejection.
- `nodeId` chooses the node ID. It stays the same for as long as the page is open, also across `setNetworkEnabled`.
  - `"tab"` (default): random, kept in `sessionStorage` under `nodeIdKey` (default `<app>:node-id`), so a reload keeps it. In memory if storage is blocked.
  - `"page"`: random for every page load; nothing is stored. For apps whose peers must not take a reloaded page for the earlier one.
  - `{ did }`: derived from an Ed25519 `did:key`, the same ID as mistai's `nodeIdForDid(did)`. Load the DID before `configureNode`, with a storage that does not need the node. Two pages open at the same time, tabs included, must not use the same DID: their node IDs would collide.
- `ensureNode()` lazily loads and initializes the single real node; concurrent calls await the same initialization. `currentNodeId()` returns its ID, before or after initialization.
- `subscribeRoom(roomId, handler)` returns an unsubscribe function. Only events tagged with that room reach it; unattributed topology hints become `(4, "", null)` refreshes, not data. Do not replace the node's `onEvent`/`onRawMessage` slot yourself.
- `subscribeRoomMedia(roomId, handler)` returns an unsubscribe function. Any number of subscribers receive `(eventType, payload)` for the tracks of peers connected in that room: `100` added, `101` removed (`MEDIA_EVENT_TRACK_ADDED` / `_REMOVED` of `./mistlib`), with mistlib's `MediaEventPayload`. Call it before `acquireRoom()`; tracks that arrived before the page's first call are lost, while later subscribers get the live tracks right after the call returns. Do not use the node's `onMediaEvent`/`onRemoteTrack` next to it.
  - mistlib does not say which room a track came through, and publishes local tracks to every joined room. A peer who shares several rooms with this page therefore appears in each of them, and the same `trackId` can arrive once per shared room with different `track` objects. Do not use the room as a permission; limit who receives a track with `node.setLocalTrackAudience()`.
  - Choose the recipients before you publish. `registerLocalTrack` publishes at once by default, to everyone. Join the rooms first, then:

    ```ts
    node.registerLocalTrack("camera", track, { publish: false });
    node.setLocalTrackAudience("camera", allowedNodeIds); // [] for nobody
    node.publishLocalTrack("camera");
    ```

    Authenticate a peer (see [`./auth`](#auth)) before adding its node ID to the list; being in the room or giving a name is not enough. Remove it when it disconnects, and authenticate it again when it returns. Before joining another room, call `node.unpublishLocalTrack()`; after joining, start again from the registration.
  - When a peer disconnects, mistlib usually reports no `101`. Drop its tracks on `EVENT_PEER_DISCONNECTED` in `subscribeRoom`. After a reconnect they are reported as added again.
- After `ensureNode()`, `acquireRoom(roomId)` returns a lease `{ ready: Promise<void> | null, release(): void }`. Await `ready` before sending. Release is idempotent; the last lease leaves an owned room, but never a room the node already joined independently. Pass `{ timeoutMs }` as the second argument to bound an asynchronous join: if it has not settled in time, that lease's `ready` rejects with `RoomJoinTimeoutError` and the lease releases itself; once no lease is still waiting, the hung join is left so a later acquire starts afresh. Without `timeoutMs` a lease waits as long as mistlib does. `acquireExtraRoom(node, roomId, options?)` is the lower-level structural helper.
- Networking starts enabled. `setNetworkEnabled(false)` calls `onNetworkDisabled(callback)` listeners in reverse registration order, invalidates pending initialization/leases and tears down the node with `leaveAllRooms()`. Re-enable before calling `ensureNode()` again. Call the unsubscribe returned by `onNetworkDisabled` when no longer interested.
- `toBytes(payload)` normalizes typed views, ArrayBuffers and valid byte arrays, or returns `null`.

## `./mistai`

All of `@tik-choco/mistai`, plus `createSharedMistaiNode`, which connects mistai to the shared node. The package root exports only the adapter.

Pass optional `{ raw, connected, disconnected }` event codes as the second argument to `createSharedMistaiNode` to match the consumer's constants; omitted codes use mistlib's values, and other event types are ignored.

`MistNodeLike` is a structural transport interface, the same shape as `@tik-choco/mistai`'s, so handles work with either package. `EVENT_RAW`, `EVENT_PEER_CONNECTED`, `EVENT_PEER_DISCONNECTED` and `DELIVERY_*` mirror mistlib-web's values. Pass `createSharedMistaiNode` as a `createNode` factory (mistai's `Network`, or `pairWithDevice`). Each call returns a fresh `MistNodeLike` handle over the shared node, not a separate engine. The requested ID is ignored in favor of `currentNodeId()`. Handles share room leases, route events and sends by room, and buffer up to 32 outgoing messages per room during asynchronous joins. Pass `joinTimeoutMs` in the second argument to give each room join a deadline; a timed-out room drops its buffered sends and is joined again by the next `joinRoom()`. Leaving a handle never tears down other consumers.

Handles implement mistai's optional `requireNodeId(nodeId)`. `Network` with `peerAuth` calls it with the DID-derived node ID, and it throws unless that is `currentNodeId()`, instead of letting every remote peer reject the DID hello (`node_mismatch`). To use `peerAuth`, pass `nodeId: { did }` to `configureNode`. Without `peerAuth` the requested ID is still ignored.

mistai also works without mistseed. mistai's own `createSharedNodeScope(createRealNode)` solves a different problem:

| | `createSharedMistaiNode` | mistai `createSharedNodeScope` |
| --- | --- | --- |
| Scope | One node per page, owned by mistseed | One scope per call; several isolated scopes can coexist in a process |
| Wire ID | `currentNodeId()`; the requested ID is ignored | The first handle's ID |
| Node ownership | mistseed; only `setNetworkEnabled(false)` tears it down | The app that supplied `createRealNode`; the scope never tears the node down and only calls `leaveRoom(room)` |
| Room separation | Per-room leases, events and sends | Per-handle rooms with reference counts |
| Choose it when | The page also uses other mistseed entries, or several libraries must share one node | You manage the node yourself, or need separate identities (tests, distinct peers) |

A scope can also use `createSharedMistaiNode` as its `createRealNode`. mistai 0.11.0 checks `requireNodeId` only against the scope's own ID, so with `peerAuth` check the page node in the factory. Every handle of this scope must then request `currentNodeId()`:

```ts
const createNode = createSharedNodeScope(id => {
  const node = createSharedMistaiNode(id);
  node.requireNodeId?.(id);
  return node;
});
```

## `./signaling`

`mistSignalingConfig()` returns a fresh copy of the canonical family's discovery settings. The public salt and invite code are not credentials. Override transport options via `configureNode`; overriding signaling itself must retain matching discovery settings if interoperability is wanted.

## `./bus`

`createSharedBus(appName)` returns `publish(topic, cid, meta)`, `read(topic)` and `subscribe(topic, callback)` (returns unsubscribe). The caller resolves CIDs; use `""` when metadata is inline. Subscribers read the latest record and may be notified more than once via the local event, BroadcastChannel and storage event. `read` returns `null` for missing/invalid records. App names are 1–128 ASCII letters, digits, dots, underscores or hyphens, starting with a letter or digit.

## `./manifest`

`writeAppManifest({ app, version?, busVersion?, publishes, consumes, reads })` stamps `v: 1` and `updatedAt`. `readAppManifest(app)` and `listAppManifests()` read valid records. Manifests are self-reported capabilities, not authorization. `BUS_VERSION` from `./bus` is a diagnostic version.

## `./identity`

Choose the entry point according to your needs:

- `@tik-choco/mistseed/identity/core` (`./identity/core`) exports the pure did:key, signing (including `DidSigner`), delegation, signed wire, pairing and delegation store primitives. It does not require `@tik-choco/mistlib-web`; low-level pairing accepts a caller-provided transport.
- `@tik-choco/mistseed/identity` (`./identity`) re-exports the core primitives and adds shared identity storage, node-backed storage and pairing helpers.

`ensureSharedDidIdentity({ app, backend?, storage?, legacyKeys?, allowReplacement? })` resolves the shared CID record when a backend is supplied, then the app's own mirror and legacy keys, then generates a DID. It best-effort persists the result and writes the mirror. With no backend, resolution is local-only. When no mirror stands in and a shared record exists but cannot be read, or `ensureSharedDidSigner` recorded a DID here, or localStorage or IndexedDB fails so that this cannot be told, it throws `DidKeyStoreError` (`KEY_STORE_UNAVAILABLE`: try again later, `KEY_MISSING`: not found) rather than making another DID; pass `allowReplacement: true` only after the person accepted losing the old one. `legacyKeys` replaces the default migration list, not the app's own mirror. `getStoredDidIdentity({ app, storage? })` reads that mirror synchronously; optional storage is a `getItem`/`setItem` implementation.

`ensureSharedDidSigner({ app, shareWithLegacyApps, backend?, ... })` resolves the same DID but keeps the private key in IndexedDB as a non-extractable key and returns `{ identity, signer, persisted }`. Pass `signer` wherever a `DidSigner` is accepted. Set `shareWithLegacyApps: true` until every app on the origin uses this call; `false` never writes a private key outside IndexedDB. It throws `DidKeyStoreError` (`KEY_STORE_UNAVAILABLE`, `KEY_MISSING`) rather than silently creating another DID. `getStoredPublicDid({ app, storage? })` reads the public identity synchronously. See [the key store and migration steps](docs/identity-key-store.md).

`await nodeStorageBackend()` keeps the record in mistlib's key-value store on this device, returning `undefined` if the shared node is unavailable. Peers cannot read that store. A record that an earlier version stored with `storage_add` is moved there and its blocks are deleted; peers are never asked for it. The record contains the private key: never pass it to `storage_add`, and never put its CID or content on the notification bus or on the wire. It accepts only this record; store profiles and other data with your own `storage_add` calls.

`pairWithDevice({ code, leaf, app, use?, timeoutMs?, createNode? })` pairs with the device that holds the root key (for example `mistl key pair`), verifies the [grants](docs/auth.md) for `leaf`, saves them and returns them. `use` lists the purposes to ask for; the default is `chat`, `profile`, `ai` and `escrow`. `createNode` defaults to `createSharedMistaiNode`. `pairWithMistl` is an alias. `pairingError(error)` maps failures to `"code" | "timeout" | "rejected" | "network" | "failed"`.

`sharedDidRenewal({ did, backend })` says whether to offer the person a new key for the shared DID (`ask`), `postponeSharedDidRenewal({ did })` stops every app of the origin from asking for 7 days, and `renewSharedDid({ app, did, agreed: true, backend, signal? })` replaces the DID in every app of the origin. No version offers it yet. [Details](docs/identity-key-store.md#renewing-the-shared-did).

`pairAsNewDevice({ code, leaf, app, store, agreed: true, shareWithLegacyApps, backend?, signal?, ... })` is for a device that its root removed. It pairs under a new DID, which then replaces `leaf` in every app of the origin, and returns the new `SharedDidSigner`; if pairing fails, nothing changes. Pass `agreed: true` only after the person agreed to that. [Details](docs/auth.md#using-a-removed-device-again).

`./identity/core` contains the canonical TypeScript implementation of `did-identity.md`. Its DID and signing primitives are wire-compatible with `@tik-choco/mistai/identity` (a compatibility test covers both directions) and with mistl's Rust port:

- did:key — `createDidIdentity`, `parseStoredDidIdentity`, `publicDidIdentity`, `signStringWithDidIdentity`, `verifyStringWithDid`, `publicKeyMultibaseFromEd25519`, `didKeyFromEd25519PublicKey`, `didKeyFromPublicKeyMultibase`, `ed25519PublicKeyFromDidKey`, `isEd25519DidKey`; types `DidIdentity`, `PublicDidIdentity`.
- Old delegations, read only — `DelegationV1`, `delegationSigningPayload`, `verifyDelegation`, `parseDelegation`, `SHARED_DELEGATION_KEY`, `loadDelegation`, `clearDelegation`. They no longer make a device act for its root; see [what changed](docs/auth.md#delegationv1-is-not-accepted).
- Canonical text — `stableStringify`.
- Signed wire — `signWire`, `verifyWire`, `resolveWireSender`, `ResolvedSender`.
- Pairing — `normalizePairingCode`, `formatPairingCode`, `generatePairingCode`, `pairingRoomId`, `pairingMacKey`, `computePairingMac`, `requestGrants`, `RequestGrantsOptions`, `PairRequest`, `PairResponse`, `PairError`. Failures are `IdentityError`s with `code` `INVALID_PAIRING_CODE`, `PAIRING_TIMEOUT`, `PAIRING_REJECTED` (remote code in `details.code`), `PAIRING_INVALID_GRANT` or `JOIN_FAILED`.

`stableStringify` sorts keys by UTF-16 code unit, whatever the locale. Up to 0.4.1 it used `localeCompare`, which gives another order for keys that differ in case or punctuation at the same position (`updatedAt` and `updated_at`, `dataUrl` and `database`); signatures over such wires do not verify across the two versions. The pairing format is not affected. `ed25519PublicKeyFromDidKey`, `isEd25519DidKey` and everything built on them reject non-canonical and small-order public keys.

`signStringWithDidIdentity`, `signWire`, `./auth`'s `issueGrant` and `./peer`'s `signPeerProof` accept either a `DidIdentity` or a `DidSigner` (also exported as `PeerIdentitySigner`). A signer has a `did` and an async `sign(payload: Uint8Array): Promise<Uint8Array>` method returning a raw 64-byte Ed25519 signature. String payloads are encoded as UTF-8 and signatures remain unpadded base64url. Use `await didSignerFromIdentity(identity)` to reuse a cached, non-extractable private key imported from PKCS8, or `didSignerFromCryptoKey(did, privateKey)` to wrap an existing Ed25519 `CryptoKey` without exporting it. The caller must supply the DID corresponding to the signing key.

## `./peer`

`signPeerProof(identity, { room, peerId, context? })` signs the binding. `verifyPeerProof(proof, { room, peerId, contexts? })` yields `{ did, leaf }` or `null`; use the real room and transport-supplied sender ID, not IDs claimed in the message. Both are the DID that signed; an old delegation in a received proof is ignored. A proof can be shown again by anyone who saw it, so prefer an authenticated session with [`./auth`](#auth) for new code. `attachProof(profile, proof, { maxBytes? })` drops an old delegation when the combined JSON exceeds the default 7,800-byte budget. See [the peer-proof contract](docs/peer-proof.md).

For migration, sign using your legacy context and list the contexts you accept explicitly (for example `contexts: ["mistseed/peer-did/v1", "tc-linkai/peer-did/v1"]`). The root entry (`@tik-choco/mistseed`) re-exports every subpath.

## `./auth`

Who a peer is and what it may do. Usage and links to the protocol specifications are in [docs/auth.md](docs/auth.md). The specifications are drafts, and the other side must support them too.

```ts
import { createAuthRoom, openAuthState } from "@tik-choco/mistseed/auth";
import "@tik-choco/mistseed/auth/elements";

const auth = createAuthRoom({
  room: roomId, self: myDid, sessions, state: await openAuthState(), allow: person => friends.has(person),
  onMessage: (peer, node, use, data) => { if (peer.can(use)) show(peer.person, data); },
});
const status = document.querySelector("mist-device-status");
status.source = auth;
status.pair = code => pairWithDevice({ code, leaf: myDid, app: "my-app" });
```

- `createAuthRoom(options)` wires one room up: it presents and saves grants, exchanges revocations and orders the checks before your messages. `peer(node)` tells `person` and `can(use)`, `status()` whether this device still counts as its person's, and `reconnect()` looks for the root again. For an expired `tunnel` with `restore: "confirm"`, it requests approval in mistl. `status().reopen` reports the reply. `sessions` is a [`RoomSessions`](docs/auth.md#what-the-session-library-supplies), which mistseed does not provide.
- `openAuthState()` keeps the state records of the origin in IndexedDB. It throws `AuthError` rather than starting empty.
- `peer.unconfirmed` is the person a device last acted for, once its grant has expired. It is for display only; `peerLabel(peer, nameOf, locale?)` from `./auth/elements` writes the name with the mark.
- `deviceStatus(leaf, { uses?, store?, rootReachable? })` tells the state without a room: `none`, `active`, `expiring`, `expired`, `revoked` or `replaced`.
- `createPeer(room, sessions, policy)` is the part below `createAuthRoom`. It gives `person`, `holder`, `can(use, act?, res?)` and `present(grant)`. `sessions.did(purpose)` must return the DID proved in an authenticated session, which mistseed does not provide. Without one, `person` is undefined and `can` is false.
- `issueGrant(signer, { aud, rel, use, act?, res, nbf?, ttlMs?, par?, to?, lim? })` signs a grant for your own device (`rel: "device"`) or another person (`"guest"`). `verifyGrant(raw, request, store)` checks one and throws `AuthError`. `grantResource(...segments)` writes a resource. `GRANT_PURPOSES` lists actions and lifetimes: at most 14 days, 24 hours for `tunnel` and `agreement`. The default is 14 days for `chat` and `profile`, 7 days for the other light ones.
- `saveGrants`, `loadGrantFor(leaf, use, { res? })`, `grantsToRenew`, `subscribeGrants` and `clearGrants` handle the grants this browser received.
- `StateStore` keeps the state records of roots you know: devices, revocations and root succession. `issueState`, `issueSuccession`, `nextRootCommitment` and `mistsignRevocation` create them.
- `createAuthGossip` exchanges records and grants over sessions you established, and `createStatePublisher` keeps your own record current.
- `createSessionMemory()` remembers who uses sessions, so that you can drop their unauthenticated messages.

### `./auth/elements`

Importing it defines two Web Components. They need no stylesheet, follow the `--mist-*` colors (`fg`, `bg`, `muted`, `border`, `accent`, `warn`, `danger`) and take `locale` (`en`, `ja`, `zh`; the page's language by default).

- `<mist-device-status>` shows nothing while all is well, then the expiry, "Reconnection needed" with its button, or that the device was removed. For a removed device, set `pairAsNew` as well: a button then explains that a new DID changes the identity in every app of the origin, and [pairs again](docs/auth.md#using-a-removed-device-again) only if the person agrees. Set `source` (the `createAuthRoom` result) and `pair`. The button looks for the root first and opens pairing only if that fails. Its height never changes, and it touches nothing else on the page.
- `<mist-pairing>` is the pairing form alone. Set `pair`; it fires `mist-paired`.

## `./avatar`

- `sealAvatar(plain)` returns `{ bytes, key }`; `unsealAvatar(bytes, key?)` decrypts or reads a legacy plaintext avatar. `isSealedAvatar`, `SEALED_AVATAR_NAME`, `formatAvatarRef(cid, key?)`, `parseAvatarRef(value)` and `avatarRefCid(ref)` preserve TCAV v1 and `cid.base64url(key)` (a bare CID is legacy plaintext). Sealing protects stored transfers, not DRM. For these primitives and `withTimeout(task, ms)`, `bounded(task, ms)`, `AvatarUnavailableError` and `AVATAR_FETCH_TIMEOUT_MS`, `./avatar/core` needs no mistlib-web dependency.
- `createAvatarSource(options?)` returns `get(cid)`, `publish(name, bytes, { pin?, fromVault? }?)`, `retain(cid)`, `release(cid)` and `clear()`. The default operations use the configured shared node and lazily import mistlib-web. Inject `fetch(cid)`, `store(name, bytes, pin, fromVault)`, `pin(cid, on)`, `networkEnabled()`, `offlineGet(cid)` and `offlinePin(cid, on)` to integrate an app's queue or local vault. Cache hits are shared read-only arrays. The instance-local LRU defaults to 48 MiB (32 MiB for coarse pointers) and 64 entries; override with `cacheBytes`, `maxEntries` and the per-waiter `timeoutMs` (30 s). Timeouts do not cancel transfers or reorder pin changes. `clear()` drops completed cache entries; late transfers may refill it. Vault publications skip caching (the default backend takes ownership of their buffers). An offline cache miss or pin change without a local backend rejects.

### VRM conditions of use (`./avatar`)

- `normalizeVrmMeta(gltfJson)` reads VRM 0.x/1.0 display metadata and is also available from `./avatar/library`. `projectVrmMeta(value)` validates metadata in the library's format.
- `classifyVrmUsage(meta, terms?)` returns `{ selfUse, distribute, reasons }`, each verdict `"allowed"`, `"denied"` or `"unknown"`. Unknown is never treated as allowed. `terms` (`VrmTermsV1`: `selfUse`, `redistribution`, `commercial`, `modification`, `sexualExpression`, `violentExpression`, `url`, `note`) are the individual terms that came with a purchased model: they can forbid more, or settle what the metadata leaves open, but never lift a denial (the stricter reading wins). VRM 0.x has no redistribution field, so it is never distributable. Reasons are stable codes such as `redistribution-not-in-vrm0`.
- `chooseVrmDisplayMode(usage)` returns `"share-model"` (send the model), `"local-only-with-fallback"` (show it only on the holder's screen and show others the licensed `fallbackAvatar`) or `"blocked"` (self use is not allowed).
- `vrmUsageItems(meta, { terms?, credit?, lang? })` returns display rows (`avatar`, `sexual`, `violent`, `commercial`, `redistribution`, `modification`, `credit`) following the VRoid Hub conditions of use, with English, Japanese and Chinese text (`lang`: `"en"`, `"ja"`, `"zh"` or a tag such as `"ja-JP"`). VRM metadata as carried here has no sexual/violent fields, so those rows read "not stated" unless the individual terms say otherwise.
- `VrmModelV1` gains optional `source` (where it was bought), `terms`, `credit` and `fallbackAvatar` (`{ ref, name?, licenseName?, licenseUrl? }`; the ref must point to a model whose licence allows sharing). Records without them stay valid, and the library keeps the previous values when a later write omits them. Source and terms of a purchase may be private; leave them out of public catalogs if so.

## `./avatar/library`

Same-origin IndexedDB library (`tc-vrm-library` v1) for [VRM avatar v1](https://github.com/tik-choco-lab/protocol/blob/main/docs/data-contracts/docs/vrm-avatar-v1.md). No mistlib-web dependency.

- `openVrmLibrary({ indexedDB?, crypto?, budgetBytes?, dbName? })` returns a lazy library. `putLocal(bytes, { meta, name?, pin?, pending?, ... })` stores TCAV using a non-extractable AES-256-GCM key and returns `local:<SHA-256 checksum>` or `null`. Plaintext is limited to 50 MiB. `putForeign(cid, envelopeBytes, meta?)` stores the received TCAV unchanged under `cid:<cid>`, without a key or `vrmRef`. Ciphertext-only records with no catalog data omit the unknown checksum and `meta` until supplied. Header/size checks are not authentication; verify received bytes, keys and checksums before use.
- `get(id)` returns local plaintext or foreign TCAV bytes (and refreshes LRU); `getMeta(id)`, `list({ origin? })` (entries include `storageId`), `remove(id)`, `touch(id)`, `setPinned(id, pin)` and `usage()` manage the library. Usage counts TCAV bytes; the default 200 MiB budget evicts only foreign models, atomically across tabs. `pin`/`pending` preserve upload state, not cache-eviction exemptions. All operations degrade to `null`, `false`, `[]` or zero usage on unavailable storage/crypto; plaintext is never persisted as a fallback.
- `addAlias(kind, value, id)` / `resolveAlias(kind, value)` use `"checksum"`, `"cid"` or `"record"` (value `[appName, oldId]`); checksum aliases are created automatically. `normalizeVrmMeta(gltfJson)` extracts VRM 0.x/1.0 display metadata or returns `null` for unknown versions. Types include `VrmModelV1`, `VrmCatalogModelV1` and `LibraryMetadataV1`; keep `vrmRef` local, not in public catalogs. Legacy database readers/migration are left to each app.

## `./envelope`

[TC Signed Envelope v2](https://github.com/tik-choco-lab/protocol/blob/main/docs/data-contracts/docs/signed-envelope-v2.md) for signed JSON shared with mistl and other tc apps. No mistlib-web dependency.

- `parseStrictJson(text | bytes)` rejects invalid UTF-8, BOMs, duplicate keys, lone surrogates and non-safe-integer numbers; `canonicalJson(value)` sorts keys by UTF-16 code units. Failures are `StrictJsonError`s with a `reason`.
- `signEnvelope(signer, { kind: "record" | "peer", ... })` accepts a `DidIdentity` or `DidSigner`, an optional device `grant` and generates the peer `nonce`. `envelopeSigningBytes(envelope)` is `tc-signed-envelope/v2\n` + canonical JSON without `signature`.
- `verifyEnvelope(raw, context)` checks size, strict parse, schema, room/sender/recipient/freshness or the record's future limit, signature, grant (at the record's `ts` or the peer's `now`) and replay, in that order. It returns `{ ok: true, leaf, person, delegated, legacyDelegation, envelope, digest }` or `{ ok: false, reason }`; a bad grant never falls back to the leaf. Envelopes with a grant need `context.grants: { store, verifier?, request(envelope) }`, where `request` returns the purpose, action and resource the envelope stands for. Use `person`, not `envelope.personId`. Authorisation of the `type` is up to the app.
- `createNonceCache({ capacity })`: call `admit(envelope, now)` only after authorisation; it refuses new entries rather than evicting live ones. `recordDigest(envelope)` and `compareRecords(a, b)` implement the `(rev, ts, digest)` merge order. Size limits are exported as `PEER_ENVELOPE_MAX_BYTES`, `RECORD_ENVELOPE_MAX_BYTES`, `ENVELOPE_ID_MAX_BYTES`, `ENVELOPE_GRANT_MAX_BYTES` and `ENVELOPE_DELEGATION_MAX_BYTES`.

The protocol's cross-language test vectors are copied by `npm run sync-vectors` (`-- --check` to compare) and run by `npm test`. v1 wire and peer proofs are unchanged.

## `./profile`

[User profile v2](https://github.com/tik-choco-lab/protocol/blob/main/docs/data-contracts/docs/user-profile-v2.md) separates 2D `tc:profile` records from room-bound 3D `tc:avatar` peer messages. No mistlib-web dependency.

- `validateProfileBody(body)` and `validateAvatarBody(body)` return `{ ok: true, body }` (a projection of the known fields) or `{ ok: false, reason }`. Keep the original signed JSON for verification and relay; the five reserved profile fields are rejected. The `ProfileBody` and `AvatarBody` types describe these projections.
- `nextProfileRevision(previous, body, now)` creates a complete snapshot with `rev + 1` (initially 1) and a monotonic `updatedAt` only when the known content changes. Omitting an optional field clears it.
- Source-specific `normalize…Profile(value)` functions convert legacy candidates, returning `{ body?, vrmRef?, inlineImage?, aliases }`: `normalizeTcLinkaiProfile`, `normalizeGdmWorldProfile`, `normalizeMistlIpcProfile` / `normalizeMistlPeerProfile`, `normalizeTcChatSharedProfile` / `normalizeTcChatPeerProfile`, `normalizeTcVrmViewerSharedProfile`, `normalizeTcVrsns2SharedProfile` / `normalizeTcVrsns2GameProfile`, `normalizeTcTravelProfile`, `normalizeTcStorageProfile`, `normalizeTcTownProfile`, `normalizeTcNoteProfile`, `normalizeTcNewsProfile` and `normalizeTcJukeboxProfile`. Invalid fields are omitted; inline images and VRM keys never enter the profile body. Verify signed legacy data under its original rules and let the owner sign a new v2 record before sharing.

Body validation alone does not authorise an envelope, so use the signed-message helpers (all still without mistlib-web):

- `buildProfileEnvelope(signer, { personId?, grant?, previous?, body, now })` validates the body and signs the next `tc:profile` record (`recordId = personId`, `op: "put"`, `rev`/`updatedAt` from `nextProfileRevision`). It throws `ProfileError` (`reason` = a body reason or `"profile-size"` for more than 7,800 UTF-8 bytes) or `EnvelopeError`. To chain, pass `previous: { rev: envelope.rev, body: envelope.body }`.
- `buildAvatarMessage(signer, { roomId, peerId, toPeerId?, body, grant?, now })` signs a room-bound `tc:avatar` peer message after `validateAvatarBody`.
- `acceptProfileRecord(raw, { now?, isKnownDigest?, grants? })` and `acceptAvatarMessage(raw, { roomId, senderPeerId, selfPeerId, now?, nonces?, grants? })` run `verifyEnvelope` and then the application rules, returning the `verifyEnvelope` success object plus the validated `body`, or `{ ok: false, reason }` with an envelope reason or one of `profile-authorisation`, `profile-size`, `avatar-authorisation`, `type`, or a body reason (`ref`, `displayName`, …). `acceptProfileEnvelope(raw, context)` does the same for either channel by `type`. Replay state stays yours: call `nonces.admit(envelope)` / register the digest only after you applied the message.
- `publishSharedProfile(cid)`, `readSharedProfile()` and `subscribeSharedProfile(callback)` use the `user-profile` topic of the shared bus (localStorage key `tc-shared-user-profile-v1`, `meta: {}`). The CID is that of the latest signed `tc:profile` envelope JSON, which you store and verify yourself; the bus `from`/`updatedAt` prove nothing. Each takes optional `{ bus?, app? }` last.

Keep VRM refs in room-bound peer messages, not the `user-profile` bus topic or relayed records.

## `./profile/image`

- `makeProfileImage(blob | bytes)` returns `{ bytes, mime }` after centre-cropping and encoding a square of at most 256 px and 128 KiB (WebP, JPEG fallback). Requires browser `createImageBitmap` and OffscreenCanvas or DOM canvas.
- `sniffImage(bytes)` returns PNG/JPEG/WebP MIME or `null`; `await checkProfileImage(bytes)` returns `{ mime, width, height }` or `null` after checking the byte limit, magic bytes and decoded dimensions.
- `createProfileImageSource({ fetch?, store?, timeoutMs? })` returns `get(cid)` and `publish(name, bytes, { pin? }?)` (pinned by default). Invalid assets reject; the entry loads without mistlib-web, and the default operations use the configured shared node lazily. Inject `fetch(cid, maxBytes)` to enforce the transfer limit in your backend and `store(name, bytes, pin)` to use your own store. The current mistlib `storage_get` API returns the whole array, so its size is checked immediately after retrieval, before decoding. Use the fallback emoji or initials when an image is unavailable.

## `./achievements`

Records play time, the number of plays, the first and last play dates and unlocked achievements per app. It works offline and joins the records of a person's devices. No mistlib-web dependency. **The numbers are self-reported: mistseed does not guarantee that they are correct, and a signature only shows who stated them.** See [the data format and its limits](docs/achievements.md). UI, rankings and matchmaking are not included.

```ts
import { achievementsVaultAdapter, openAchievements, sharePlayHistory, verifyPlayHistory } from "@tik-choco/mistseed/achievements";
import { createVault } from "@tik-choco/mistseed/mistvault";

const store = openAchievements({ app: "my-game" });
const stop = store.trackPlayTime();
if (store.unlock("first-win") === "unlocked") showToast("first-win"); // showToast: your own UI
const { playMs, playCount, firstPlayedAt, lastPlayedAt, achievements } = store.history();

// Sync between the person's devices, once they turned the vault on.
const vault = createVault({ adapter: achievementsVaultAdapter(store), transport });

// Private until the person chooses what to share, and with whom.
store.setSharing({ to: [friendDid], fields: ["playCount", "achievements"] });
const shared = await sharePlayHistory(identity, store, { viewer: friendDid }); // undefined if not allowed
if (shared) sendInSession(JSON.stringify(shared));

// On the friend's device
const result = await verifyPlayHistory(received, { self: friendDid }); // { ok: true, person, history, ... } | { ok: false, reason }
```

- `openAchievements({ app, storage? })` opens the app's record in localStorage. Open it once per page and share it. App names here are at most 64 characters.
- `trackPlayTime()` counts only while the page is visible and returns a function that stops it. It saves every 15 seconds and when the page is hidden or closed. It also counts plays: returning within 5 minutes (`sessionGapMs`), e.g. by a reload, continues the same one.
- `unlock(id)` returns `"unlocked"`, `"already-unlocked"` or `"not-saved"`, and keeps the first unlock time. Only IDs are stored; titles and icons stay in your app.
- `history()` returns the totals of all synced devices; the dates are `null` while unknown. `read()` returns the same in the older form `{ v, app, playMs, updatedAt, achievements: [{ id, unlockedAt }] }`. `listPlayHistories()` and `listAchievementRecords()` cover every app on the same origin.
- `achievementsVaultAdapter(store)` is for `createVault` of `./mistvault`; see [its transport](#bundled-libraries). For another channel between the person's own devices, use `snapshot()` and `merge(snapshot)`: merging again never counts twice.
- `sharePlayHistory(signer, store, { viewer?, grant?, now? })` signs only what `setSharing` allows. `verifyPlayHistory(raw, { self, now?, grants? })` checks it and refuses one made for somebody else.
- `signAchievements(signer, record, { grant?, now? })` returns a signed envelope with the older form. It does not ask `sharing()`, so prefer `sharePlayHistory`. `verifyAchievements(raw, { now?, grants? })` checks the received JSON; compare `person` with the DID you expect.

## `./lobby`

Lists the public rooms of a game and hands out seats, without a game server. See [the message format and its limits](docs/lobby.md). Automatic matching, rankings and UI are not included. To play with friends, a room link is enough.

```ts
import { configureNode, acquireRoom } from "@tik-choco/mistseed/node";
import { openLobby } from "@tik-choco/mistseed/lobby";
import { verifyPeerProof } from "@tik-choco/mistseed/peer";

configureNode({ app: "my-game" });
const lobby = await openLobby({ app: "my-game", signer: identity, onChange: () => render(lobby.rooms()) }); // render: your own UI

// Host
const room = lobby.host({ capacity: 4, mode: "duel", title: "Anyone welcome" });
acquireRoom(room.roomId);
// In the match room, for each guest's peer proof:
const player = await verifyPeerProof(proof, { room: room.roomId, peerId: fromId });
if (player && room.claim({ peerId: fromId, person: player.did })) startPlaying(fromId);

// Guest
const seat = await lobby.join(lobby.rooms()[0]);
if (seat.ok) acquireRoom(seat.roomId); // then send signPeerProof(identity, { room: seat.roomId, peerId: currentNodeId() }) to seat.hostPeerId
```

- Opening a lobby connects to strangers, who can learn the person's IP address. Open it only after the person chose to look for public rooms. Nothing is announced until `host()` is called.
- `openLobby({ app, version?, signer, grant?, store?, isBlocked?, onChange?, transport? })` joins the lobby on the shared node. Only players with the same `app`, `version` and MistLib engine meet. `isBlocked(did)` hides that person's rooms and refuses their requests.
- `rooms()` returns `{ id, host, hostPeerId, mode, title, capacity, open, lastSeenAt }[]` for other people's rooms. `title` is untrusted text. Rooms leave the list 35 seconds after the last announcement.
- `host({ capacity, mode?, title?, holdMs? })` announces one room; `capacity` (2–64) includes the host. It returns `{ id, roomId, seats(), claim(player), release(peerId), close() }`. A seat is held for 30 seconds by default until `claim()` confirms the guest. Call `release()` when a guest leaves, and `close()` when the match starts; held seats can still be claimed after that.
- `join(room, { timeoutMs? })` returns `{ ok: true, roomId, host, hostPeerId, holdMs }` or `{ ok: false, reason }`, where `reason` is `"full"`, `"closed"`, `"refused"`, `"timeout"` or `"lobby-closed"`.
- `close()` leaves the lobby and withdraws the hosted room. It does not touch match rooms. `setNetworkEnabled(false)` closes the lobby too.

## `./testing`

For tests in Node.js, not for app code. `checkRoom({ browserType, url, join, send, received, leave, ... })` opens the app in two Chromium processes and checks joining a room, messages both ways, coming back after a reload, and leaving. mistlib and WebRTC are real; the relays run inside the test, and nothing outside the machine is contacted. Playwright 1.48 or later comes from the app. `LocalRelays` and `isolatedArgs` add the same relays to a test that opens its own browsers. See [docs/room-check.md](docs/room-check.md) for the steps, an example and the limits.

## Compatibility

These modules implement the tik-choco protocol's existing data contracts; no wire versions or keys are renamed.

| Module | Contract / storage |
| --- | --- |
| `./node` | One page-wide MistNode; sessionStorage `${app}:node-id` (or `nodeIdKey`) with `nodeId: "tab"` only |
| `./signaling` | Canonical discovery settings: `nostr_auto` mode (meets `nostr` peers; protocol reference still says `nostr`), public `tik-choco-v1` / `tik-choco-public-v1` invite pair; no storage |
| `./mistai` | `MistNodeLike` adapter (mistai-compatible shape) and `@tik-choco/mistai`; the adapter adds no storage keys |
| `./mistlib`, `./mistvault`, `./mistsign`, `./mistlib-mcp` | Unchanged re-exports; contracts and storage are those of each library |
| `./bus` | `SHARED_BUS.md` v1: localStorage `tc-shared-<topic>-v1`, BroadcastChannel `tc-shared-bus-v1`, window event `tc-shared-bus-local-update` |
| `./manifest` | `app-manifest.md` v1: localStorage `tc-app-manifest:<app>` |
| `./identity` | `did-identity.md`: localStorage `tc-shared-did-identity-cid-v1` and `${app}-did-identity-v1`; mistlib record stored under name `tc-shared`. Migration reads the eight legacy keys listed below. [`docs/identity-key-store.md`](docs/identity-key-store.md) v1 (new, specific to mistseed): IndexedDB `tc-shared-did-keys` v1, localStorage `${app}-did-public-v1` and `tc-shared-did-public-v1` |
| `./identity/core` | `did-identity.md` primitives, pairing v2 of [`docs/auth.md`](docs/auth.md#pairing-version-2) in the code-derived `tc-did-pair-…` pairing room, reading and clearing an old `tc-shared-did-delegation-v1` (localStorage); no mistlib-web dependency |
| `./peer` | Room/transport-peer proof from `did-identity.md`, generalized context; no storage |
| `./auth` | Grant v1 and state record v1 of the protocol (drafts), [`docs/auth.md`](docs/auth.md): localStorage `tc-shared-did-grants-v1`, `mistseed-auth-sessions-v1`, `mistseed-auth-persons-v1`; IndexedDB `mistseed-auth` v1; no mistlib-web dependency |
| `./avatar` / `./avatar/core` | TCAV v1: five-byte header as AAD, 12-byte IV, AES-256-GCM ciphertext + tag; unpadded base64url key |
| `./avatar/library` | `vrm-avatar-v1.md`: IndexedDB `tc-vrm-library` v1 (`models`, `metadata`, `keys`, `aliases`); no mistlib-web dependency |
| `./envelope` | `signed-envelope-v2.md`: signing domain `tc-signed-envelope/v2`, canonical JSON, field `grant`; no storage, no mistlib-web dependency |
| `./profile` / `./profile/image` | `user-profile-v2.md`: `tc:profile` and `tc:avatar` bodies, signed record/peer helpers, CID-addressed profile images; storage key only via the `user-profile` bus topic |
| `./achievements` | [`docs/achievements.md`](docs/achievements.md) v1 (new, specific to mistseed): localStorage `tc-shared-achievements-v1:<app>` and `tc-shared-achievements-history-v1:<app>`, vault app `mistseed-achievements.<app>`, envelope types `mistseed:achievements` and `mistseed:play-history`; no mistlib-web dependency |
| `./lobby` | [`docs/lobby.md`](docs/lobby.md) v1 (new, specific to mistseed): rooms `mistseed/lobby/v1/…` and `mistseed/match/v1/…`, envelope types `mistseed:lobby-*`; no storage |

Default legacy DID keys (read-only): `tc-linkai-did-identity-v1`, `tc-storage-did-identity-v1`, `tc-chat-did-identity-v1`, `tc-vrm-viewer-did-identity-v1`, `tc-news-did-identity-v1`, `tc-vrsns2-did-identity-v1`, `tc-town-did-identity-v1`, `tc-lingo-did-identity-v1`. Own mirrors are writable. Shared-bus and manifest values rely on the same-origin trust boundary; they are not signed.

## Development

`npm install`, `npm run build`, `npx tsc --noEmit`, `npm test`, `npm pack --dry-run`. `npm run test:interop` tests against the published `@tik-choco/mistai` and `@tik-choco/mistvault`. `npm run test:room` checks the bundled mistlib in two real browsers. Only compiled `dist`, `llms.txt`, `skills`, README, LICENSE and package metadata are packed. `src/__tests__/agent-docs.test.ts` checks that the pinned versions, entry points and links in the READMEs, `llms.txt` and the skill match `package.json`.

**Preparing a release.** On `develop`, use `just publish status` to check the current version and `just publish stable --dry-run` or `just publish beta --dry-run` to preview the release. `just publish stable` or `just publish beta` runs the CI checks and pushes any version bump with `guru`. An unpublished version for the requested channel is reused. Add `--push` to merge and push to `main`. CI stages the release on npm for a maintainer to approve, with `latest` for stable and `next` for beta.

## Status

Under active development; the API is not yet stable before 1.0. Storage keys and wire formats follow the existing protocol contracts and are not renamed.

## License

[Mozilla Public License 2.0](LICENSE)
