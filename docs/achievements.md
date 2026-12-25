# Achievement record v1

`@tik-choco/mistseed/achievements` records play time, play sessions, the first and last play dates and unlocked achievements per app. It works offline, joins the records of the person's devices, and can sign what the person chooses to share with their DID.

The v1 record and its signed form are unchanged. The play count, dates, sync and sharing were added next to them.

## What the numbers do not prove

**The play time and achievements are self-reported, and mistseed does not guarantee that they are correct.** Anyone can edit localStorage, change the device clock or call the API directly. A valid signature shows that the holder of the DID stated these values and that they have not been changed since. It does not show that the person played or earned anything. Do not use the values for rankings, rewards, access control or anything else that needs proof.

Honest use also has limits:

- Play time is the time a page of the app was visible while tracking, whether or not the person interacted. Two visible windows both count.
- One step adds at most 60 seconds, so a device that slept while the page was visible does not add the whole sleep.
- Time since the last save (every 15 seconds, and when the page is hidden, closed or stops tracking) is lost if the browser crashes. Simultaneous writes from two tabs can lose one of them.
- All dates come from the device clock. A first play recorded while the clock was years behind stays the oldest.

UI, rankings and matchmaking are out of scope.

## Play sessions and dates

A session starts when a tracked page is visible and the last activity on this device was more than 5 minutes ago (`sessionGapMs`, at least 1 minute).

- Reloads, reconnects, further tabs and returning to the page within the gap continue the session. Activity is saved every 15 seconds, so a crash does not change this.
- Hidden pages start nothing. Coming back to a page, or waking a device, after the gap starts another session.
- Each device counts its own starts. Playing on two devices at once is two sessions.
- `firstPlayedAt` and `lastPlayedAt` cover tracked play and unlocks. They are `null` while nothing is known.

## Record

```ts
interface AchievementRecordV1 {
  v: 1;
  app: string;
  playMs: number;
  updatedAt: number;
  achievements: { id: string; unlockedAt: number }[];
}
```

- `app`: 1–64 ASCII letters, digits, `.`, `_` or `-`, starting with a letter or digit.
- `playMs`: total visible time in milliseconds.
- `updatedAt`, `unlockedAt`: Unix epoch milliseconds. `updatedAt` is 0 if nothing was recorded.
- `achievements`: at most 500, in unlock order, with unique IDs. `id` follows the same rule as `app` and may also contain `:`.
- All numbers are safe integers of 0 or more.

IDs must stay stable across releases. Titles, descriptions and icons are not stored; each app keeps its own list. An app that shows another app's record has only the IDs unless it gets that list some other way.

Readers ignore unknown fields. An incompatible change increases `v`.

## Storage

| localStorage key | Contents |
| --- | --- |
| `tc-shared-achievements-v1:<app>` | The record above, for what this device recorded, plus `device` |
| `tc-shared-achievements-history-v1:<app>` | The [sync state](#sync-state), plus `device` and `activeAt` (the last activity) |

`device` is a random ID for this app in this browser. It is stored under both keys, so that losing one of them does not give the same play time a second ID.

Every app on the same origin can read and write these keys. An app writes only its own. mistseed treats damaged JSON or an invalid record as empty and replaces it on the next save, but never overwrites a record with a larger `v`.

### Records from older versions

Nothing has to be converted. An existing v1 record is read as this device's part:

- Its play time and achievements continue. Sessions are counted from the update on, because earlier ones were not recorded.
- `firstPlayedAt` becomes the oldest date in the record (an unlock, or `updatedAt`). The real first play may have been earlier.
- `lastPlayedAt` becomes `updatedAt`.

An older mistseed can go on using the v1 key. The next save or sync takes over what it added.

## Sync state

`store.snapshot()` returns it, and `store.merge(snapshot)` joins one from another device of the same person.

```ts
interface AchievementSyncV1 {
  v: 1;
  app: string;
  devices: Record<string, { playMs: number; playCount: number; firstPlayedAt: number | null; lastPlayedAt: number | null }>;
  achievements: { id: string; unlockedAt: number }[];
  sharing?: { to: "nobody" | "everyone" | string[]; fields: string[]; changedAt: number };
}
```

| Part | Merged by | Shown as |
| --- | --- | --- |
| `playMs`, `playCount` of one device | The larger value; only that device increases them | The sum over devices |
| `firstPlayedAt` / `lastPlayedAt` | The oldest / the latest | The same over devices |
| `achievements` | All IDs, each with its oldest `unlockedAt` | The same |
| `sharing` | The latest `changedAt` | The same |

The result does not depend on order, repetition or delay, so no device has to be online at the same time and nothing is counted twice.

- A device whose storage was cleared gets a new ID. Its former part comes back from the vault and stays in the total.
- **Never copy these localStorage keys to another device, e.g. in an app's own backup.** Two devices with one ID overwrite each other's counts. Copy `snapshot()` and use `merge` instead.
- Merged achievements can exceed 500. All are kept, but `unlock` adds no more and signed forms contain the oldest 500.
- An added field increases `v` and the vault schema. Otherwise an older device would drop it from the vault again and again.

### Through a vault

`achievementsVaultAdapter(store)` is an adapter for `createVault` of [mistvault](https://github.com/tik-choco-lab/mistvault), with app ID `mistseed-achievements.<app>` and schema `mistseed-achievements-sync/v1`. The vault encrypts the state, keeps it in the distributed storage of a mistl node, and merges again after a conflict or when it is back online. Devices belong to one person if they have the same vault code. The vault is off until the person turns it on.

While playing, the vault hears of growing play time every 5 minutes, and at once of a start, a stop or an unlock.

### Through another channel

A snapshot is private and is not signed. Before sending or merging one in a session, check both of these for the peer in [`createAuthRoom`](auth.md):

- `peer.person` is the person of this device: `rootOfDevice(self) ?? self`.
- `peer.can("profile")` is true.

## Privacy and sharing

The play history stays on the device, and in the person's own vault if they turned it on. The person decides about anything more:

```ts
store.setSharing({ to: [friendDid], fields: ["playCount", "lastPlayedAt"] });
const envelope = await sharePlayHistory(identity, store, { viewer: peer.person });
```

- The default is `{ to: "nobody", fields: [] }`. `to` can be `"everyone"` or up to 100 DIDs. `fields` can contain `playMs`, `playCount`, `firstPlayedAt`, `lastPlayedAt` and `achievements`.
- Call `setSharing` only for a choice that the person made in your UI. It also applies to their other devices once they sync. Until then, a device that is offline uses the choice it knows.
- `sharePlayHistory` returns `undefined` when `viewer` may see nothing. Take `viewer` from an authenticated session.
- A shared record is signed, not encrypted. Send it in a session. A viewer can keep or show it after the person has changed their mind.
- **`signAchievements` and `read()` do not ask `sharing()`.** They exist from before; `read()` leaves out the play count and dates. Use `sharePlayHistory` for new code.
- Other apps on the same origin can read localStorage.

### Shared form

A signed envelope like the one [below](#signed-form), with `type` and `collection` `mistseed:play-history` and this `body`:

- `v` (1) and `app`, as in the record.
- The chosen fields only.
- `to`: the DID of the viewer. Absent when shared with everyone.

`verifyPlayHistory(raw, { self })` refuses a record whose `to` is not `self`, with `play-history-audience`.

## Signed form

A [TC Signed Envelope v2](https://github.com/tik-choco-lab/protocol/blob/main/docs/data-contracts/docs/signed-envelope-v2.md) of kind `record`:

| Field | Value |
| --- | --- |
| `type`, `collection` | `mistseed:achievements` |
| `recordId` | `<personId>:<app>` |
| `op` | `put` |
| `rev` | `1` |
| `ts` | Time of signing |
| `body` | The record above |

With a `profile` [grant](auth.md#grants-in-a-signed-envelope) for `*`, `personId` is the root DID and the device signs. A receiver verifies the envelope, then checks the type, the body and that `recordId` matches the verified person and `body.app`. It must compare the verified person with the DID it expects.

The signed form contains the totals that the signing device knows. `rev` is always 1, so the envelope's ordering rule picks the latest `ts`. Never add up signed records: use the [sync state](#sync-state). The signed form reveals when and how long the person used the app, so ask before sending it to others.
