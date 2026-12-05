# The live room: relay + host

Everyone watching the room page sees the same her, and their clicks reach her:

```
viewers' pages (GitHub Pages)  --wss-->  relay (Cloudflare Worker + Durable Object)  <--wss--  host (owner's computer)
       clicks ------------------------------->  checked, rate-limited  ------------------------> decides what she does
       plays it  <---------------------------- broadcast  <------------------------------------ what she does, where she is
```

- **relay/**: a Cloudflare Worker. Viewers connect to `/viewer` (only from the origins in `wrangler.toml`), the host to
  `/host` with the `HOST_KEY` secret in its `Authorization` header. It passes on five kinds of click (poke her, walk,
  sit on a seat, pet the cat, throw a rice ball), rebuilt field by field and limited per viewer, and broadcasts what
  the host sends. Viewers' addresses never reach the host.
- **host/room-host.mjs**: runs on the owner's computer and only ever dials out: no port is opened, nothing can
  connect to that computer. It runs her will (`web/src/fish/shared.js`, the same tables the page uses on its own)
  and decides how she reacts to clicks.
- **The page** (`web/src/fish/live.js`, the "live" part of `fish.js`): with `RELAY` set in `web/src/config.js` and the
  host online it plays what the host sends and sends clicks to it. Otherwise she lives on her own in each page as before.

The Workers Free plan is enough: Durable Objects are on it (SQLite storage), and a room with the host online uses a
small part of the daily requests and duration. Over the limit, connections fail for the rest of the day; nothing is charged.

## Deployed

`wss://whale-room-relay.whale-room-relay.workers.dev` (Worker `whale-room-relay`; `web/src/config.js` RELAY).

## Deploy (once)

```bash
cd relay
npm install
npx wrangler login                     # opens the browser: sign in to Cloudflare (a free account)
npx wrangler deploy                    # prints https://whale-room-relay.<your subdomain>.workers.dev
openssl rand -hex 24                   # a new random key; copy it
npx wrangler secret put HOST_KEY       # paste the key
```

Then:

1. `host/.env` (copy `host/.env.example`): `ROOM_RELAY_URL=wss://whale-room-relay.<your subdomain>.workers.dev` and
   `ROOM_HOST_KEY=` the same key. Never commit it (it is in `.gitignore`).
2. `node host/room-host.mjs` on the owner's computer (Node 22+, nothing to install). It reconnects by itself.
   The owner's own setup runs the same host inside her DSH plugin instead (`room.js` there, with copies of
   `web/src/fish/shared.js` and the clip lengths from `sprites.json`: keep those in step when they change here).
   Only one host is connected at a time: a new one replaces the old, which then waits 5 minutes before trying again.
3. `web/src/config.js`: `RELAY = 'wss://whale-room-relay.<your subdomain>.workers.dev'`, push to main: Pages
   publishes the page, which now goes live whenever the host is online.

A Discord Activity later: add its `https://<application id>.discordsays.com` to `ALLOWED_ORIGINS` and deploy again.

## Try it locally

```bash
cd relay && printf 'HOST_KEY=%s\n' "$(openssl rand -hex 24)" > .dev.vars && npx wrangler dev --port 8787
# host/.env: ROOM_RELAY_URL=ws://127.0.0.1:8787 and ROOM_HOST_KEY= the key in relay/.dev.vars
node host/room-host.mjs
cd web && npm run dev                  # open http://127.0.0.1:5173/?relay=ws://127.0.0.1:8787 (?relay= works in dev only)
```

## Protocol

Viewer -> relay: `{t:'poke', part:'head'|'face'|'body'}`, `{t:'walk', x, z}`, `{t:'seat', seat:'bed'|'sofa'|'chair'}`,
`{t:'cat'}`, `{t:'food', x, z}` (three.js metres, inside the room), and `ping`.

Relay -> viewer: `{t:'hello', host, snap, viewers}`, `{t:'host', online}`, `{t:'viewers', n}`, `{t:'snap', snap}`,
`{t:'cmd', cmd}`.

Host -> relay: `{t:'cmd', cmd}` (a shared.js action `{do:'go'|'pose'|'shot'|'sit'|'cat'|'floor', ...}`,
`{do:'say', text}`, `{do:'food', id, x, z}`, `{do:'eat', id}`; changes carry a growing `seq`) and
`{t:'snap', snap:{seq, x, z, pose, place, food}}`. Relay -> host: `{t:'welcome', viewers}`, `{t:'viewers', n}`,
`{t:'ev', from, ev}` (`from`: a random id per viewer connection).
