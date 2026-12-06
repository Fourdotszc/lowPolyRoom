import { DurableObject } from 'cloudflare:workers';
import { DAYS, charge, used, waitFor } from './window.js';

/**
 * The relay for her monitor's live picture (web/src/effects/screenFeed.js), on Cloudflare Realtime (SFU):
 *
 *   OBS ──WHIP──▶ POST /whip/<name>          (Authorization: Bearer WHIP_TOKEN)   the picture goes up to the SFU
 *         stop ─▶ DELETE /whip/<name>/<session>
 *   page ───────▶ POST /play/<name>          (empty body)   201: the SFU's offer, Location: /play/<name>/<session>
 *         ──────▶ PATCH /play/<name>/<session>  (the page's answer)
 *         ──────▶ POST /play/<name>/<session>/renew   every minute or so: keep watching (see "Limits")
 *         leave ▶ DELETE /play/<name>/<session>
 *                 GET /play/<name>           { live, viewers, maxViewers, hoursLeft }
 *
 * The SFU offers to viewers (the way Cloudflare's own examples pull tracks), so /play is not standard WHEP, where
 * the player offers: the page speaks both. Viewers get the video only, not the audio.
 * The SFU's app token stays here (a Worker secret), never in the page.
 *
 * Limits (vars in wrangler.toml), so the account never leaves the SFU's free 1,000 GB a month:
 *   MAX_VIEWERS    at most this many watching at once
 *   MONTHLY_GB     the budget of what goes out to viewers in any 31 days (a rolling window, src/window.js: so it
 *                  holds whichever day Cloudflare's billing month starts on), counted as watching time x STREAM_KBPS
 *   STREAM_KBPS    what one viewer costs, with the SFU's overhead: keep it above OBS's bitrate
 *   LEASE_MINUTES  watching is granted (and charged) this long at a time; a page renews before it runs out, and the
 *                  relay closes a viewer's tracks at the SFU once its lease has run out: a page that does not renew
 *                  (closed, crashed, or not this page at all) stops getting the picture
 * Full or out of budget: 503 with Retry-After (out of budget: until enough old days have left the window), and the
 * page keeps its wallpaper.
 *
 * Settings: vars SFU_API, SFU_APP_ID and the limits; secrets SFU_APP_TOKEN, WHIP_TOKEN (see README.md).
 */

/** Who is broadcasting on a name: the SFU session that publishes it and its tracks. One per name. */
export class Live extends DurableObject {
  async get() { return (await this.ctx.storage.get('live')) ?? null; }
  async set(live) { await this.ctx.storage.put('live', live); }
  /** forget the broadcast, if it is still this session's (a newer one may have replaced it) */
  async clear(sessionId) {
    const live = await this.get();
    if (live && (!sessionId || live.sessionId === sessionId)) await this.ctx.storage.delete('live');
    return live;
  }
}

/**
 * The account's viewers and the window's watching time, across all names (one instance: the free allowance is per
 * account). Every grant goes through here one at a time, so two viewers can never both take the last place.
 */
export class Budget extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
    ctx.blockConcurrencyWhile(async () => {
      this.viewers = (await ctx.storage.get('viewers')) ?? {};       // key -> { until, session, mids }
      this.days = (await ctx.storage.get('days')) ?? {};             // 'YYYY-MM-DD' -> minutes granted (src/window.js)
    });
  }

  limits() {
    const n = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
    const kbps = n(this.env.STREAM_KBPS, 600);
    return {
      max: Math.floor(n(this.env.MAX_VIEWERS, 30)),
      lease: n(this.env.LEASE_MINUTES, 2),
      budget: (n(this.env.MONTHLY_GB, 800) * 8e6) / (kbps * 60),          // minutes of watching the window allows
    };
  }

  async save() {
    await this.ctx.storage.put({ viewers: this.viewers, days: this.days });
    const next = Math.min(...Object.values(this.viewers).map((v) => v.until));
    if (Number.isFinite(next)) await this.ctx.storage.setAlarm(next);
    else await this.ctx.storage.deleteAlarm();
  }

  /** seconds to wait before asking again, or 0 when another lease can be granted */
  refusal(extraViewer) {
    const { max, lease, budget } = this.limits();
    const wait = waitFor(this.days, Date.now(), lease, budget);
    if (wait) return { why: `the budget for ${DAYS - 1} days is used up`, wait: Math.min(wait, DAYS * 86400) };
    if (extraViewer && Object.keys(this.viewers).length >= max) return { why: 'too many viewers', wait: 60 };
    return null;
  }

  /** a place for a new viewer: { key } or { why, wait } */
  async admit() {
    await this.expire();
    const no = this.refusal(true);
    if (no) return no;
    const key = `pending-${crypto.randomUUID()}`;
    this.viewers[key] = { until: Date.now() + this.limits().lease * 60e3, session: null, mids: [] };
    this.days = charge(this.days, Date.now(), this.limits().lease);
    await this.save();
    return { key };
  }

  /** the viewer's SFU session, once made: its key becomes the session id */
  async bind(key, session, mids) {
    const v = this.viewers[key];
    if (!v) return false;
    delete this.viewers[key];
    this.viewers[session] = { ...v, session, mids };
    await this.save();
    return true;
  }

  /** keep watching: { ok } or { why, wait } */
  async renew(session) {
    await this.expire();
    const v = this.viewers[session];
    if (!v) return { why: 'not watching', wait: 0 };
    const no = this.refusal(false);
    if (no) return no;
    const { lease } = this.limits();
    v.until = Date.now() + lease * 60e3;
    this.days = charge(this.days, Date.now(), lease);
    await this.save();
    return { ok: true };
  }

  /** the viewer left (or its session could not be made): its place is free */
  async drop(key) {
    if (!this.viewers[key]) return;
    delete this.viewers[key];
    await this.save();
  }

  async stats() {
    await this.expire();
    const { max, budget } = this.limits();
    return { viewers: Object.keys(this.viewers).length, maxViewers: max, hoursLeft: Math.max(0, Math.floor((budget - used(this.days, Date.now())) / 60)) };
  }

  /** leases that ran out: close their tracks at the SFU (the picture stops for them) and free their places */
  async expire() {
    const now = Date.now();
    const gone = Object.entries(this.viewers).filter(([, v]) => v.until <= now);
    if (!gone.length) return;
    for (const [key, v] of gone) {
      delete this.viewers[key];
      if (v.session) await closeSession(this.env, v.session, v.mids);
    }
    await this.save();
  }

  async alarm() { await this.expire(); }
}

const NAME = /^[\w-]{1,64}$/;
const SESSION = /^[\w-]{1,128}$/;
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization, if-match',
  'access-control-expose-headers': 'location, x-sdp-type, link, retry-after',
  'access-control-max-age': '86400',
};

const reply = (body, status = 200, headers = {}) => new Response(body, { status, headers: { ...CORS, ...headers } });
const json = (v, status = 200) => reply(JSON.stringify(v), status, { 'content-type': 'application/json' });
const sdp = (text, status, headers) => reply(text, status, { 'content-type': 'application/sdp', ...headers });
const refused = (no) => reply(no.why, 503, { 'retry-after': String(no.wait) });
const budget = (env) => env.BUDGET.get(env.BUDGET.idFromName('account'));

class SfuError extends Error {}

/** A call to the SFU's HTTPS API. */
async function sfu(env, method, path, body) {
  const res = await fetch(`${env.SFU_API}/apps/${env.SFU_APP_ID}${path}`, {
    method,
    headers: { authorization: `Bearer ${env.SFU_APP_TOKEN}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.errorCode) throw new SfuError(`${method} ${path}: ${res.status} ${data.errorCode ?? ''} ${data.errorDescription ?? ''}`);
  return data;
}

/** mid -> "audio" / "video", read from an SDP's m= sections */
function kinds(text) {
  const out = {};
  for (const section of text.split(/\r?\n(?=m=)/).slice(1)) {
    const mid = /\na=mid:(\S+)/.exec(section)?.[1];
    if (mid) out[mid] = section.slice(2, section.indexOf(' '));
  }
  return out;
}

async function closeSession(env, sessionId, mids) {
  if (!mids.length) return;
  await sfu(env, 'PUT', `/sessions/${sessionId}/tracks/close`, { tracks: mids.map((mid) => ({ mid })), force: true }).catch(() => {});
}

async function whip(request, env, name, session) {
  if (request.headers.get('authorization') !== `Bearer ${env.WHIP_TOKEN}` || !env.WHIP_TOKEN) return reply('unauthorized', 401);
  const live = env.LIVE.get(env.LIVE.idFromName(name));

  if (request.method === 'POST' && !session) {
    const offer = await request.text();
    if (!offer.startsWith('v=')) return reply('expected an SDP offer', 400);
    const { sessionId } = await sfu(env, 'POST', '/sessions/new');
    const added = await sfu(env, 'POST', `/sessions/${sessionId}/tracks/new`, {
      sessionDescription: { type: 'offer', sdp: offer },
      autoDiscover: true,
    });
    const kind = kinds(offer);
    const tracks = (added.tracks ?? []).filter((t) => !t.errorCode).map((t) => ({ trackName: t.trackName, mid: t.mid, kind: kind[t.mid] }));
    if (!tracks.some((t) => t.kind === 'video')) {
      await closeSession(env, sessionId, tracks.map((t) => t.mid));
      return reply('no video track in the offer', 400);
    }
    const old = await live.get();
    await live.set({ sessionId, tracks, since: Date.now() });
    if (old) await closeSession(env, old.sessionId, old.tracks.map((t) => t.mid));     // a new broadcast replaces it
    return sdp(added.sessionDescription.sdp, 201, { location: `/whip/${name}/${sessionId}`, etag: `"${sessionId}"` });
  }
  if (request.method === 'DELETE' && session) {
    const old = await live.clear(session);
    if (old?.sessionId === session) await closeSession(env, session, old.tracks.map((t) => t.mid));
    return reply(null, 200);
  }
  if (request.method === 'PATCH') return reply('trickle ICE is not supported', 405);
  return reply('not found', 404);
}

async function play(request, env, name, session, action) {
  const live = env.LIVE.get(env.LIVE.idFromName(name));

  if (request.method === 'GET' && !session) return json({ live: !!(await live.get()), ...(await budget(env).stats()) });

  if (request.method === 'POST' && !session) {
    const now = await live.get();
    if (!now) return reply('nobody is broadcasting', 404);
    const place = await budget(env).admit();
    if (!place.key) return refused(place);
    let sessionId = null, ok = [];
    try {
      ({ sessionId } = await sfu(env, 'POST', '/sessions/new'));
      const video = now.tracks.filter((t) => t.kind === 'video');
      const pulled = await sfu(env, 'POST', `/sessions/${sessionId}/tracks/new`, {
        tracks: video.map((t) => ({ location: 'remote', sessionId: now.sessionId, trackName: t.trackName })),
      });
      ok = (pulled.tracks ?? []).filter((t) => !t.errorCode);
      if (!ok.length || !pulled.sessionDescription) {
        // the broadcaster vanished without saying goodbye (OBS closed, network lost): forget it
        await live.clear(now.sessionId);
        await closeSession(env, sessionId, ok.map((t) => t.mid));
        await budget(env).drop(place.key);
        return reply('nobody is broadcasting', 404);
      }
      await budget(env).bind(place.key, sessionId, ok.map((t) => t.mid));
      return sdp(pulled.sessionDescription.sdp, 201, { location: `/play/${name}/${sessionId}`, 'x-sdp-type': pulled.sessionDescription.type });
    } catch (err) {
      await budget(env).drop(place.key);
      if (sessionId) await closeSession(env, sessionId, ok.map((t) => t.mid));
      throw err;
    }
  }
  if (request.method === 'PATCH' && session && !action) {
    const answer = await request.text();
    if (!answer.startsWith('v=')) return reply('expected an SDP answer', 400);
    await sfu(env, 'PUT', `/sessions/${session}/renegotiate`, { sessionDescription: { type: 'answer', sdp: answer } });
    return reply(null, 204);
  }
  if (request.method === 'POST' && session && action === 'renew') {
    const r = await budget(env).renew(session);
    if (r.ok) return reply(null, 204);
    return r.wait ? refused(r) : reply(r.why, 404);
  }
  if (request.method === 'DELETE' && session && !action) {
    await budget(env).drop(session);
    const info = await sfu(env, 'GET', `/sessions/${session}`).catch(() => null);
    await closeSession(env, session, (info?.tracks ?? []).filter((t) => t.status !== 'inactive').map((t) => t.mid).filter(Boolean));
    return reply(null, 200);
  }
  return reply('not found', 404);
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return reply(null, 204, { 'accept-post': 'application/sdp' });
    const [, route, name, session, action, extra] = new URL(request.url).pathname.split('/');
    if (!NAME.test(name ?? '') || (session !== undefined && !SESSION.test(session)) || extra !== undefined) return reply('not found', 404);
    if (action !== undefined && !(route === 'play' && action === 'renew')) return reply('not found', 404);
    try {
      if (route === 'whip') return await whip(request, env, name, session);
      if (route === 'play') return await play(request, env, name, session, action);
      return reply('not found', 404);
    } catch (err) {
      console.error(err.message);
      return reply(err instanceof SfuError ? 'the SFU refused the request' : 'error', 502);
    }
  },
};
