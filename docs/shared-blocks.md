# Deleting the blocks of the shared record

Earlier versions of the apps stored the shared identity record, which holds the private key, as mistlib blocks: a chunk with the
content and a manifest that lists it. Peers that know the CID can fetch them, so the app that starts first moves the record to the
key-value store and deletes the blocks.

Equal content has the same chunk on the whole origin, whoever stored it. If the user saved a copy of the record as a file, both have one
chunk, and deleting it breaks the file. So the first app must check everything on the origin, not only its own data.

## Conditions

The blocks may be deleted only when all of these hold. They apply to every app, in whatever order the apps start.
`deleteRecordBlocks` in [src/local-blocks.ts](../src/local-blocks.ts) checks 2 to 6; its caller `nodeStorageBackend` checks 1.

1. The chunk is a valid identity record. A valid record can be read back from the key-value entry `tc-shared-did-identity-v1`, and
   `tc-shared-did-identity-cid-v1` points to that entry when the first block is deleted.
2. The record's manifest has the name `tc-shared` or `did-identity.json`, the only names that the apps used.
3. Every other manifest that lists the chunk is, byte for byte, the manifest of the same record under one of these two names, and was
   stored at least 10 seconds ago. These copies are deleted too.
4. Neither the CID of the chunk nor that of any manifest to be deleted appears in
   - a **pin**, except the pin of the record's own manifest, because older versions of tc-storage pinned every record they shared;
   - **localStorage**, in a key or a value, except mistseed's list `tc-shared-did-identity-old-cids-v1`, and `tc-shared-did-identity-cid-v1`
     while it names the very record that is being moved;
   - another **key-value entry**, in its name or value;
   - **IndexedDB**, in a key, a value, bytes or a Blob of any database;
   - the **content of any other block**, including a CID that is cut where a file continues in its next chunk.
5. All of this could be read.
6. The manifests, pins, localStorage and key-value entries are checked again right before the deletion, because apps store things without a lock.

The chunk goes first, since the manifests give nothing away without it, and the record's own manifest last, since it leads to the rest
when the deletion is cut off.

The pointer `tc-shared-did-identity-cid-v1` keeps the CID of the old record until the check has an answer. The DID stays the same in every case:

| Answer | Blocks | Pointer |
| --- | --- | --- |
| Nothing else needs the blocks | Deleted | Changes to the entry right before the deletion |
| Something needs them, or the manifest has another name | **Every block stays** | Changes to the entry. mistseed keeps the CID in its list and checks again on the next `nodeStorageBackend()`, so the blocks go once nothing needs them any more |
| It cannot be told | **Every block stays** | **Stays as it is.** The next `nodeStorageBackend()` tries again. The record in the key-value store is used meanwhile |

It cannot be told when, for example, the browser lists an IndexedDB database without a name or cannot list or open them, the pins have an unknown format, mistlib's key-value
folder is not found, or a copy of the record was stored less than 10 seconds ago. A reference that is found before such an obstacle still counts as found.
If the check succeeded but a block could not be deleted, the pointer stays changed, and mistseed deletes the rest on the next `nodeStorageBackend()` from its list.

## What stays open

- **Kept blocks still contain the key, and a peer that knows the CID can fetch it.** Losing a user's file cannot be undone, so the file comes first.
- After old versions of both tc-storage and another app, a pinned `did-identity.json` and a `tc-shared` may list the same chunk. When the pointer names `tc-shared`, the
  other pin counts, and the key stays. A pin says nothing about who set it. mistseed up to 0.4.4 deleted these blocks. Removing them safely
  is left to tc-chat, which needs its own narrower conditions.
- tc-chat (`b3db0b3`) counts mistseed's list as a reference, so it keeps the key whenever the CID is in the list, even when nothing needs the blocks.
  [tc-chat.patch](../interop/shared-blocks/patches/tc-chat.patch) leaves this key out, as condition 4 does. It is not in tc-chat's `develop` yet.
- References that are encrypted, compressed or not written as the usual text cannot be seen, nor can those in sessionStorage, Cache Storage or files that an app itself
  keeps in the origin private file system.
- Another app may still store a reference between the last check and the deletion.
- The key of another DID that an old app published is not copied before its blocks are deleted, as before. tc-chat copies it.

The check reads every block, once per record: 2.9 s with 5,000 chunks of 160 kB in Chromium, and no time when there is no old record.
In mistseed it is repeated on each start while only the content of another block refers to the record, or while it cannot be told. An app that stops waiting after 5 seconds, as tc-lingo and tc-books do,
must not treat that as a failed deletion and set the pointer back while the check is still running.

## Apps

Checked on 2027-01-01 by running each app's own code at the head of `develop`, with the app as the first to start.

| App | Commit | Deletes blocks that other data needs | Needed |
| --- | --- | --- | --- |
| tc-chat | `b3db0b3` | No, but keeps the key when mistseed's list names it | [tc-chat.patch](../interop/shared-blocks/patches/tc-chat.patch) |
| mistseed | `59b703f` | No | Nothing. Apps that call `nodeStorageBackend()` get the fix with the next release |
| tc-storage | `7ec8f9e` | No | Nothing |
| tc-vrm-viewer | `fdb922d` | **Yes** | [tc-vrm-viewer.patch](../interop/shared-blocks/patches/tc-vrm-viewer.patch) |
| tc-lingo | `47ec1a1` | **Yes** | [tc-lingo.patch](../interop/shared-blocks/patches/tc-lingo.patch) |
| tc-books | `e51835e` | **Yes** | [tc-books.patch](../interop/shared-blocks/patches/tc-books.patch) |
| tc-music | `3d1a94c` | **Yes** | [tc-music.patch](../interop/shared-blocks/patches/tc-music.patch) |

"**Yes**" means all six references of the check: a file with the same content, the pin of another copy, IndexedDB, a key-value entry, localStorage and the content of
another file. **As long as one of these apps is not fixed, the data is lost when that app starts first**, whatever the others do.
When the record was stored under both names and nothing else needs it, the same apps delete the key but leave one manifest behind, which holds no key.

tc-travel (`5ca6718`) only reads the shared record. This was read in its code, not run.

### The patches

Each patch applies to the commit in the table and brings its tests. The one for tc-chat only leaves mistseed's list out of its own check, both for the current record and for
those of DIDs that are no longer used. The other four add the same module, `retireRecordBlocks`, in the style of the app. It follows the conditions and the table above. If the page is closed during
the check, the next start does it again. tc-lingo and tc-books still wait for 5 seconds at most; the check then goes on, and nothing sets the pointer back.
These apps keep no list of old CIDs, which makes three differences from mistseed:

- The pointer changes right before the last check instead of right after it. If that check fails, it is set back to the old record.
- When a block cannot be deleted, the pointer is set back to the old record as well, so the next start tries again.
- When something else needs the blocks, the pointer changes for good, and these apps do not look at the blocks again.

## Run the check again

```sh
npm ci && npm run build
npx playwright-core install --only-shell chromium   # once
node interop/shared-blocks/run.mjs                  # about a minute; exit code 0 when every fixed case passes
```

[run.mjs](../interop/shared-blocks/run.mjs) clones the apps at the commits above and builds a page for each that calls the app's own function for resolving the shared
DID, with the app's own dependencies. In real Chromium it puts a made-up identity and made-up data on an empty origin, opens the apps one after another, and
compares every block, key-value entry, localStorage entry and the test's database before and after. The network is cut off. It covers eleven cases: seven in which something else needs
the blocks, one of them with the record also on mistseed's list, and four in which they must go (the record alone, pinned by tc-storage, stored under both names, and on mistseed's list).

- **present**: each app unchanged and alone. The table above comes from this part.
- **fixed**: the same apps with their patches, and mistseed from the working tree. Each alone, then in all 24 orders of tc-storage, tc-vrm-viewer, tc-chat and mistseed,
  and in three more that start with tc-lingo, tc-books and tc-music. All 77 cases alone and all 297 in order passed: other data was never changed, and the blocks went when nothing needed them.

Once a patch is in an app's `develop`, set the app's `commit` in `run.mjs` to it, and remove `patch: true` and the patch. Its row in **present** must then pass.

The last results are in [results.json](../interop/shared-blocks/results/results.json). `src/__tests__/identity.test.ts` and the tests in the patches have further references, such as bytes in
IndexedDB, split CIDs and unreadable pins.
