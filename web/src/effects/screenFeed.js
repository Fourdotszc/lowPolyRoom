import * as THREE from 'three';

/**
 * A live picture on her monitor, the same for every visitor: someone broadcasts a window (OBS, a cloud PC, ...)
 * to a relay, and each page plays that stream onto the "Monitor_Screen" material in place of its wallpaper.
 *
 * `url` (SCREEN_FEED in config.js, or ?screen=<url> for a try):
 *   - the relay in screen-relay/ (Cloudflare Realtime): .../play/<name>; it sends the offer, the page answers (PATCH)
 *   - any standard WHEP endpoint (MediaMTX, Cloudflare Stream, ...): the page offers, it answers
 *     (tried when the endpoint does not offer first)
 *   - an HLS playlist (*.m3u8; several seconds behind; only where the browser plays HLS itself)
 *   - "test": a moving test card drawn in the page (no server), to check how a picture sits on the screen
 *
 * It only streams while the screen can be seen (`visible()`, checked twice a second) and the tab is in front, and
 * lets go LINGER seconds after: nobody downloads a picture they cannot see. Nobody broadcasting, the relay
 * unreachable or the stream ended: the wallpaper comes back, and while the screen is in view the page asks again
 * every `retry` seconds, or after the Retry-After of a relay that is full or out of its monthly budget.
 * With the relay, watching is a lease: the page renews it every RENEW seconds, and the relay cuts off a viewer that
 * does not. The stream's audio is not played.
 *
 * The picture fills the screen and is cropped to it (the screen is about 16:9, like most streams).
 */
const LINGER = 10;          // seconds the stream is kept after the screen left the view
const NO_PICTURE = 15;      // seconds connected without a frame: the broadcast is gone, start over
const RENEW = 60;           // seconds between lease renewals (the relay grants LEASE_MINUTES = 2)

/** the relay said no for now: try again in `wait` seconds (its Retry-After) */
class Refused extends Error {
  constructor(res) { super(`refused (${res.status})`); this.wait = Number(res.headers.get('retry-after')) || 0; }
}

export function createScreenFeed({ material, url, retry = 20, visible = () => true }) {
  if (!material || !url) return { live: false, connected: false, dispose() {} };

  const own = { map: material.map, emissiveMap: material.emissiveMap };
  const screenAspect = own.map?.image ? own.map.image.width / own.map.image.height : 16 / 9;

  const video = document.createElement('video');
  Object.assign(video, { muted: true, playsInline: true, autoplay: true, crossOrigin: 'anonymous' });
  const tex = new THREE.VideoTexture(video);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false;                        // the glb's UVs start at the top left, like its own textures
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;

  let live = false;           // the screen shows the stream
  let active = null;          // the current connection: { pc, leave, stop, watchdog, renew } (null: none)
  let retryAt = 0, seenAt = -Infinity;
  const now = () => performance.now() / 1000;

  function show(on) {
    if (on === live) return;
    live = on;
    material.map = on ? tex : own.map;
    material.emissiveMap = on ? tex : own.emissiveMap;
    material.needsUpdate = true;
  }

  // crop the stream to the screen's shape, around its middle
  function fit() {
    const a = video.videoWidth / video.videoHeight;
    if (!a) return;
    const k = a / screenAspect;
    tex.repeat.set(k > 1 ? 1 / k : 1, k > 1 ? 1 : k);
    tex.offset.set((1 - tex.repeat.x) / 2, (1 - tex.repeat.y) / 2);
  }
  video.addEventListener('resize', fit);
  video.addEventListener('playing', () => { if (!active) return; clearTimeout(active.watchdog); fit(); show(true); });
  video.addEventListener('ended', () => fail('the stream ended'));
  video.addEventListener('error', () => { if (video.getAttribute('src')) fail('the video could not be played'); });

  function stop() {
    if (!active) return;
    const a = active;
    active = null;
    clearTimeout(a.watchdog);
    clearInterval(a.renew);
    a.stop?.();
    a.pc?.close();
    if (a.leave) fetch(a.leave, { method: 'DELETE', keepalive: true }).catch(() => {});   // let the relay free it
    show(false);
    video.srcObject = null;
    if (video.getAttribute('src')) { video.removeAttribute('src'); video.load(); }
  }

  function fail(why, wait = 0) {
    if (!active) return;
    console.info('screen feed: not live,', why);
    stop();
    retryAt = now() + Math.max(retry, wait);
  }

  function play(stream) {
    video.srcObject = stream;
    video.play().catch(() => {});
  }

  function peer(conn) {
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }], bundlePolicy: 'max-bundle' });
    conn.pc = pc;
    pc.ontrack = (e) => { if (e.track.kind === 'video' && active === conn) play(new MediaStream([e.track])); };
    pc.onconnectionstatechange = () => {
      if (active === conn && ['failed', 'closed', 'disconnected'].includes(pc.connectionState)) fail(`connection ${pc.connectionState}`);
    };
    return pc;
  }

  // send a description with its candidates in it (no trickle: fewer requests, works with every server)
  async function gathered(pc) {
    if (pc.iceGatheringState !== 'complete') {
      await new Promise((done) => {
        const t = setTimeout(done, 1500);
        pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); done(); } });
      });
    }
    return pc.localDescription.sdp;
  }

  async function webrtc(conn) {
    // the relay offers first: ask with an empty body
    const res = await fetch(url, { method: 'POST' });
    if (res.status === 404) throw new Error('nobody is broadcasting');
    if (res.status === 503) throw new Refused(res);            // full, or the month's budget is used up
    if (res.ok && res.headers.get('x-sdp-type') === 'offer') {
      const offer = await res.text();
      conn.leave = new URL(res.headers.get('location'), url).href;
      if (active !== conn) return;
      const pc = peer(conn);
      await pc.setRemoteDescription({ type: 'offer', sdp: offer });
      await pc.setLocalDescription(await pc.createAnswer());
      const sent = await fetch(conn.leave, { method: 'PATCH', headers: { 'Content-Type': 'application/sdp' }, body: await gathered(pc) });
      if (!sent.ok) throw new Error(`answer refused: ${sent.status}`);
      // keep the lease: a refusal (the budget ran out) or a lost lease ends the picture
      conn.renew = setInterval(async () => {
        const r = await fetch(`${conn.leave}/renew`, { method: 'POST' }).catch(() => null);
        if (active !== conn || r?.ok) return;
        if (r?.status === 503) fail('the relay stopped the lease', new Refused(r).wait);
        else if (r) fail(`lease lost (${r.status})`);
      }, RENEW * 1000);
      return;
    }
    // a standard WHEP endpoint: the page offers
    const pc = peer(conn);
    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.addTransceiver('audio', { direction: 'recvonly' });      // some servers refuse an offer without it; never played
    await pc.setLocalDescription(await pc.createOffer());
    const ans = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/sdp' }, body: await gathered(pc) });
    if (!ans.ok) throw new Error(`WHEP ${ans.status}`);         // 404 / 409 / ...: nobody is broadcasting
    if (ans.headers.get('location')) conn.leave = new URL(ans.headers.get('location'), url).href;
    if (active !== conn) return;
    await pc.setRemoteDescription({ type: 'answer', sdp: await ans.text() });
  }

  function hls() {
    if (!video.canPlayType('application/vnd.apple.mpegurl')) throw new Error('this browser does not play HLS itself');
    video.src = url;
    video.play().catch(() => {});
  }

  // a test card: colour bars, a clock and a ball crossing the screen, top left marked (checks the picture's way up)
  function testCard(conn) {
    const c = document.createElement('canvas');
    c.width = 640; c.height = 360;
    const g = c.getContext('2d');
    const draw = () => {
      const t = performance.now() / 1000;
      ['#c0c0c0', '#c0c000', '#00c0c0', '#00c000', '#c000c0', '#c00000', '#0000c0'].forEach((col, i) => {
        g.fillStyle = col; g.fillRect(i * c.width / 7, 0, c.width / 7 + 1, c.height);
      });
      g.fillStyle = '#111'; g.fillRect(0, 250, c.width, 110);
      g.fillStyle = '#fff'; g.beginPath(); g.arc(40 + ((t * 120) % (c.width - 80)), 305, 28, 0, Math.PI * 2); g.fill();
      g.font = 'bold 44px monospace'; g.fillStyle = '#000'; g.fillText('TOP LEFT', 16, 52);
      g.fillStyle = '#fff'; g.fillText(new Date().toLocaleTimeString(), 380, 230);
    };
    draw();
    const id = setInterval(draw, 1000 / 30);
    conn.stop = () => clearInterval(id);
    play(c.captureStream(30));
  }

  async function connect() {
    const conn = {};
    active = conn;
    conn.watchdog = setTimeout(() => { if (active === conn) fail('no picture'); }, NO_PICTURE * 1000);
    try {
      if (url === 'test') testCard(conn);
      else if (/\.m3u8(\?|$)/i.test(url)) hls();
      else await webrtc(conn);
    } catch (err) {
      if (active === conn) fail(err.message, err.wait);
    }
  }

  // twice a second (a timer, not the render loop: that stops in a background tab): connect while the screen is in
  // view (and a while after), let go once it has not been
  function check() {
    const t = now();
    if (!document.hidden && visible()) seenAt = t;
    const want = t - seenAt < LINGER;
    if (want && !active && t >= retryAt) connect();
    else if (!want && active) stop();
  }
  const tick = setInterval(check, 500);
  window.addEventListener('pagehide', stop);

  return {
    get live() { return live; },
    get connected() { return !!active; },
    dispose() { clearInterval(tick); stop(); window.removeEventListener('pagehide', stop); tex.dispose(); },
  };
}
