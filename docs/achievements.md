# Achievement record v1

`@tik-choco/mistseed/achievements` records play time and unlocked achievements per app on the device, and can sign a snapshot with the person's DID.

## What the numbers do not prove

**The play time and achievements are self-reported, and mistseed does not guarantee that they are correct.** Anyone can edit localStorage, change the device clock or call the API directly. A valid signature shows that the holder of the DID stated these values and that they have not been changed since. It does not show that the person played or earned anything. Do not use the values for rankings, rewards, access control or anything else that needs proof.

Honest use also has limits:

- Play time is the time a page of the app was visible while tracking, whether or not the person interacted. Two visible windows both count.
- One step adds at most 60 seconds, so a device that slept while the page was visible does not add the whole sleep.
- Time since the last save (every 15 seconds, and when the page is hidden, closed or stops tracking) is lost if the browser crashes. Simultaneous writes from two tabs can lose one of them.
- Times such as `unlockedAt` come from the device clock.

UI, synchronization between devices, rankings and matchmaking are out of scope.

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

localStorage key `tc-shared-achievements-v1:<app>`, holding the record as JSON. Every app on the same origin can read and write it. An app writes only its own key. mistseed treats damaged JSON or an invalid record as empty and replaces it on the next save, but never overwrites a record with a larger `v`. Nothing is sent over the network or announced on the shared bus.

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

Each signed form is a snapshot of one device. `rev` is always 1, so the envelope's ordering rule picks the latest `ts`. Records from two devices are not added together. The signed form reveals when and how long the person used the app, so ask before sending it to others.
