# Peer DID proof v1

A peer proof binds a browser's Ed25519 `did:key` to a specific room and transport peer ID. It is not a signature over the remaining profile fields and has no timestamp or nonce. Verify using the receiving transport's room and sender ID, not a peer's self-reported values.

## Signing payload

The exact UTF-8 string, with LF separators and no trailing newline, is:

```ts
`${context}\n${room}\n${peerId}`
```

Default `context`: `mistseed/peer-did/v1`. A migrating application can sign with its old context (e.g. `tc-linkai/peer-did/v1`) and pass a trusted allowlist of contexts to verification. The context is not transmitted in the proof. Verification defaults to the single mistseed context; providing `contexts` replaces that default.

## Wire fields and bounds

```ts
interface PeerDidProof {
  did: string;
  didSig: string;
  delegation?: DelegationV1;
}
```

- `room`, `peerId`, and each accepted `context`: nonempty strings, at most 128 UTF-16 code units each; no LF (the delimiter).
- `did`: at most 128 characters and a well-formed Ed25519 `did:key` with base58btc multibase and Ed25519 multicodec.
- `didSig`: exactly 86 characters matching `[A-Za-z0-9_-]{86}`, the unpadded base64url encoding of the leaf's 64-byte Ed25519 signature.
- The proof must be a plain object (Object or null prototype) with own `did` and `didSig` properties. Extra profile fields are ignored. Missing, malformed, tampered, out-of-bound, or unverifiable leaf proofs return `null` without throwing.
- `delegation` is an old format that some peers still send. It is ignored; `parseWireDelegation` copies its bounded fields for display.

## Result

`{ did, leaf }`, both the DID that signed. A proof never makes a device act for its root: use a [grant](auth.md) in an authenticated session for that.

A proof covers only the context, the room and the peer ID, so anyone who saw it can show it again under the same peer ID. Do not use it for new permissions.

## Profile size budget

`attachProof(profile, proof, { maxBytes: 7800 })` shallow-merges proof fields into a new profile. It measures the UTF-8 byte length of the JSON result, dropping an old `delegation` if it is over the budget (7,800 bytes by default, leaving headroom for framing in an 8 KiB envelope). It does not truncate the profile or remove the leaf proof. The caller remains responsible for the final frame size and serialization.
