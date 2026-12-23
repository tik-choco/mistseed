# Public lobby v1

`@tik-choco/mistseed/lobby` lists the public rooms of a game and lets a host hand out seats, without a game server. Inviting friends does not need it: share the room in a link.

## What it does not do

- **It only finds people who are online now.** Nothing stores an announcement.
- **The list can be incomplete.** A MistLib node keeps about 30 connections and relays over two hops, so in a large lobby two people can see different rooms.
- **It cannot tell people apart.** Signatures stop impersonation, but anyone can create any number of DIDs, announce rooms that do not work or hold seats without coming. The limits below bound the load on one client. Give people a way to block others.
- **A seat is the host's decision only.** The host can refuse anyone or favour someone.
- **It needs a clock that is right to within two minutes.** Messages outside that range are rejected.
- Automatic matching, skill ratings, rankings, match results, spectators and UI are not included.

Joining a lobby opens direct connections to strangers, who can learn the person's IP address. Join only after the person chose to look for public rooms. A room is announced only after `host()` is called.

## Rooms

| Room | Name |
| --- | --- |
| Lobby | `mistseed/lobby/v1/<app>/<version>/<engine>` |
| Match | `mistseed/match/v1/<app>/<token>` |

- `app` is at most 64 characters, `version` (the game's own protocol version) at most 16. `engine` is the loaded MistLib version, because different engines cannot play together.
- A `token` is 16 random bytes in unpadded base64url (22 characters).
- The lobby never shows the match room; the host sends it to a guest who gets a seat. **It is not a secret**: a peer that relays the message can read it. Admission is decided by the peer proof, not by knowing the room.

## Messages

Every message is a [TC Signed Envelope v2](https://github.com/tik-choco-lab/protocol/blob/main/docs/data-contracts/docs/signed-envelope-v2.md) of kind `peer` in the lobby room, sent as JSON.

| `type` | To | `body` |
| --- | --- | --- |
| `mistseed:lobby-announce` | everyone | `{ id, mode, title, capacity, open }` |
| `mistseed:lobby-close` | everyone | `{ id }` |
| `mistseed:lobby-request` | host | `{ id, req }` |
| `mistseed:lobby-reply` | guest | `{ id, req, ok: true, roomId, holdMs }` or `{ id, req, ok: false, reason }` |

- `id` (the listing) and `req` (the request) are tokens.
- `mode`: 1–64 ASCII letters, digits, `.`, `_`, `:` or `-`, starting with a letter or digit.
- `title`: at most 80 UTF-16 code units, without control, format or line separator characters. It is untrusted; render it as text.
- `capacity`: 2–64, including the host. `open`: seats neither held nor taken, from 0 to `capacity - 1`.
- `reason`: `full`, `closed` or `refused`. `holdMs`: 1–120000.

Readers ignore unknown fields and messages that break these rules. An incompatible change uses a new lobby room name.

## Rules

- A host announces every 10 seconds, and when a peer appears or a seat changes, but at most every 2 seconds. A room not announced for 35 seconds leaves the list.
- A host's `ts` strictly increases. A receiver ignores an announcement or close whose `ts` is not newer than the last one from that peer, so a late announcement cannot bring back a closed room.
- A receiver keeps one room per peer and at most 64 rooms. When the list is full, new rooms are ignored rather than replacing listed ones.
- A receiver processes at most 10 messages per peer in 10 seconds, counted before checking signatures.
- A seat belongs to a transport peer ID together with its DID. The host holds it for `holdMs` (30 seconds by default). Asking again returns the same seat.
- In the match room, the guest sends a [peer proof](peer-proof.md) for that room. The host verifies it with the sender ID from the transport and claims the seat. A hold that is not claimed lapses.
- A guest accepts a reply only from the peer and DID that announced the room, and only with a match room of the same `app`.
