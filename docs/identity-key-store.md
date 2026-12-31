# DID key store v1

`ensureSharedDidSigner` in `@tik-choco/mistseed/identity` signs with the shared DID while the private key stays in IndexedDB as a non-extractable `CryptoKey`. It replaces `ensureSharedDidIdentity`, which returns the private key and keeps it as plaintext.

A script running on the same origin can still use the key to sign. What it can no longer do is copy the key out of the store and use it elsewhere. While plaintext records exist (below), that protection is not complete.

## Storage

| Place | Content |
| --- | --- |
| IndexedDB `tc-shared-did-keys` v1, store `keys`, key `<did>` | `{ v: 1, identity: PublicDidIdentity, privateKey: CryptoKey }` |
| Same database, store `bindings` | `app:<app>`, `shared` and `replaced:<old did>`, each a DID string. `unfinished` while a replacement still has plaintext copies to rewrite: `{ from, plaintext, shared }`, with the new private key. `prepared` with the same fields while a replacement writes the shared record |
| localStorage `tc-shared-did-renewal-v1` | `{ [did]: <ms> \| null }`: until when no app offers a renewal of that DID, `null` for never |
| localStorage `tc-shared-did-unfinished-v1` | `1` while `unfinished` or `prepared` may exist |
| localStorage `<app>-did-public-v1`, `tc-shared-did-public-v1` | `PublicDidIdentity` JSON, readable synchronously. No private key |

The plaintext shared record is the mistlib key-value entry `tc-shared-did-identity-v1`, which stays on this device. `tc-shared-did-identity-cid-v1`
in localStorage then holds `kv:tc-shared-did-identity-v1`. Earlier versions put a CID there; `nodeStorageBackend()` moves that record and deletes its blocks.
It deletes them only after the entry was read back. Before the pointer changes, the CID goes to `tc-shared-did-identity-old-cids-v1` (localStorage, separated by spaces)
and stays there until the blocks are gone, so a deletion that failed or was cut off is repeated on the next call. Up to 0.4.4 it was not repeated.
Blocks that other data of the origin may need are kept, and the CID with them: [Deleting the blocks of the shared record](shared-blocks.md) has the conditions. Up to 0.4.4 they were deleted without that check.
While it cannot be checked whether other data needs them, `tc-shared-did-identity-cid-v1` keeps the CID as well.
Those blocks are found again only while the entry is still an exact copy of them, not after the DID was replaced or when the entry of another DID was kept.
An app with such a version cannot read the entry: it uses its mirrors or the legacy ones, or else creates a DID of its own, and publishes a CID again.
Deploy the apps of an origin together. If the two records differ, the earlier DID stays as long as any app's mirror or public record, or an `app:<app>` or `shared` binding, holds it.
Livetail's mirror does not count here, because Livetail does not read the shared record and its mirror may hold a DID that was replaced.
If none of them holds it but one of them cannot be read, both records stay as they are and the read fails (`KEY_STORE_UNAVAILABLE` unless a mirror stands in).

A record without `createdAt` is read as `1970-01-01T00:00:00.000Z`, so copies written from it stay recognizable as undated.

`getStoredPublicDid({ app })` reads the app's public record synchronously, falling back to the public part of its plaintext mirror.

## Which DID an app gets

The first match wins:

1. The DID this app is already bound to (IndexedDB, then `<app>-did-public-v1`).
2. The shared record behind `tc-shared-did-identity-cid-v1`, if a `backend` is given.
3. The app's mirror `<app>-did-identity-v1`.
4. The DID another app stored in this key store.
5. The legacy mirrors, in order.
6. A new DID.

An existing plaintext key is imported under the same DID. It is stored only after a test signature verifies against that DID. Signatures are byte-identical to those of the plaintext key, so secrets derived from a signature stay the same.

With `shareWithLegacyApps: true`, an app that takes over a DID from the shared record or a legacy mirror also writes that key to its own mirror, unless the mirror holds a key already.
This happens only when the app first takes the DID over, not on later calls. With `false`, no plaintext is written.

## Failures

No failure leads to a new DID by itself.

| Situation | Result |
| --- | --- |
| IndexedDB fails, plaintext key of the same DID exists | Signs with that key, `persisted: false` |
| IndexedDB fails, no such key | `DidKeyStoreError` `KEY_STORE_UNAVAILABLE`. Retry later |
| The shared record cannot be read at the moment, and neither a pointer nor anything else records a DID | `DidKeyStoreError` `KEY_STORE_UNAVAILABLE`. Retry later |
| localStorage cannot be read, in whole or for a key that may record a DID, and no other record names one | `DidKeyStoreError` `KEY_STORE_UNAVAILABLE`. Retry later |
| A DID or a pointer is recorded but the key cannot be had, or the shared record or a public record is damaged, even without a pointer | `DidKeyStoreError` `KEY_MISSING` |

`ensureSharedDidIdentity` throws the same errors when a shared record exists but cannot be read and no mirror stands in. With a mirror it uses that. It then repairs a damaged record, but leaves one that it failed to read untouched.

Both functions remember a read of localStorage that failed until they return, even when a later read of the same key works. Without the shared record, they do not go on to
the records after an app mirror or legacy mirror that failed, since those may name another DID. `ensureSharedDidSigner` does the same for its public records. They throw `KEY_STORE_UNAVAILABLE` and change nothing;
the next call reads everything again. Even with `allowReplacement: true`, neither overwrites a mirror that it could not read. `ensureSharedDidIdentity` then does not store the new DID anywhere, so a later call finds the old one if the mirror can be read again.

`ensureSharedDidIdentity` also looks for a DID of `ensureSharedDidSigner` before it creates one, that is, when there is neither a shared record nor a mirror:

| Found | Result |
| --- | --- |
| A public record of any app, even a damaged one, or an `app:<app>` or `shared` binding | `KEY_MISSING`. The key in IndexedDB cannot be exported, so this function cannot return it |
| Neither, but IndexedDB or a read of localStorage fails | `KEY_STORE_UNAVAILABLE`. Retry later. This includes browsers that block either of them, where a first start used to create a DID |
| Neither, and everything could be read, or the browser has no IndexedDB at all and localStorage could be read | A new DID |

For `KEY_MISSING`, first retry with a `backend`, since the shared record may only be out of reach. If the key is really lost, tell the user that the old DID cannot be recovered, and call again with `allowReplacement: true` only when they agree.

## Replacing the DID of a removed device

`pairAsNewDevice` and `renewSharedDid` (below) are the only other ways to a new DID. `pairAsNewDevice` needs the person's consent ([auth.md](auth.md#using-a-removed-device-again)) and happens after pairing succeeded.

- One transaction moves every binding from the old DID to the new one and records `replaced:<old did>`. An app that finds the old DID later, for example in its
  plaintext mirror, follows that record. Apps bound to a different DID keep theirs.
- The public records in localStorage are rewritten. With `shareWithLegacyApps: true`, so are the plaintext mirrors and the shared record that hold the old DID,
  so that older apps change too. Pass the `backend`; without it the shared record's pointer is emptied and older apps fall back to the mirrors.
- The plaintext mirrors are every `<app>-did-identity-v1`, the `legacyKeys`, and tc-livetail's `tc-livetail:did-identity-v1`, which has a colon. Livetail need not be open.
  A mirror that holds another DID, or no valid key, stays as it is. mistseed 0.4.4 and earlier skip the colon key, so the old private key stays there until Livetail is opened
  in a version that follows the replacement. The colon key is not one of the default `legacyKeys`: Livetail may have a DID of its own, and other apps do not take it over.
- With a `backend`, the shared record is written first and read back, and only then do the bindings, the public records and the mirrors change. Apps that read the
  record would otherwise use another DID than the key store.
  - If that write fails, the new key is dropped, the old DID stays everywhere, and the call throws `KEY_STORE_UNAVAILABLE`. The present record is written once more
    before pairing, so a store that does not work uses up no pairing code. If it fails only after pairing, the person needs a new code.
  - If the page closes in between, or the record cannot even be read after a failed write, the old DID stays in use until the next call that can read the record:
    it completes the switch when the record holds the new key and drops the attempt otherwise. So a call that threw may, in this one case, still take effect later.
- If the page closes after the switch, the next call of `ensureSharedDidSigner` or `ensureSharedDidIdentity` in any app rewrites the remaining copies.
- After a replacement without a `backend`, the shared record holds the old DID until a call with a `backend` can write it. Until then both functions return
  the new DID, and neither the pointer nor the mirrors go back. An app with its own code must prefer its mirror to the record while the pointer is an empty string.
- The switch holds the Web Locks `tc-shared-did-identity-v1` and `tc-shared-did-identity-cid-v1`, taken in this order. An app that resolves the DID with its own code
  must hold both, in the same order, from reading the record to writing its mirror. Do not call `pairAsNewDevice` or `renewSharedDid` while holding one: they would wait forever.
- The old key stays in `keys` and is not used any more. mistseed does not move data that an app protected with it.

## Renewing the shared DID

`renewSharedDid` gives a browser a new shared DID without pairing. It is for DIDs created before the date in `src/identity-renewal-date.ts`, and for records without a date.
**The date is not set yet**: until then `sharedDidRenewal` never asks and `renewSharedDid` refuses. It may be set only when every app of the origin runs a version that keeps the shared record in the key-value store,
and only as the last step of [the release order](#release-order).

```ts
const backend = await nodeStorageBackend();
const { ask } = await sharedDidRenewal({ did, backend });   // did: the DID this app uses now
// "Later":  postponeSharedDidRenewal({ did });              no app of the origin asks for 7 days
// "Agree":  await renewSharedDid({ app, did, agreed: true, backend, signal });  then offer to reload
```

Tell the person all of this, and [what to do in Livetail](#livetail-after-a-renewal), before you pass `agreed: true`:

1. The DID changes in every app of this site, for good.
2. Others see somebody else. Friends, permissions and paired devices have to be set up again. Grants name the old DID, so each paired device pairs again.
3. The old key is not revoked: whoever has it can go on using the old DID. The person should give the new DID to others in a way that proves who they are.
4. Data and shared links tied to the old key may stop working.

mistseed neither announces the new DID with a signature of the old key nor accepts such an announcement, since the old key proves nothing here.

- If it throws, the old DID stays, apart from the one case described above. It replaces everything in the same way.
- When several tabs renew at once, all get the same new DID.
- Afterwards no mirror and no shared record holds the old private key. The non-extractable old key stays in `keys`.
- Open rooms and signers use the old DID until their page is reloaded.

### Release order

1. Deploy tc-livetail with commit `56cd08a9c7cf`, which follows a replaced DID, together with the other apps of the origin. Do not deploy Livetail alone.
2. Deploy the apps that can replace the DID with a mistseed later than 0.4.4, which also rewrites `tc-livetail:did-identity-v1`.
3. Only then set `RENEW_DIDS_CREATED_BEFORE`, and release and deploy that version.

### Livetail after a renewal

Pairings do not move to the new DID. If Livetail used the old one, the person has to:

1. Reload Livetail and pair with **each host** again.
2. Pair with mistl again, if it was paired with this browser.
3. On each host, find the old DID with `livetail peers list` and run `livetail peers revoke '<old-browser-did>'`. Pairing again adds an entry and does not remove the old one,
   so until then whoever has the old key can still use that entry.

Livetail describes the same steps in its [protocol document](https://github.com/tik-choco/tc-livetail/blob/develop/docs/protocol.md#renewing-the-did).

## Migrating the apps of an origin

Apps on one origin share the DID, and older apps know only the plaintext records. An app that finds none creates a different DID.

1. Move each app to `ensureSharedDidSigner({ app, backend, shareWithLegacyApps: true })`. A key created or taken over in this phase is also written to the app's mirror, and published as the shared record if the browser has none. An existing shared record is never stored again.
2. When every app on the origin has been deployed with the new call, switch to `shareWithLegacyApps: false`. From then on private keys are not written outside IndexedDB.
3. Removing the old plaintext records comes last and cannot be undone. mistseed does not do it.

`ensureSharedDidIdentity` still writes plaintext. An app that resolves its own mirror before the shared record (tc-storage) must check that both hold the same DID before it switches.
