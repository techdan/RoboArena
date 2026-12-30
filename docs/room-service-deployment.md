# Deployment on Cloudflare (Workers Free plan)

RoboArena deploys as two Cloudflare Workers and needs no separate database:

- **`roboarena-rooms`** (`worker/`, config `worker/wrangler.jsonc`) is the
  authoritative room service. Each room is one SQLite-backed Durable Object
  (`RoomObject`) that runs the same `RoomService`, protocol handler
  (`server/handler.ts`) and schema as the local server, with storage in the
  object's built-in SQLite (`server/sqlStorage.ts`). Players hold hibernatable
  WebSockets, so idle rooms can hibernate without closing connections and wake on the next
  message. Storage/request quotas still apply.
- **`roboarena`** (config `wrangler.jsonc`) is the Next.js site, built with
  `@opennextjs/cloudflare`. Models, textures and other static files are served
  as Worker static assets.

This replaces the earlier Vercel + Supabase plan. The local profile is
Node `ws` + SQLite. Run `npm run dev:all` for both services; Ctrl+C stops both.
Individual `npm run dev` and `npm run dev:server` commands remain available.
The combined command checks ports 3000/3001 before starting and points the UI
at its local room service. Stop existing services first, or set distinct
`UI_PORT` and `ROOM_PORT` values. Only one Next.js dev instance can use a
checkout at a time.

Keep the two production Workers independently deployed so UI changes do not
redeploy the Durable Object class. Room deployments can disconnect WebSockets,
so reconnect and durable recovery remain required.

## How a browser reaches a room

The client opens one WebSocket per room at `${NEXT_PUBLIC_ROOM_WS_URL}/rooms/<CODE>`.
A CreateRoom connects before its code exists, so it uses
`/rooms/new/<requestId>`; the Worker derives the code from that request id
(`worker/routing.ts`), which means a retried CreateRoom reaches the same object
and gets its cached answer instead of a second room. A Durable Object only
accepts messages for its own code. The local Node server ignores the path.

A room has one Durable Object identity, and `RoomService` serializes commands
across async boundaries. Preserve that ordering and transactional storage;
async event handlers can interleave at awaits. Turn resolution
runs inside the object (30 s CPU budget per message), never in the front-door
Worker (10 ms CPU per request on the Free plan).

Between messages the object may hibernate with its WebSockets open. Pages send
the text `ping` about every 45 seconds; answering it with
`setWebSocketAutoResponse` keeps the object asleep. Without that call the room
service answers it itself, which works but wakes the object.

## Storage format

Resolved turns are rows of `match_turns`; `rooms.data_json` holds the rest and
says `storageFormat: 2`. A room written by the older service loads unchanged and
converts the next time it is saved, turn rows first, so an interrupted save
leaves the old room intact. The older service cannot read a converted room:
**do not roll the room Worker back** once it has served players. One SQLite row
holds at most 8 MB. The largest turn measured is about 1 MB.

## Releasing

The order is **rooms, then site**, so that a new client never meets an older
room service. `npm run release` does both.

```sh
npx wrangler login                 # once, opens the Cloudflare dashboard
git switch main && git pull        # release what is on GitHub
npm ci
npm test && npm run test:worker
npm run release -- --dry-run       # checks and the plan; builds and uploads nothing
npm run release                    # asks you to type "deploy"
```

`npm run test:worker` uses packages under `@cloudflare/vitest-plugin` that ask
for Node 22.19 or later. It also passes on 22.15, so the project does not
require the newer version.

`scripts/release.mjs` first prints the commit, both Worker names, what is in
`public/` and the room address. It builds the site and bundles the room Worker
before it uploads either, so a broken build stops with production untouched.
`npm run deploy:rooms` and `npm run deploy` release one half through the same
checks.

It refuses to start, and names the files, when:

- the tree has uncommitted or untracked files;
- `public/` holds git-ignored files (art review images, spike terrain). The
  build copies all of `public/`, so move them elsewhere first;
- the checkout has `.env*` files other than `.env.example`. OpenNext compiles
  their values into the deployed Worker.

A working folder often fails these (uncommitted work, review images in
`public/`). Rather than move anything, release from a clean clone beside it:

```sh
git clone https://github.com/techdan/RoboArena.git RoboArena-release
cd RoboArena-release && npm ci && npm run release
```

The guard is in the npm scripts only: a hand-typed `wrangler deploy` skips it.

If the site upload fails after the rooms went out, fix the cause and run
`npm run deploy`. A room release disconnects open sockets; clients reconnect and
the room's state is kept. Roll back the site with
`npx wrangler rollback --name <worker>`. Do not roll back the room Worker past a
change of storage format (see above): fix it and release again.

`NEXT_PUBLIC_ROOM_WS_URL` is baked into the client at build time. The release
script defaults it to `wss://roboarena-rooms.manheim.workers.dev`; export it to
target a different room Worker. No secrets are needed: each room keeps its own
idempotency secret in its SQLite.

## Local Cloudflare run

```sh
npm run dev:rooms -- --port 8788                                   # rooms in workerd
NEXT_PUBLIC_ROOM_WS_URL=ws://127.0.0.1:8788 npm run preview:cloudflare  # site in workerd
```

## Free-plan limits that matter

Personal/friends scale fits comfortably. Daily limits reset at 00:00 UTC and
fail closed (nothing is billed on the Free plan).

| Limit                              | Allowance                                       |
| ---------------------------------- | ----------------------------------------------- |
| Durable Object SQLite rows written | 100,000 / day (about 100 four-player matches)   |
| Durable Object requests            | 100,000 / day; 20 WebSocket messages count as 1 |
| Durable Object storage             | 5 GB per account                                |
| Worker requests                    | 100,000 / day; static assets are free           |

See [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing)
and [Workers limits](https://developers.cloudflare.com/workers/platform/limits/).
