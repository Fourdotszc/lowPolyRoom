import { DurableObject } from 'cloudflare:workers';

/**
 * The relay between the room's viewers and its host.
 *
 * - Viewers (the page, anyone): connect to /viewer. They get what she does (`cmd`), where she is (`snap`), whether the
 *   host is there and how many are watching. What they can send is a click: poke her, walk somewhere, sit on a seat,
 *   pet the cat, throw a rice ball. Anything else, or too much of it, is dropped here.
 * - The host (the owner's computer, host/room-host.mjs): connects OUT to /host with HOST_KEY (a Worker secret) in
 *   its Authorization header; without it the connection is refused before it is opened. It decides everything she does and gets the viewers' clicks, nothing else
 *   about them (no address, no headers: a random id per connection).
 *
 * Nothing ever connects to the host's computer: it is only ever the one dialling out. One room, one Durable Object.
 * WebSockets use the hibernation API, so a room nobody talks in costs no duration.
 */

const MAX_VIEWERS = 200;
const MAX_VIEWER_MSG = 256;           // bytes: a click is ~40
const MAX_HOST_MSG = 16384;
const BUCKET = { size: 6, perSec: 1.5 }; // clicks per viewer: a burst of 6, then 1.5 a second
const FOOD_GAP = 2000;                // ms between rice balls from one viewer
const SNAP_SAVE_MS = 60_000;          // where she is goes to storage at most this often (and when the host leaves)
const ROOM = { x: [0, 5.2], z: [-6, 0] };
const PARTS = ['head', 'face', 'body'];
const SEATS = ['bed', 'sofa', 'chair'];

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/') return new Response('whale room relay\n');
    if (url.pathname !== '/viewer' && url.pathname !== '/host') return new Response('not found', { status: 404 });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('websocket only', { status: 426 });
    if (url.pathname === '/host') {
      const auth = req.headers.get('Authorization') || '';
      if (!(await sameKey(auth.replace(/^Bearer\s+/i, ''), env.HOST_KEY))) return new Response('bad key', { status: 401 });
    } else {
      // only the room's own pages (another site could otherwise embed a client of its own)
      const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
      if (!allowed.includes(req.headers.get('Origin'))) return new Response('origin not allowed', { status: 403 });
    }
    return env.ROOM.get(env.ROOM.idFromName('room')).fetch(req);
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.snap = null;
    this.savedAt = 0;
    ctx.blockConcurrencyWhile(async () => { this.snap = (await ctx.storage.get('snap')) ?? null; });
    // keepalive pings are answered without waking the object
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(req) {
    const host = new URL(req.url).pathname === '/host';
    if (!host && this.viewers().length >= MAX_VIEWERS) return new Response('room full', { status: 503 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [host ? 'host' : 'viewer']);
    if (host) {                       // (the Worker has checked its key)
      const old = this.host(server);
      if (old) old.close(4000, 'replaced by a new host');
      server.serializeAttachment({ role: 'host', authed: true });
      send(server, { t: 'welcome', viewers: this.viewers().length });
      this.broadcast({ t: 'host', online: true });
    } else {
      server.serializeAttachment({ role: 'viewer', id: crypto.randomUUID().slice(0, 8), tokens: BUCKET.size, at: Date.now(), foodAt: 0 });
      send(server, { t: 'hello', host: !!this.host(), snap: this.snap, viewers: this.viewers().length });
      this.countChanged();
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  viewers(except) { return this.ctx.getWebSockets('viewer').filter((w) => w !== except); }
  host(except) { return this.ctx.getWebSockets('host').find((w) => w !== except && w.deserializeAttachment()?.authed); }

  broadcast(msg, except) {
    const s = JSON.stringify(msg);
    for (const w of this.viewers(except)) { try { w.send(s); } catch {} }
  }

  countChanged(except) {
    const n = this.viewers(except).length;
    this.broadcast({ t: 'viewers', n }, except);
    const h = this.host();
    if (h) send(h, { t: 'viewers', n });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string') return;
    const a = ws.deserializeAttachment();
    if (raw.length > (a.role === 'host' ? MAX_HOST_MSG : MAX_VIEWER_MSG)) return;
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (a.role === 'host') return this.fromHost(ws, a, m);
    return this.fromViewer(ws, a, m);
  }

  async fromHost(ws, a, m) {
    if (m?.t === 'cmd' && m.cmd && typeof m.cmd === 'object') {
      this.broadcast({ t: 'cmd', cmd: m.cmd });
    } else if (m?.t === 'snap' && m.snap && typeof m.snap === 'object') {
      this.snap = m.snap;
      this.broadcast({ t: 'snap', snap: m.snap });
      if (Date.now() - this.savedAt > SNAP_SAVE_MS) await this.save();
    }
  }

  fromViewer(ws, a, m) {
    // token bucket per connection
    const now = Date.now();
    a.tokens = Math.min(BUCKET.size, a.tokens + ((now - a.at) / 1000) * BUCKET.perSec);
    a.at = now;
    const ev = cleanEvent(m);
    if (!ev || a.tokens < 1 || (ev.t === 'food' && now - a.foodAt < FOOD_GAP)) { ws.serializeAttachment(a); return; }
    a.tokens -= 1;
    if (ev.t === 'food') a.foodAt = now;
    ws.serializeAttachment(a);
    const h = this.host();
    if (h) send(h, { t: 'ev', from: a.id, ev });
  }

  async webSocketClose(ws, code) {
    try { ws.close(code === 1005 ? 1000 : code, 'closing'); } catch {}
    await this.gone(ws);
  }
  async webSocketError(ws) { await this.gone(ws); }

  async gone(ws) {
    const a = ws.deserializeAttachment();
    if (a?.role === 'viewer') this.countChanged(ws);
    else if (a?.authed && !this.host(ws)) {
      this.broadcast({ t: 'host', online: false });
      await this.save();
    }
  }

  async save() {
    this.savedAt = Date.now();
    if (this.snap) await this.ctx.storage.put('snap', this.snap);
  }
}

/** A viewer's click, checked and rebuilt field by field, or null. */
function cleanEvent(m) {
  const num = (v, [lo, hi]) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
  const r2 = (v) => Math.round(v * 100) / 100;
  switch (m?.t) {
    case 'poke': return PARTS.includes(m.part) ? { t: 'poke', part: m.part } : null;
    case 'walk':
    case 'food': return num(m.x, ROOM.x) && num(m.z, ROOM.z) ? { t: m.t, x: r2(m.x), z: r2(m.z) } : null;
    case 'seat': return SEATS.includes(m.seat) ? { t: 'seat', seat: m.seat } : null;
    case 'cat': return { t: 'cat' };
    default: return null;
  }
}

function send(ws, msg) { try { ws.send(JSON.stringify(msg)); } catch {} }

async function sameKey(given, key) {
  if (typeof given !== 'string' || typeof key !== 'string' || key.length < 16) return false;
  const enc = new TextEncoder();
  // hash both first: equal lengths for timingSafeEqual, and no early exit on a length difference
  const [x, y] = await Promise.all([given, key].map((s) => crypto.subtle.digest('SHA-256', enc.encode(s))));
  return crypto.subtle.timingSafeEqual(x, y);
}
