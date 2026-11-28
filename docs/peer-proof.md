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
- Optional `delegation`: a v1 object with `v: 1`, string `root` and `leaf` (each ≤128), `iat` and `exp` (each ≤40), and `sig` (≤128). `parseWireDelegation` copies just those bounded fields or returns `undefined` without throwing.

## Delegation

After leaf signature verification, verify the delegation according to the protocol's `did-delegation.md` v1 rules using `verifyDelegation` from `./identity`, pinned to the signing leaf. This checks the root signature, distinct valid DIDs, issuance/expiry, maximum lifetime and clock-skew allowance. If valid, return `{ did: root, leaf: did }`. Otherwise return `{ did, leaf: did }`; malformed, expired, foreign or tampered delegation never invalidates an otherwise valid proof. Delegation is attached only when its leaf matches the signing identity; it is independently root-signed, not part of the leaf payload. `proofDid` is a convenience for already-trusted locally produced proofs, not a verifier.

## Profile size budget

`attachProof(profile, proof, { maxBytes: 7800 })` shallow-merges proof fields into a new profile. It measures the UTF-8 byte length of the JSON result, dropping only `delegation` if it is over the budget (7,800 bytes by default, leaving headroom for framing in an 8 KiB envelope). It does not truncate the profile or remove the leaf proof. The caller remains responsible for the final frame size and serialization.
