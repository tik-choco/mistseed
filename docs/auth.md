# Grants, state records and peer permissions

Contract of `@tik-choco/mistseed/auth`. The formats of the Grant and the state record belong to the protocol
([grant.md](https://github.com/tik-choco-lab/protocol/blob/develop/docs/plans/auth/grant.md),
[state.md](https://github.com/tik-choco-lab/protocol/blob/develop/docs/plans/auth/state.md)); mistseed runs their test vectors.
This page describes what mistseed adds: how to use them, and the messages that carry them.

**Status: draft.** Pairing messages v2, the envelope field `grant` and the `mist-auth` messages below were defined
together with this implementation. mistl and mistai need the same definitions before the two can work together.

## The rule

A transport ID (`from`) is for addressing, routing and rate limits. Permission comes only from the DID proved in an
authenticated session, or from a signature on the message itself.

mistseed does not contain the session. Give `createPeer` a function that returns the DID proved in an established session
of a given purpose. A DID from a hello message or looked up by a transport ID does not qualify.

```ts
import { createPeer, StateStore } from "@tik-choco/mistseed/auth";

const peer = createPeer(roomId, { did: purpose => sessions.get(peerId, purpose)?.did }, {
  self: myDid, store, allow: person => friends.has(person), deny: did => blocked.has(did),
});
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

## Pairing, version 2

Room, code and MAC are those of `did-delegation.md`. The messages carry `v: 2`; version 1 is neither sent nor accepted, so
pairing with an older mistl ends in a timeout.

| Message | Fields besides `v`, `type`, `nonce`, `mac` |
| --- | --- |
| `tc-did-pair:request` | `leaf`, `app`, `use`: requested purposes |
| `tc-did-pair:response` | `grants`: 1 or more Grants |
| `tc-did-pair:error` | `code`, `message` |

The browser accepts the response only if every grant is valid now, `rel: "device"`, without parent, for its own `leaf`, from
one and the same issuer, and for a purpose it asked for, at most one per purpose. The device with the root key may grant fewer.
A browser asks for `chat`, `profile`, `ai` and `escrow` by default. Ask for `tunnel`, `file-sign` or `agreement` only
when the person chose it.

Grants are saved in localStorage under `tc-shared-did-grants-v1`, as an array. They are not secret: they work only with the device's key.

## Grants in a signed envelope

An envelope v2 may have the field `grant`, at most 2,048 bytes as canonical JSON, never together with `delegation`. It is one
`device` grant without parent, `iss` = `personId`, `aud` = `fromId`. The envelope's signature covers it. Receivers that do not know the field
refuse the envelope with `person`.

A grant is judged at `ts` for a record and at the time of receipt for a peer message. Revocation and succession apply whatever the
`ts`, since the signer chooses it. Any failure refuses the envelope with `grant`; it is not shown as the device's.

| Envelope | Purpose | Resource |
| --- | --- | --- |
| `tc:profile`, `mistseed:achievements` | `profile` | `*`, because the record belongs to no room |
| `tc:avatar` | `profile` | the room |
| `mistseed:lobby-*` | `profile` | the lobby room |
| Others | what the app's `grants.request` returns | same |

## Messages in a `capability` session

Strict JSON, `{ "t": "mist-auth", "v": 1, "type": … }` plus exactly one field. Others are ignored. A message is at most 512 KiB.

| `type` | Field | Meaning |
| --- | --- | --- |
| `have` | `states`: up to 64 of `{ root, seq, digest, conflict }` | The latest record held of each root; `conflict` has the two digests of a conflict, else none |
| `want` | `roots`: up to 64 DIDs | Send what you hold of these |
| `state` | `records`: up to 8 strings | State records, each as the text that was signed and received |
| `grant` | `grants`: up to 8 strings | Grants for the sender's own use, or new ones issued to the receiver |

- Each side sends `have` when the session is established, and `want` for shared roots it knows nothing about.
- A side answers `have` with `want` for what it lacks and `state` for what the other lacks.
- For a root, a side sends the latest record, both records of a conflict, and any older one with a revocation that the latest lacks.
- A record is passed on when it is a new latest one, reveals a conflict, or contains an unseen revocation, and only after it was saved.
- `relevantRoots(did)` decides which roots a peer hears about. A `have` or `want` for another root is not answered, so that nobody can find out which roots you know. Do not return your contact list.
- Records beyond 10 a minute per peer, or 1 a minute per root after a burst of 5, are dropped and asked for again by `tick()`.

## State records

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
- After a succession, do not move permissions to the new root. Let the person confirm it.

A browser root can renew its records only while a page is open, so it is a poor choice for `tunnel` and `agreement`.
