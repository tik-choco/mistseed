# DID key store v1

`ensureSharedDidSigner` in `@tik-choco/mistseed/identity` signs with the shared DID while the private key stays in IndexedDB as a non-extractable `CryptoKey`. It replaces `ensureSharedDidIdentity`, which returns the private key and keeps it as plaintext.

A script running on the same origin can still use the key to sign. What it can no longer do is copy the key out of the store and use it elsewhere. While plaintext records exist (below), that protection is not complete.

## Storage

| Place | Content |
| --- | --- |
| IndexedDB `tc-shared-did-keys` v1, store `keys`, key `<did>` | `{ v: 1, identity: PublicDidIdentity, privateKey: CryptoKey }` |
| Same database, store `bindings` | `app:<app>`, `shared` and `replaced:<old did>`, each a DID string |
| localStorage `<app>-did-public-v1`, `tc-shared-did-public-v1` | `PublicDidIdentity` JSON, readable synchronously. No private key |

The plaintext shared record is the mistlib key-value entry `tc-shared-did-identity-v1`, which stays on this device. `tc-shared-did-identity-cid-v1`
in localStorage then holds `kv:tc-shared-did-identity-v1`. Earlier versions put a CID there; `nodeStorageBackend()` moves that record and deletes its blocks.
An app with such a version cannot read the entry: it uses its mirrors or the legacy ones, or else creates a DID of its own, and publishes a CID again.
Deploy the apps of an origin together. If the two records differ, the earlier DID stays as long as any app's mirror holds it.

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

## Failures

No failure leads to a new DID by itself.

| Situation | Result |
| --- | --- |
| IndexedDB fails, plaintext key of the same DID exists | Signs with that key, `persisted: false` |
| IndexedDB fails, no such key | `DidKeyStoreError` `KEY_STORE_UNAVAILABLE`. Retry later |
| A DID is recorded but its key is gone, or the shared record cannot be read | `DidKeyStoreError` `KEY_MISSING` |

For `KEY_MISSING`, first retry with a `backend`, since the shared record may only be out of reach. If the key is really lost, tell the user that the old DID cannot be recovered, and call again with `allowReplacement: true` only when they agree.

## Replacing the DID of a removed device

`pairAsNewDevice` is the only other way to a new DID. It needs the person's consent ([auth.md](auth.md#using-a-removed-device-again)) and happens after pairing succeeded.

- One transaction moves every binding from the old DID to the new one and records `replaced:<old did>`. An app that finds the old DID later, for example in its
  plaintext mirror, follows that record. Apps bound to a different DID keep theirs.
- The public records in localStorage are rewritten. With `shareWithLegacyApps: true`, so are the plaintext mirrors and the shared record that hold the old DID,
  so that older apps change too. Pass the `backend`; without it the shared record is emptied and older apps fall back to the mirrors.
- The old key stays in `keys` and is not used any more. mistseed does not move data that an app protected with it.

## Migrating the apps of an origin

Apps on one origin share the DID, and older apps know only the plaintext records. An app that finds none creates a different DID.

1. Move each app to `ensureSharedDidSigner({ app, backend, shareWithLegacyApps: true })`. A key created in this phase is also written to the app's mirror, and published as the shared record if the browser has none. An existing shared record is never stored again.
2. When every app on the origin has been deployed with the new call, switch to `shareWithLegacyApps: false`. From then on private keys are not written outside IndexedDB.
3. Removing the old plaintext records comes last and cannot be undone. mistseed does not do it.

`ensureSharedDidIdentity` still behaves as before and still writes plaintext. An app that resolves its own mirror before the shared record (tc-storage) must check that both hold the same DID before it switches.
