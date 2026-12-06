// The relay against a stand-in for the SFU's HTTPS API: `npm test` (runs `wrangler dev` locally, no Cloudflare account).
// It checks the relay's own logic (routes, auth, what it asks the SFU, what it remembers); the WebRTC media itself
// needs the real SFU.
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const SFU_PORT = 8798, PORT = 8799, TOKEN = 'test-whip-token';
const BASE = `http://127.0.0.1:${PORT}`;

// ---- the stand-in SFU ----
const calls = [];
let sessions = 0;
let publisher = null;                         // the session whose tracks can be pulled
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
    publisher = id;
    return send({ sessionDescription: { type: 'answer', sdp: 'v=0 answer' }, tracks: [{ mid: '0', trackName: 'a-track' }, { mid: '1', trackName: 'v-track' }] });
  }
  if (rest === '/tracks/new') {
    const tracks = data.tracks.map((t) => (t.sessionId === publisher ? { mid: '0', trackName: t.trackName } : { trackName: t.trackName, errorCode: 'not_found' }));
    const ok = tracks.some((t) => !t.errorCode);
    return send({ requiresImmediateRenegotiation: ok, tracks, ...(ok ? { sessionDescription: { type: 'offer', sdp: 'v=0 offer' } } : {}) });
  }
  if (rest === '/renegotiate') return send({});
  if (rest === '/tracks/close') { if (id === publisher) publisher = null; return send({ tracks: [] }); }
  if (rest === undefined && req.method === 'GET') return send({ tracks: [{ mid: '0', status: 'active' }] });
  send({ errorCode: 'bad' }, 400);
});
await new Promise((r) => sfu.listen(SFU_PORT, '127.0.0.1', r));

// ---- the relay, locally ----
const wrangler = spawn(`npx wrangler dev --port ${PORT} --ip 127.0.0.1 --persist-to .wrangler/test-state --var SFU_API:http://127.0.0.1:${SFU_PORT}/v1 --var SFU_APP_ID:app1 --var SFU_APP_TOKEN:sfu-secret --var WHIP_TOKEN:${TOKEN}`,
  { shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
wrangler.stdout.on('data', (d) => { log += d; });
wrangler.stderr.on('data', (d) => { log += d; });
// stop wrangler and everything it started (workerd too) before leaving: a left-over one keeps the test state locked
const done = (code) => {
  sfu.close();
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(wrangler.pid), '/T', '/F'], { stdio: 'ignore' });
  else wrangler.kill();
  process.exit(code);
};

for (let i = 0; ; i++) {
  try { await fetch(`${BASE}/play/x`); break; } catch { /* not up yet */ }
  if (i > 120) { console.error(log); done(1); }
  await new Promise((r) => setTimeout(r, 500));
}

const OFFER = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:1\r\n';
const name = `t${Date.now()}`;
const whip = (method, path = '', init = {}) => fetch(`${BASE}/whip/${name}${path}`, { method, ...init });
const play = (method, path = '', init = {}) => fetch(`${BASE}/play/${name}${path}`, { method, ...init });
const auth = { authorization: `Bearer ${TOKEN}` };

const tests = {
  async 'nobody broadcasting: GET says so, POST is 404'() {
    assert.deepEqual(await (await play('GET')).json(), { live: false });
    assert.equal((await play('POST')).status, 404);
  },
  async 'publishing needs the WHIP token'() {
    assert.equal((await whip('POST', '', { body: OFFER })).status, 401);
    assert.equal((await whip('POST', '', { body: OFFER, headers: { authorization: 'Bearer wrong' } })).status, 401);
  },
  async 'publish: the SFU answers, the relay remembers the tracks and their kinds'() {
    const res = await whip('POST', '', { body: OFFER, headers: { ...auth, 'content-type': 'application/sdp' } });
    assert.equal(res.status, 201);
    assert.equal(await res.text(), 'v=0 answer');
    assert.match(res.headers.get('location'), new RegExp(`^/whip/${name}/s\\d+$`));
    const call = calls.findLast((c) => c.path.endsWith('/tracks/new'));
    assert.equal(call.auth, 'Bearer sfu-secret');
    assert.equal(call.data.sessionDescription.sdp, OFFER);
    assert.deepEqual(await (await play('GET')).json(), { live: true });
  },
  async 'play: the page gets the SFU offer, video only, and its answer goes to renegotiate'() {
    const res = await play('POST');
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('x-sdp-type'), 'offer');
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.match(res.headers.get('access-control-expose-headers'), /location/);
    assert.equal(await res.text(), 'v=0 offer');
    const pulled = calls.findLast((c) => c.path.endsWith('/tracks/new'));
    assert.deepEqual(pulled.data.tracks.map((t) => t.trackName), ['v-track']);
    const where = res.headers.get('location');
    const ans = await fetch(BASE + where, { method: 'PATCH', body: 'v=0 the answer', headers: { 'content-type': 'application/sdp' } });
    assert.equal(ans.status, 204);
    const reneg = calls.findLast((c) => c.path.endsWith('/renegotiate'));
    assert.equal(reneg.data.sessionDescription.sdp, 'v=0 the answer');
    assert.equal((await fetch(BASE + where, { method: 'DELETE' })).status, 200);
    assert.ok(calls.findLast((c) => c.path.endsWith('/tracks/close')).path.includes(where.split('/').pop()));
  },
  async 'CORS preflight for the answer'() {
    const res = await play('OPTIONS', '/s1');
    assert.equal(res.status, 204);
    assert.match(res.headers.get('access-control-allow-methods'), /PATCH/);
  },
  async 'stop: OBS deletes, the broadcast is gone'() {
    const pub = calls.findLast((c) => c.data?.autoDiscover).path.split('/')[5];
    assert.equal((await whip('DELETE', `/${pub}`)).status, 401);
    assert.equal((await whip('DELETE', `/${pub}`, { headers: auth })).status, 200);
    assert.deepEqual(await (await play('GET')).json(), { live: false });
  },
  async 'a broadcaster that vanished without saying goodbye is forgotten'() {
    await whip('POST', '', { body: OFFER, headers: auth });
    publisher = 'someone-else';                   // the SFU no longer has its tracks
    assert.equal((await play('POST')).status, 404);
    assert.deepEqual(await (await play('GET')).json(), { live: false });
  },
  async 'bad names and paths are 404'() {
    assert.equal((await fetch(`${BASE}/play/bad name`)).status, 404);
    assert.equal((await fetch(`${BASE}/play/a/b/c`)).status, 404);
    assert.equal((await fetch(`${BASE}/other/a`)).status, 404);
  },
};

let failed = 0;
for (const [title, fn] of Object.entries(tests)) {
  try { await fn(); console.log(`ok   ${title}`); } catch (err) { failed++; console.log(`FAIL ${title}\n     ${err.message}`); }
}
console.log(failed ? `${failed} failed` : 'all passed');
done(failed ? 1 : 0);
