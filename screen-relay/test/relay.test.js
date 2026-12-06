// The relay against a stand-in for the SFU's HTTPS API: `npm test` (runs `wrangler dev` locally, no Cloudflare account).
// It checks the relay's own logic (routes, auth, limits, what it asks the SFU, what it remembers); the WebRTC media
// itself needs the real SFU.
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import assert from 'node:assert/strict';

const SFU_PORT = 8798, TOKEN = 'test-whip-token';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the stand-in SFU ----
const calls = [];
let sessions = 0;
const publishers = new Set();                 // sessions whose tracks can be pulled
const sfu = http.createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  const data = body ? JSON.parse(body) : null;
  calls.push({ method: req.method, path: req.url, data, auth: req.headers.authorization });
  const send = (v, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
  const m = /^\/v1\/apps\/app1\/sessions\/(new|[\w-]+)(\/.*)?$/.exec(req.url);
  if (!m) return send({ errorCode: 'not_found' }, 404);
  if (m[1] === 'new') return send({ sessionId: `s${++sessions}` });
  const [, id, rest] = m;
  if (rest === '/tracks/new' && data.autoDiscover) {
    publishers.add(id);
    return send({ sessionDescription: { type: 'answer', sdp: 'v=0 answer' }, tracks: [{ mid: '0', trackName: 'a-track' }, { mid: '1', trackName: 'v-track' }] });
  }
  if (rest === '/tracks/new') {
    const tracks = data.tracks.map((t) => (publishers.has(t.sessionId) ? { mid: '0', trackName: t.trackName } : { trackName: t.trackName, errorCode: 'not_found' }));
    const ok = tracks.some((t) => !t.errorCode);
    return send({ requiresImmediateRenegotiation: ok, tracks, ...(ok ? { sessionDescription: { type: 'offer', sdp: 'v=0 offer' } } : {}) });
  }
  if (rest === '/renegotiate') return send({});
  if (rest === '/tracks/close') { publishers.delete(id); return send({ tracks: [] }); }
  if (rest === undefined && req.method === 'GET') return send({ tracks: [{ mid: '0', status: 'active' }] });
  send({ errorCode: 'bad' }, 400);
});
await new Promise((r) => sfu.listen(SFU_PORT, '127.0.0.1', r));

// ---- relays, locally (each with its own fresh state and limits) ----
const relays = [];
async function startRelay(port, limits) {
  const state = `.wrangler/test-state-${port}-${Date.now()}`;
  const vars = { SFU_API: `http://127.0.0.1:${SFU_PORT}/v1`, SFU_APP_ID: 'app1', SFU_APP_TOKEN: 'sfu-secret', WHIP_TOKEN: TOKEN, ...limits };
  const args = Object.entries(vars).map(([k, v]) => `--var ${k}:${v}`).join(' ');
  const proc = spawn(`npx wrangler dev --port ${port} --ip 127.0.0.1 --persist-to ${state} ${args}`, { shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  proc.stdout.on('data', (d) => { log += d; });
  proc.stderr.on('data', (d) => { log += d; });
  const relay = { base: `http://127.0.0.1:${port}`, proc, state };
  relays.push(relay);
  for (let i = 0; ; i++) {
    try { await fetch(`${relay.base}/play/x`); return relay; } catch { /* not up yet */ }
    if (i > 120) { console.error(log); done(1); }
    await sleep(500);
  }
}

// stop wrangler and everything it started (workerd too) before leaving: a left-over one keeps the test state locked
function done(code) {
  sfu.close();
  for (const r of relays) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(r.proc.pid), '/T', '/F'], { stdio: 'ignore' });
    else r.proc.kill();
    try { rmSync(r.state, { recursive: true, force: true }); } catch { /* still locked: harmless */ }
  }
  process.exit(code);
}

const OFFER = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:1\r\n';
const auth = { authorization: `Bearer ${TOKEN}` };
const client = (relay, name) => ({
  whip: (method, path = '', init = {}) => fetch(`${relay.base}/whip/${name}${path}`, { method, ...init }),
  play: (method, path = '', init = {}) => fetch(`${relay.base}/play/${name}${path}`, { method, ...init }),
  at: (where, method, init = {}) => fetch(relay.base + where, { method, ...init }),
  publish: () => fetch(`${relay.base}/whip/${name}`, { method: 'POST', body: OFFER, headers: auth }),
});

// MAX_VIEWERS 2 and 4-second leases; budget plenty
const A = await startRelay(8799, { MAX_VIEWERS: 2, LEASE_MINUTES: 4 / 60, MONTHLY_GB: 800, STREAM_KBPS: 600 });
// a budget of five 1-minute leases: 5 min x 600 kbps = 22.5 MB
const B = await startRelay(8797, { MAX_VIEWERS: 30, LEASE_MINUTES: 1, MONTHLY_GB: (5.5 * 60 * 600) / 8e6, STREAM_KBPS: 600 });

const a = client(A, 'main');
const tests = {
  async 'nobody broadcasting: GET says so, POST is 404'() {
    const st = await (await a.play('GET')).json();
    assert.equal(st.live, false);
    assert.equal(st.viewers, 0);
    assert.equal(st.maxViewers, 2);
    assert.equal((await a.play('POST')).status, 404);
  },
  async 'publishing needs the WHIP token'() {
    assert.equal((await a.whip('POST', '', { body: OFFER })).status, 401);
    assert.equal((await a.whip('POST', '', { body: OFFER, headers: { authorization: 'Bearer wrong' } })).status, 401);
  },
  async 'publish: the SFU answers, the relay remembers the tracks and their kinds'() {
    const res = await a.whip('POST', '', { body: OFFER, headers: { ...auth, 'content-type': 'application/sdp' } });
    assert.equal(res.status, 201);
    assert.equal(await res.text(), 'v=0 answer');
    assert.match(res.headers.get('location'), /^\/whip\/main\/s\d+$/);
    const call = calls.findLast((c) => c.path.endsWith('/tracks/new'));
    assert.equal(call.auth, 'Bearer sfu-secret');
    assert.equal(call.data.sessionDescription.sdp, OFFER);
    assert.equal((await (await a.play('GET')).json()).live, true);
  },
  async 'play: the page gets the SFU offer, video only, and its answer goes to renegotiate'() {
    const res = await a.play('POST');
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('x-sdp-type'), 'offer');
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.match(res.headers.get('access-control-expose-headers'), /location/);
    assert.equal(await res.text(), 'v=0 offer');
    const pulled = calls.findLast((c) => c.path.endsWith('/tracks/new'));
    assert.deepEqual(pulled.data.tracks.map((t) => t.trackName), ['v-track']);
    const where = res.headers.get('location');
    const ans = await a.at(where, 'PATCH', { body: 'v=0 the answer', headers: { 'content-type': 'application/sdp' } });
    assert.equal(ans.status, 204);
    assert.equal(calls.findLast((c) => c.path.endsWith('/renegotiate')).data.sessionDescription.sdp, 'v=0 the answer');
    assert.equal((await a.at(where, 'DELETE')).status, 200);
    assert.ok(calls.findLast((c) => c.path.endsWith('/tracks/close')).path.includes(where.split('/').pop()));
    assert.equal((await (await a.play('GET')).json()).viewers, 0);
  },
  async 'CORS preflight for the answer'() {
    const res = await a.play('OPTIONS', '/s1');
    assert.equal(res.status, 204);
    assert.match(res.headers.get('access-control-allow-methods'), /PATCH/);
    assert.match(res.headers.get('access-control-expose-headers'), /retry-after/);
  },
  async 'at most MAX_VIEWERS at once: the next one is told to come back later'() {
    const one = await a.play('POST'), two = await a.play('POST');
    assert.equal(one.status, 201);
    assert.equal(two.status, 201);
    const three = await a.play('POST');
    assert.equal(three.status, 503);
    assert.equal(three.headers.get('retry-after'), '60');
    assert.equal((await (await a.play('GET')).json()).viewers, 2);
    await a.at(one.headers.get('location'), 'DELETE');                // one leaves: a place is free
    const four = await a.play('POST');
    assert.equal(four.status, 201);
    await a.at(two.headers.get('location'), 'DELETE');
    await a.at(four.headers.get('location'), 'DELETE');
  },
  async 'renewing keeps watching; an unknown session cannot renew'() {
    const res = await a.play('POST');
    const where = res.headers.get('location');
    await sleep(2500);
    assert.equal((await a.at(`${where}/renew`, 'POST')).status, 204);
    await sleep(2500);                                                 // past the first lease, inside the renewed one
    assert.equal((await (await a.play('GET')).json()).viewers, 1);
    assert.equal((await a.at('/play/main/nobody/renew', 'POST')).status, 404);
    await a.at(where, 'DELETE');
  },
  async 'a viewer that stops renewing is cut off at the SFU when its lease runs out'() {
    const res = await a.play('POST');
    const session = res.headers.get('location').split('/').pop();
    const closedBefore = calls.filter((c) => c.path.endsWith(`/sessions/${session}/tracks/close`)).length;
    await sleep(6000);                                                 // 4 s lease, then the alarm
    assert.equal(calls.filter((c) => c.path.endsWith(`/sessions/${session}/tracks/close`)).length, closedBefore + 1);
    assert.equal((await (await a.play('GET')).json()).viewers, 0);
    assert.equal((await a.at(`/play/main/${session}/renew`, 'POST')).status, 404);
  },
  async 'stop: OBS deletes, the broadcast is gone'() {
    const pub = calls.findLast((c) => c.data?.autoDiscover).path.split('/')[5];
    assert.equal((await a.whip('DELETE', `/${pub}`)).status, 401);
    assert.equal((await a.whip('DELETE', `/${pub}`, { headers: auth })).status, 200);
    assert.equal((await (await a.play('GET')).json()).live, false);
  },
  async 'a broadcaster that vanished without saying goodbye is forgotten (and its viewer place freed)'() {
    await a.publish();
    publishers.clear();                                                // the SFU no longer has its tracks
    assert.equal((await a.play('POST')).status, 404);
    const st = await (await a.play('GET')).json();
    assert.equal(st.live, false);
    assert.equal(st.viewers, 0);
  },
  async 'the budget: once used up, no new viewers and no renewals until today leaves the 32-day window'() {
    const b = client(B, 'main');
    await b.publish();
    const first = await b.play('POST');                                // lease 1
    assert.equal(first.status, 201);
    const where = first.headers.get('location');
    for (let i = 0; i < 4; i++) assert.equal((await b.play('POST')).status, 201);   // leases 2-5
    const no = await b.play('POST');
    assert.equal(no.status, 503);
    const wait = Number(no.headers.get('retry-after'));
    assert.ok(wait > 31 * 86400 && wait <= 32 * 86400, `retry-after ${wait}: until today's minutes leave the window`);
    const renew = await b.at(`${where}/renew`, 'POST');
    assert.equal(renew.status, 503);
    assert.equal((await (await b.play('GET')).json()).hoursLeft, 0);
  },
  async 'bad names and paths are 404'() {
    assert.equal((await fetch(`${A.base}/play/bad name`)).status, 404);
    assert.equal((await fetch(`${A.base}/play/a/b/c`)).status, 404);
    assert.equal((await fetch(`${A.base}/whip/a/b/renew`, { method: 'POST', headers: auth })).status, 404);
    assert.equal((await fetch(`${A.base}/other/a`)).status, 404);
  },
};

let failed = 0;
for (const [title, fn] of Object.entries(tests)) {
  try { await fn(); console.log(`ok   ${title}`); } catch (err) { failed++; console.log(`FAIL ${title}\n     ${err.message}`); }
}
console.log(failed ? `${failed} failed` : 'all passed');
done(failed ? 1 : 0);
