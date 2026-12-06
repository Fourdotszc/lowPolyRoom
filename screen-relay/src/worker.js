import { DurableObject } from 'cloudflare:workers';

/**
 * The relay for her monitor's live picture (web/src/effects/screenFeed.js), on Cloudflare Realtime (SFU):
 *
 *   OBS ──WHIP──▶ POST /whip/<name>          (Authorization: Bearer WHIP_TOKEN)   the picture goes up to the SFU
 *         stop ─▶ DELETE /whip/<name>/<session>
 *   page ───────▶ POST /play/<name>          (empty body)   201: the SFU's offer, Location: /play/<name>/<session>
 *         ──────▶ PATCH /play/<name>/<session>  (the page's answer)
 *         leave ▶ DELETE /play/<name>/<session>
 *                 GET /play/<name>           { live: true | false }
 *
 * The SFU offers to viewers (the way Cloudflare's own examples pull tracks), so /play is not standard WHEP, where
 * the player offers: the page speaks both. Viewers get the video only, not the audio.
 * The SFU's app token stays here (a Worker secret), never in the page.
 *
 * Settings: vars SFU_API, SFU_APP_ID; secrets SFU_APP_TOKEN, WHIP_TOKEN (wrangler secret put ...; see README.md).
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

const NAME = /^[\w-]{1,64}$/;
const SESSION = /^[\w-]{1,128}$/;
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization, if-match',
  'access-control-expose-headers': 'location, x-sdp-type, link',
  'access-control-max-age': '86400',
};

const reply = (body, status = 200, headers = {}) => new Response(body, { status, headers: { ...CORS, ...headers } });
const json = (v, status = 200) => reply(JSON.stringify(v), status, { 'content-type': 'application/json' });
const sdp = (text, status, headers) => reply(text, status, { 'content-type': 'application/sdp', ...headers });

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

async function play(request, env, name, session) {
  const live = env.LIVE.get(env.LIVE.idFromName(name));

  if (request.method === 'GET' && !session) return json({ live: !!(await live.get()) });

  if (request.method === 'POST' && !session) {
    const now = await live.get();
    if (!now) return reply('nobody is broadcasting', 404);
    const { sessionId } = await sfu(env, 'POST', '/sessions/new');
    const video = now.tracks.filter((t) => t.kind === 'video');
    const pulled = await sfu(env, 'POST', `/sessions/${sessionId}/tracks/new`, {
      tracks: video.map((t) => ({ location: 'remote', sessionId: now.sessionId, trackName: t.trackName })),
    });
    const ok = (pulled.tracks ?? []).filter((t) => !t.errorCode);
    if (!ok.length || !pulled.sessionDescription) {
      // the broadcaster vanished without saying goodbye (OBS closed, network lost): forget it
      await live.clear(now.sessionId);
      await closeSession(env, sessionId, ok.map((t) => t.mid));
      return reply('nobody is broadcasting', 404);
    }
    return sdp(pulled.sessionDescription.sdp, 201, { location: `/play/${name}/${sessionId}`, 'x-sdp-type': pulled.sessionDescription.type });
  }
  if (request.method === 'PATCH' && session) {
    const answer = await request.text();
    if (!answer.startsWith('v=')) return reply('expected an SDP answer', 400);
    await sfu(env, 'PUT', `/sessions/${session}/renegotiate`, { sessionDescription: { type: 'answer', sdp: answer } });
    return reply(null, 204);
  }
  if (request.method === 'DELETE' && session) {
    const info = await sfu(env, 'GET', `/sessions/${session}`).catch(() => null);
    await closeSession(env, session, (info?.tracks ?? []).filter((t) => t.status !== 'inactive').map((t) => t.mid).filter(Boolean));
    return reply(null, 200);
  }
  return reply('not found', 404);
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return reply(null, 204, { 'accept-post': 'application/sdp' });
    const [, route, name, session, extra] = new URL(request.url).pathname.split('/');
    if (!NAME.test(name ?? '') || (session !== undefined && !SESSION.test(session)) || extra !== undefined) return reply('not found', 404);
    try {
      if (route === 'whip') return await whip(request, env, name, session);
      if (route === 'play') return await play(request, env, name, session);
      return reply('not found', 404);
    } catch (err) {
      console.error(err.message);
      return reply(err instanceof SfuError ? 'the SFU refused the request' : 'error', 502);
    }
  },
};
