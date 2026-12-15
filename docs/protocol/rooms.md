# Room protocol

A room is the live editing session for one file (CONTEXT.md). The server
relays and stores Yjs updates but does not parse them (ADR 0003). Server:
`internal/room`. Client: `web/src/doc/room.ts`. This document is a contract:
change it in its own pull request.

## Connection

`GET /rooms/{fileId}` upgrades to a websocket. `fileId` is the file's UUID.
Before the upgrade the server asks the access hook (filled in by F-08) who
the person is and whether they may edit:

| Answer | HTTP status |
|---|---|
| Not signed in | 401 |
| No access | 403 |
| No such file, or a malformed id | 404 |
| Viewer | upgrade; read-only |
| Editor | upgrade |

The request is authenticated like the API (session cookie). The Origin
header must match the installation's host (any localhost port in
development mode). The role on the file (F-08, `workspace.FileRole`)
decides: viewers and commenters join read-only, editors and owners may
write, and anyone else gets 404, as in the API. Access is checked again
every 30 seconds; a person who lost access or edit rights is disconnected
and gets the current answer when the client reconnects.

## Messages

Every message is binary. The first byte is the type; integers are big
endian. `seq` numbers the file's log from 1, without gaps; `ref` is a number
the client picks to match an update with its ack.

| Type | Byte | Direction | Body |
|---|---|---|---|
| update | 0x01 | client → server | u32 ref, Yjs update |
| update | 0x01 | server → client | u64 seq, Yjs update |
| awareness | 0x02 | both | y-protocols awareness update |
| snapshot | 0x03 | client → server | u64 upTo, full Yjs state |
| hello | 0x05 | client → server | JSON `{clientId, since}` |
| init | 0x10 | server → client | JSON `{seed, readOnly, head, you, peers}` |
| synced | 0x11 | server → client | empty |
| compact | 0x12 | server → client | u64 upTo |
| left | 0x13 | server → client | JSON `{clientId}` |
| seed | 0x14 | server → client | empty |
| ack | 0x15 | server → client | u32 ref, u64 seq |
| joined | 0x16 | server → client | JSON `{clientId, userId, name}` |

## Flow

1. The client sends **hello** first, within 10 seconds: its Yjs client id
   (so others can drop its awareness when it leaves) and `since`, the
   newest seq it already has from this room (0 for none).
2. The server answers **init**, then replays the log: the snapshot (as an
   update whose seq is the snapshot's `upTo`) and every later update. When
   `since` is at or after the snapshot, only updates after `since` are
   sent. Then the awareness of everyone else, then **synced**.
3. After **synced** the client sends what the server lacks as one update:
   edits made offline, updates sent on an earlier connection without an
   ack, and on its first sync anything restored from IndexedDB.
4. Each client **update** is stored, with the next seq, before anything
   else happens. Then the sender gets an **ack** and everyone else gets the
   update with its seq, in seq order. Updates a client has no ack for when
   its connection drops are resent after the next sync; Yjs ignores
   duplicates.
5. **awareness** is relayed to everyone else and kept in memory only, so
   joiners get the current state. **left** tells the others which client id
   to drop.

## People (K-01)

The server, not the client, says who is behind a connection. A person is
`{clientId, userId, name}`: the Yjs client id from hello, and the user the
session belongs to. In **init**, `you` is the joining connection and
`peers` the connections already in the room. When someone joins, everyone
else gets **joined** with that person (before the joiner's init, so a
joined may name a client whose awareness has not arrived yet). **left**
ends a person. The same user may be in the room on several connections.

Clients show names and avatars from these messages, never from awareness,
which the client writes itself. A connection speaks only for its own
client: the server relays and keeps only the awareness entries whose client
id is the one from its hello, drops the others, and closes the connection
with 1008 when the awareness update cannot be decoded (lib0 encoding: a
varuint count, then per entry a varuint client id, a varuint clock and the
state as a varuint-length string). A client sends only its own entry.

The awareness state a client sets is a JSON object; every field is
optional:

| Field | Meaning |
|---|---|
| `page` | Id of the page the person is on |
| `cursor` | `{x, y}` in world units on that page, or null when the pointer is off the canvas |
| `selection` | Ids of the selected nodes |
| `viewport` | `{x, y, width, height}`, the world rectangle the person sees, for following |
| `color` | The person's colour as `#rrggbb`, picked by the client |
| `following` | Client id of the person whose view this person follows, or null |
| `commentsAt` | Time (ms since the epoch) of this person's latest change to the file's comments (K-02); others reload the comments when it changes |

## Seeding

A new file has no content; exactly one editor creates it (schema version
and first page, `FileDoc.initialize`). The first editor to join a file with
an empty log gets `seed: true` in init. If that editor leaves before writing
anything, another editor gets **seed**. Viewers never seed.

## Compaction

When more than 200 updates follow the snapshot, the server sends
**compact** with `upTo`, the current head, to the editor whose update
crossed the limit. That editor answers **snapshot** with its full state; it
has applied every update up to `upTo`, so the snapshot covers them. The
server stores it and drops the covered updates. A snapshot may also hold
later updates; replaying them again is harmless.

## Viewers and errors

A viewer gets `readOnly: true`. If it sends an update the connection closes
with 4403. Other close codes:

| Code | Meaning | Client does |
|---|---|---|
| 1008 | No hello, or a malformed message | reconnect |
| 1009 | Message over 8 MiB, or the file log over 64 MiB | reconnect |
| 1011 | The log could not be loaded | reconnect with backoff |
| 1013 | The client could not keep up | reconnect |
| 4403 | A viewer sent an update | stays read-only |
| 4500 | An update could not be stored; every connection to the room closes | reconnect and resend |

The client reconnects with backoff (0.5 s doubling to 15 s).

## Storage (D-04)

The log is in Postgres (`room.PGStore`). An update is a row in
`file_updates` with its seq, committed before the ack; the primary key
`(file_id, seq)` refuses a seq twice. A compaction inserts a `compaction`
row in `file_snapshots` and, in the same transaction, deletes the updates
and older compaction snapshots it covers. Loading a file reads the latest
compaction snapshot and the updates after it in one repeatable-read
transaction. `files.edited_at` is moved forward at most once a minute while
a file is edited.

## Versions (D-07)

The store also saves checkpoints in `file_snapshots`: after 30 minutes of
editing since the last one, and when the last connection to a room closes
if the file changed since. A checkpoint, like a named version saved through
the API, is a version bundle: the latest compaction snapshot and the
updates after it, each as a 4-byte big endian length and the bytes, so the
server never has to merge Yjs. Compaction does not touch checkpoints or
named versions. Checkpoints are pruned to all of the last day, the newest
of each day for 30 days, and none older.

## Limits and scaling

Rooms live in one server process; running more than one needs sticky
routing per file. A room is dropped from memory when its last connection
closes; the log stays in the store.
