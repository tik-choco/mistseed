# Grants, state records and peer permissions

How to use `@tik-choco/mistseed/auth` and what mistseed itself decides. The formats and the rules for checking them belong to the protocol,
and mistseed runs its test vectors for all of them. If this page and the protocol differ, the protocol is right.

| Subject | Specification |
| --- | --- |
| Grant, purposes, resources, how grants travel | [grant.md](https://github.com/tik-choco-lab/protocol/blob/develop/docs/plans/auth/grant.md) |
| State record, `mist-auth` messages, limits | [state.md](https://github.com/tik-choco-lab/protocol/blob/develop/docs/plans/auth/state.md) |
| Signed envelope and its `grant` field | [signed-envelope-v2.md](https://github.com/tik-choco-lab/protocol/blob/develop/docs/data-contracts/docs/signed-envelope-v2.md) |
| Pairing | [did-delegation.md](https://github.com/tik-choco-lab/protocol/blob/develop/docs/data-contracts/docs/did-delegation.md) |

**Status: draft.** The Grant and state record specifications are drafts and may still change.

## The rule

A transport ID (`from`) is for addressing, routing and rate limits. Permission comes only from the DID proved in an
authenticated session, or from a signature on the message itself.

```ts
import { createAuthRoom, openAuthState } from "@tik-choco/mistseed/auth";

const auth = createAuthRoom({
  room: roomId, self: myDid, sessions, state: await openAuthState(),
  allow: person => friends.has(person), deny: did => blocked.has(did), contacts: friends,
  onMessage: (peer, node, use, data) => { if (peer.can(use)) receive(peer.person, data); },
});
auth.send(node, "chat", bytes);
const peer = auth.peer(node);
peer.person;              // the person behind the device, undefined without a session
peer.can("chat");         // ask for every operation; do not keep the answer
peer.can("escrow", "read", grantResource(roomId, slot));
```

| Situation | `person` | `can` |
| --- | --- | --- |
| No session | undefined | false |
| Session, no usable grant | The device's DID | As your `allow` rule says for the device |
| `device` grant valid now | The issuer | As your `allow` rule says for the issuer, within the grant |
| `guest` grant whose root is in `trustedRoots` | The device's DID, or its owner's | True within the grant |
| Session of another purpose | unaffected | false |
| `deny` matches the device, the person or any DID in its grants | unaffected | false |

A grant with `lim` is refused unless `withinLimits` is given, because mistseed does not count usage. Count it by
`(iss, id)` for every link of the chain that has `lim`.

### What `createAuthRoom` does

- It opens a `capability` session with each peer, presents this device's grants there and exchanges state records.
- The first messages that `send` gets for a peer wait until this device's grants were presented there, at most 5 seconds. Without that, the peer
  would judge them as coming from the bare device. A device without grants does not wait.
- Grants that change soon after they were presented are presented again a second later, because mistl reads one grant message a second from each DID.
- `onMessage` runs after the grants and records that the same peer sent earlier were checked.
- It saves a renewed grant only from a root that this device was paired with. Any peer can sign a `device` grant for this device;
  accepting it would make the device speak for a stranger. `guest` grants go to `onGuestGrant`.
- It also saves a grant from the root that took over from its own by the spare key, so a device that the person restores needs no pairing. This
  takes proof: one successor only, committed to by the old root, no contradicting records of either, and this device not removed by either. The
  records may arrive after the grant.
- A revocation that is known wins over a grant that arrives later.
- Pass the people in your allow rules as `contacts`. Their revocations are then remembered while they are away.
- Call `close()` when leaving the room. `createPeer`, `createAuthGossip` and the stores are its parts, for other setups.

### What the session library supplies

mistseed does not contain the session. `sessions` implements `RoomSessions` for one room:

| Member | Must do |
| --- | --- |
| `did(node, purpose)` | Return the DID proved in the current session of exactly this purpose. A DID from a hello message or looked up by a transport ID does not qualify |
| `open(node, purpose)` | Set a session up unless there is one; reject when the peer does not answer |
| `send(node, purpose, data)` | Send inside that session, never in plain text |
| `subscribe(listener)` | Report `joined`, `left`, `established` and `message` (decrypted data, in order) |

`chat`, `profile`, `ai`, `escrow`, `tunnel` and `capability` are the purposes.

mistai's `network.roomSessions()` returns this shape. It is on mistai's develop branch; the npm version that mistseed bundles (0.11.0) does not have it yet.
Name `capability` and the purposes of your app in `peerAuth.purposes`, and leave `peerAuth.grants` unset: `createAuthRoom` presents the grants, and both
would share the one message a second that mistl reads.

```ts
const network = new Network({ createNode, peerAuth: { identity, purposes: ["chat", "profile", "capability"] } });
const auth = createAuthRoom({ room: roomId, self: identity.did, sessions: network.roomSessions(), state, allow });
await network.join(roomId);
```

### After a grant has expired

The peer's `person` becomes the device's DID and permissions given to the person stop at once. `unconfirmed` then names the person whose valid grant
was seen before. It exists only while the device proves its key in a session, and not for a device known to be revoked. Show it marked, for example with
`peerLabel`, and never pass it to a rule.

`createSessionMemory()` remembers which transport IDs have used sessions. Drop unauthenticated messages of a purpose when
`requires(nodeId, purpose)` is true. If what it saved is damaged, that is true for everyone until `reset()`.

## DelegationV1 is not accepted

It has no purpose and cannot be revoked between peers. There is no transition period and no setting to accept it.

- `verifyEnvelope`, `resolveWireSender` and `verifyPeerProof` return the device's DID and never the root's. The first two
  also return `legacyDelegation: true`; show such old messages under the device's name, marked as the old format.
- A profile or achievement record that a device signed for a root under a delegation is refused, because its
  `recordId` names the root.
- `signDelegation`, `requestDelegation`, `saveDelegation`, `loadDelegationFor`, `subscribeDelegation` and
  `signWireWithDelegation` are gone (`signWire` replaces the last one). `loadDelegation()` still finds what an older version saved:
  if it returns something and `loadGrantFor` does not, ask the person to pair again, then call `clearDelegation()`.
- `verifyDelegation` and `parseDelegation` remain for reading old file signatures and history.

DIDs and keys do not change. Until the root issues grants, a paired device appears as itself.

## The state of this device

`auth.status()`, or `deviceStatus(leaf, options)` without a room, looks at the newest root's grants for the purposes in `uses` (`chat` and `profile` by default).

| `state` | Meaning | `<mist-device-status>` |
| --- | --- | --- |
| `none` | Never paired for these purposes, or more than 30 days after everything expired | Nothing |
| `active` | Valid | Nothing |
| `expiring` | Less than half of the time left and no session with the root | The date |
| `expired` | Others no longer see this device as the person | "Reconnection needed" and its button |
| `replaced` | The root key was replaced by another, which has not given this device a grant yet | The same |
| `revoked` | The root removed this device | "This device was removed". With `pairAsNew` set, a button that first asks for consent to a new DID |

- The button calls `reconnect()`, which looks for the root in this room and waits 15 seconds for new grants.
  If the root is absent or unavailable, pairing opens. Ordinary renewals that arrive later still close it.
- `restore` says what an expired purpose needs within 30 days of its end: `auto` for `chat`, `profile` and `escrow`, `confirm` for `tunnel`, otherwise `pair`.
  The root decides, and does not bring back a grant whose lifetime the person chose. An older root still asks for pairing for `escrow`.
- For `confirm`, the button sends one [request to reopen](https://github.com/tik-choco-lab/protocol/blob/develop/docs/plans/auth/grant.md#再開の依頼)
  over the root's authenticated `capability` session. While `status().reopen` is `pending`, approve in mistl.
  The first pending reply starts a two-minute wait. An explicit `timeoutMs` sets a single deadline for the whole attempt.
  A `denied` reply shows the refusal without opening pairing. An `unavailable` reply or timeout offers pairing.
  Only a signed device grant from that root during the attempt can reopen the tunnel. Its actions, resource,
  verifiers and limits must fit within a previous unrevoked grant for this device.
- **A revoked device cannot be paired again with the same key**, because a revocation is never taken back. It needs a new DID, see below.
- Expired grants stay in storage for 30 days for status and scope checks. `loadGrantFor` and every check ignore them.

### Using a removed device again

A new DID changes who this browser is in **every app of the origin**, so mistseed makes one only after the person was told that and agreed.

```ts
status.pairAsNew = (code, signal) => pairAsNewDevice({
  code, signal, leaf: myDid, app: "my-app", store: state.store, agreed: true, shareWithLegacyApps: true, backend,
});
```

1. The button opens an explanation: the identity changes in every app on this site, there is no way back, and permissions and data tied to the old key may be lost.
   Only "Agree and continue" leads to the pairing code. Closing the dialog withdraws the consent, also while pairing runs.
2. `pairAsNewDevice` pairs under a new key. Only when that succeeded does the new DID replace the old one, in one step for all apps
   ([details](identity-key-store.md#replacing-the-did-of-a-removed-device)). After a wrong code, a refusal or a timeout nothing has changed.
   The same holds when the shared record cannot be written, but if that happens after pairing, the code is used up.
3. `mist-did-replaced` fires and the button becomes "Reload". Rooms and signers that are open, in other tabs too, use the old DID until their page is reloaded.

Without `pairAsNew` the element only says that the device was removed. An app with its own screen must explain the same points before it passes `agreed: true`.
The function refuses a device that `store` does not know to be removed. The root lists the device as a new one; the old entry stays revoked.

## Pairing, version 2

`requestGrants` and `pairWithDevice` are the browser side of [pairing v2](https://github.com/tik-choco-lab/protocol/blob/develop/docs/data-contracts/docs/did-delegation.md).
Version 1 is neither sent nor accepted, so pairing with an older mistl ends in a timeout.

- They ask for `chat`, `profile`, `ai` and `escrow` by default. Ask for `tunnel`, `file-sign` or `agreement` only when the person chose it.
- The person may approve fewer purposes than you asked for, so look at the grants you get back.
- One bad grant in the response refuses all of them, with `PAIRING_INVALID_GRANT`. Messages without a valid MAC are ignored.

Grants are saved in localStorage under `tc-shared-did-grants-v1`, as an array. They are not secret: they work only with the device's key.
`saveGrants` keeps the newest 16 of each issuer and 64 in all.

## Grants in a signed envelope

The [specification](https://github.com/tik-choco-lab/protocol/blob/develop/docs/data-contracts/docs/signed-envelope-v2.md) says which grants an envelope may carry and how they are checked.

- `signEnvelope` throws `grant` for a grant that every receiver would refuse: not a `device` grant without parent from
  `personId` to the signing device, or one with `lim`. Ask the issuer for a grant without `lim` to sign with.
- A receiver refuses the whole envelope with `grant`. Do not show it under the device's name instead.
- Without `grants` in the context, `verifyEnvelope` refuses every envelope that has a grant. Pass the `StateStore`, your own DID as
  `verifier`, and `request`, which names the purpose, action and resource of each envelope type. Return undefined for a type you do not know.
- The functions for mistseed's own types fill in `request` themselves:

| Envelope | Purpose | Resource |
| --- | --- | --- |
| `tc:profile`, `mistseed:achievements`, `mistseed:play-history` | `profile` | `*`, because the record belongs to no room |
| `tc:avatar` | `profile` | the room |
| `mistseed:lobby-*` | `profile` | the lobby room |
| Others | what the app's `grants.request` returns | same |

## Messages in a `capability` session

`createAuthGossip` exchanges state records and grants as [state.md](https://github.com/tik-choco-lab/protocol/blob/develop/docs/plans/auth/state.md) describes. Connect it to each
established `capability` session.

- `save` runs before a record is passed on, so that a peer never knows a revocation that you could forget.
- `onGrant` gets grants unchecked. If `aud` is the peer's DID, pass it to `peer.present`. If `iss` is the peer's DID and `aud` is yours,
  check it with `checkGrant`. Keep `chain[0]` with `saveGrants` only if every entry of `signed` is true, the chain has one link, and this
  device was paired with that issuer. Drop any other. `createAuthRoom` does all of this.
- `relevantRoots(did)` decides which roots a peer hears about. A `have` or `want` for another root is not answered, so that nobody can find out which roots you know. Do not return your contact list.
- A peer that took over from a root is sent the records of that root, whatever `relevantRoots` says: a new machine has no other way to list the
  devices to restore. A browser that takes over must call `addKnownRoot` with the old root's DID and return it from `relevantRoots` to receive them.
- Records beyond 10 a minute per peer, or 1 a minute per root after a burst of 5, are dropped and asked for again by `tick()`.

## State records

`openAuthState()` keeps a `StateStore` in IndexedDB (`mistseed-auth`) and joins what several tabs learned.

`StateStore` holds the records of roots you know. Save `toJSON()` after every change. `StateStore.restore` throws
`store-damaged` rather than starting empty, because a lost revocation would let a revoked device back in.
`clearConflict` is for the person's decision after checking through another channel.

`createStatePublisher` issues your own records: at most one a minute, a new one every 6 hours, and a resend every 15 minutes
while nobody has received the last one.

- Tell the person first that everyone who receives the record sees the DIDs of all their devices and that it cannot be taken back.
  Hence the required `deviceListDisclosed: true`. Records contain no device names.
- `load` must fail when it cannot read. If it answers "nothing", numbering starts again at 1, which looks like a stolen key and
  stops `tunnel`, `file-sign` and `agreement`.
- One key issues in one place. Tabs take turns through Web Locks; elsewhere pass your own `lock`.
- Warn when `needsNextRoot()` is true: without a prepared key, a lost or stolen root key cannot be replaced.
- After a succession, do not move permissions to the new root. Let the person confirm it. Their devices then appear under the new root's DID.

A browser root can renew its records only while a page is open, so it is a poor choice for `tunnel` and `agreement`.
