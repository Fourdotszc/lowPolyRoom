# Screen relay

Puts a live picture on her desk monitor, the same for every visitor. You broadcast a window from OBS (on your PC or
a cloud PC) to this Cloudflare Worker. The Worker hands it to Cloudflare Realtime (SFU), and each page pulls the
video onto the monitor (`web/src/effects/screenFeed.js`).

```
OBS ──WHIP──▶ /whip/<name> ──▶ Cloudflare Realtime SFU ──▶ /play/<name> ──▶ every visitor's page
```

- **Cost.** Realtime SFU gives each account 1,000 GB of outgoing traffic free per month; uploading is free. The
  Worker keeps inside it on its own (see "Usage cap" below). Workers and SQLite Durable Objects fit in the free plan.
  (The "100 minutes" on Cloudflare's price list are RealtimeKit's recording and streaming-out, which this does not use.)
- **Pages stream only while the monitor is in the picture.** A page connects once the monitor is in view and the
  tab is in front, and lets go 10 s after either stops being true. From the webcam the monitor comes into view when
  the visitor moves the mouse to the left at 1x zoom (zoomed in, the camera holds still).
- **Video only.** Pages pull the video track and never the audio.
- **Secrets stay in the Worker.** The SFU app token and the WHIP token are Worker secrets. Nothing secret goes
  into the page or this repo.

## Set up (once)

1. **Realtime app.** In the Cloudflare dashboard, go to **Realtime → SFU** and create an app. It gives you an
   **App ID** and an **App Token**.
2. **Deploy the Worker:**
   ```sh
   cd screen-relay
   npm install
   npx wrangler login                     # authorise wrangler in the browser
   ```
   Put the App ID in `wrangler.toml` (`SFU_APP_ID = "..."`), then:
   ```sh
   npx wrangler secret put SFU_APP_TOKEN  # paste the App Token
   npx wrangler secret put WHIP_TOKEN     # make up a long random string: only OBS needs it
   npm run deploy                         # prints https://whale-room-screen.<your-subdomain>.workers.dev
   ```
3. **OBS (30 or newer).**
   - Settings → Stream: Service **WHIP**, Server `https://whale-room-screen.<…>.workers.dev/whip/desk`,
     Bearer Token = your `WHIP_TOKEN`.
   - Settings → Output (Advanced): encoder x264, rate control CBR, bitrate **300–500 Kbps**, keyframe interval
     **1 s**, tune `zerolatency`.
   - Settings → Video: output (scaled) resolution 854×480 or 640×360, 15–30 fps.
   - Capture only what you want people to see: a single window (Window Capture), or crop it. Every visitor gets
     whatever OBS sends, including notifications that pop up in that window.
   - Click **Start Streaming**. `https://…workers.dev/play/desk` (GET) now says `{"live":true}`.
4. **The page.** Set `SCREEN_FEED.url` in `web/src/config.js` to `https://…workers.dev/play/desk` and publish.
   To try it before publishing, open `http://localhost:5173/?screen=https://…workers.dev/play/desk`, zoom out to
   1x and move the mouse to the left edge.

The `desk` part of the URL is any name you like (letters, digits, `-`, `_`). Each name is its own broadcast.

## Develop

- `npm test` runs the Worker locally (`wrangler dev`) against a stand-in for the SFU's API. It checks routes, auth,
  the viewer and budget limits, lease expiry, what the Worker asks the SFU and what it remembers. The media itself
  needs the real SFU.
- `npm run dev` runs the Worker locally against the real SFU. First copy `.dev.vars.example` to `.dev.vars` and fill
  it in; never commit `.dev.vars`.

## Usage cap

The Worker counts what it lets out, so the account stays inside the free 1,000 GB however many visitors come. The
settings are `[vars]` in `wrangler.toml`:

| Setting | Default | What it does |
|---|---|---|
| `MAX_VIEWERS` | 30 | at most this many watching at once; the next one gets 503 and tries again a minute later |
| `MONTHLY_GB` | 800 | the budget for any 31 days in a row (a rolling window, `src/window.js`); the rest of the 1,000 GB is margin |
| `STREAM_KBPS` | 600 | what one viewer is counted as; keep it above OBS's bitrate (400 Kbps above) |
| `LEASE_MINUTES` | 2 | watching is granted, and charged, this long at a time |

The defaults allow about 2,900 viewer-hours in any 31 days (800 GB ÷ 600 Kbps). The window rolls, it does not
reset on the 1st: Cloudflare does not say whether its "month" is the calendar month or your billing cycle, and a
budget that reset on the 1st could let two months' worth fall into one billing cycle. A page renews its lease every minute. When
a lease runs out without a renewal, the Worker closes that viewer's tracks at the SFU. A closed page, a crashed page,
or a client that ignores the rules therefore stops getting the picture within two minutes. Once the budget is used up,
nobody gets new or renewed leases until enough of the oldest days have left the window, and pages show the wallpaper.
`GET /play/desk` reports `viewers`, `maxViewers` and `hoursLeft`.

## Limits

- **No TURN server.** A visitor behind a network that blocks UDP may not get the picture and sees the wallpaper
  instead. Cloudflare's TURN service can be added if this turns out to matter.
- **Viewer sessions always end.** A closing page tells the Worker to close its session; any other session ends
  when its lease runs out.
- **A crashed OBS is noticed on the next play.** If OBS stops without saying goodbye, the next page that asks finds
  no tracks, and the Worker forgets the broadcast.
