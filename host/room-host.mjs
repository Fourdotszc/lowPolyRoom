#!/usr/bin/env node
/**
 * The room's host: runs on the owner's computer and decides what she does, for everyone watching the room page.
 *
 * It dials OUT to the relay (relay/, a Cloudflare Worker) and keeps that one connection open; it never listens on a
 * port, so nothing on the internet can connect to this computer. Through the relay it
 * - sends what she does: a shared action (web/src/fish/shared.js: walk, sit down, sit on the bed, pet the cat...), a
 *   line to say, a rice ball thrown or eaten. Every page plays it with its own copy of her state machine;
 * - sends where she is (a snapshot) when somebody new opens the page;
 * - gets the viewers' clicks (poke her, walk there, sit on a seat, pet the cat, throw a rice ball), already checked and
 *   rate-limited by the relay, and decides how she reacts. Viewers' text never reaches it: there is none.
 *
 * Her own will is the same table the page uses on its own (shared.js BEHAVIOUR). Later this is where her real self
 * comes in (her mood, her own choice of what to do, through the DSH plugin): see host/README.md.
 *
 * Run:  node host/room-host.mjs   (needs ROOM_RELAY_URL and ROOM_HOST_KEY, in the environment or in host/.env)
 * Node 22 or newer (its built-in WebSocket); nothing to install.
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  plan, POSES, ONE_SHOTS, SIT_SHOTS, SPOTS, SEAT_SPOTS, CAT, pickWhim, restTime, pokeReaction, LINES, pick,
} from '../web/src/fish/shared.js';

const here = dirname(fileURLToPath(import.meta.url));
loadEnv(join(here, '.env'));
const RELAY = (process.env.ROOM_RELAY_URL || '').replace(/\/+$/, '');
const KEY = process.env.ROOM_HOST_KEY || '';
if (!/^wss?:\/\//.test(RELAY) || KEY.length < 16) {
  console.error('room-host: set ROOM_RELAY_URL (ws:// or wss://) and ROOM_HOST_KEY (16+ characters) in host/.env');
  process.exit(1);
}

// --- how long things take (to know when she is done): her clips' lengths, from the page's own sprites.json ------
const meta = JSON.parse(readFileSync(join(here, '../web/public/fish/sprites.json'), 'utf8'));
const clipSecs = (id) => { const a = meta.anims[id]; return a ? a.frames / (a.fps || meta.fps) : 0; };
const stepsSecs = (steps) => (steps || []).reduce((s, x) => s + clipSecs(x.clip), 0);
const WALK_SPEED = 0.55;      // m/s on the page (0.48 x walkRate 1.2, a bit more walking away from the camera)
const PATH_DETOUR = 1.25;     // paths go around furniture
const TURNS = 1.2;            // seconds of turning on the way and at the end
const ORDER_GAP = 2500;       // ms: viewers' "go there / sit there / pet the cat" are taken at most this often
const SAY_GAP = 1200;         // ms between her answers to pokes
const MAX_FOOD = 6;
const FOOD_LANDS = 1300;      // ms from a throw to the rice ball lying on the floor (food.js: 0.9 s flying, 0.35 bounce)
const SNAP_IDLE = 60_000;     // nobody watching: the relay's copy of where she is is refreshed at most this often

// --- her, as the host sees her: where she will be once what she is doing is done ---------------------------------
const her = { x: SPOTS.房间中间[0], z: SPOTS.房间中间[1], pose: 'stand', place: 'floor', busyUntil: 0, restUntil: Date.now() + 3000 };
const food = new Map();       // id -> { id, x, z, lands, announced }
let foodId = 0;
let seq = Date.now();         // every change of hers gets the next number (pages use it to see what they missed)
let viewers = 0;
let orderAt = 0, sayAt = 0;
let lineTimer = null;         // a line she says at the end of what she does (cancelled if she does something else)

const now = () => Date.now();
const rand = (a, b) => a + Math.random() * (b - a);
const busy = () => now() < her.busyUntil;
const dist = (x, z) => Math.hypot(x - her.x, z - her.z);

/** Seconds to get her standing on the floor from where she is, and where she stands then. */
function toFloor() {
  if (her.place === 'floor') return { secs: stepsSecs(plan(her.pose, 'floor', 'stand')), x: her.x, z: her.z };
  const [x, z] = SEAT_SPOTS[her.place].approach;
  return { secs: stepsSecs(plan(her.pose, her.place, 'sit')) + clipSecs('new_jump_down'), x, z };
}
const walkSecs = (from, x, z) => (Math.hypot(x - from.x, z - from.z) * PATH_DETOUR) / WALK_SPEED + TURNS;

/**
 * Do a shared action (shared.js), or eat a rice ball ({ do: 'eat', id }): work out how long it takes and where she
 * ends up, and tell the pages. False if she can't from where she is.
 */
function act(a, line) {
  let secs, to = {};
  switch (a.do) {
    case 'wander': {
      const names = Object.keys(SPOTS).filter((n) => dist(...SPOTS[n]) > 0.5);
      const [x, z] = SPOTS[pick(names)];
      return act({ do: 'go', x, z }, line);
    }
    case 'go': {
      const f = toFloor();
      secs = f.secs + walkSecs(f, a.x, a.z);
      to = { pose: 'stand', place: 'floor', x: a.x, z: a.z };
      break;
    }
    case 'up': return act({ do: 'pose', pose: her.place === 'floor' ? 'stand' : 'sit' }, line);
    case 'pose': {
      const steps = plan(her.pose, her.place, a.pose);
      if (!steps || !steps.length) return false;
      secs = stepsSecs(steps);
      let pose = a.pose;
      if (!POSES[pose].idle) {                     // she doesn't stay there (prone: rolls back onto her side)
        const settle = POSES[pose].view ? 'stand' : 'lie';
        secs += stepsSecs(plan(pose, her.place, settle));
        pose = settle;
      }
      to = { pose };
      break;
    }
    case 'shot': {
      if (SIT_SHOTS[a.name]) {
        const steps = plan(her.pose, her.place, 'sit');
        if (!steps) return false;
        secs = stepsSecs(steps) + clipSecs(SIT_SHOTS[a.name]);
        to = { pose: 'sit' };
      } else if (ONE_SHOTS[a.name]) {
        const f = toFloor();
        secs = f.secs + clipSecs(ONE_SHOTS[a.name]);
        to = { pose: 'stand', place: 'floor', x: f.x, z: f.z };
      } else return false;
      break;
    }
    case 'sit': {
      const seat = SEAT_SPOTS[a.seat];
      if (!seat) return false;
      if (her.place === a.seat) {
        const steps = plan(her.pose, her.place, 'sit');
        if (!steps || !steps.length) return false;
        secs = stepsSecs(steps);
        to = { pose: 'sit' };
      } else {
        const f = toFloor();
        secs = f.secs + walkSecs(f, ...seat.approach) + clipSecs('new_jump_up_sit');
        to = { pose: 'sit', place: a.seat, x: seat.seat[0], z: seat.seat[1] };
      }
      break;
    }
    case 'cat': {
      const f = toFloor();
      const x = CAT[0] - 0.3, z = CAT[1] + 0.15;   // about where she crouches behind it (the page works out exactly)
      secs = f.secs + walkSecs(f, x, z) + clipSecs(ONE_SHOTS.pet_cat);
      to = { pose: 'stand', place: 'floor', x, z };
      line ??= 'cat';
      break;
    }
    case 'floor': {
      if (her.place === 'floor') return false;
      const f = toFloor();
      secs = f.secs;
      to = { pose: 'stand', place: 'floor', x: f.x, z: f.z };
      break;
    }
    case 'eat': {
      const item = food.get(a.id);
      if (!item) return false;
      const f = toFloor();
      secs = f.secs + walkSecs(f, item.x, item.z) + clipSecs(ONE_SHOTS.eat);
      to = { pose: 'stand', place: 'floor', x: item.x, z: item.z };
      food.delete(a.id);
      line ??= 'ate';
      break;
    }
    default: return false;
  }
  Object.assign(her, to);
  her.busyUntil = now() + secs * 1000;
  her.restUntil = her.busyUntil + rand(...restTime(her.pose)) * 1000;
  clearTimeout(lineTimer);
  lineTimer = line ? setTimeout(() => say(pick(LINES[line])), secs * 1000) : null;
  changed({ ...a });
  log(`${a.do}${a.pose ? ` ${a.pose}` : ''}${a.name ? ` ${a.name}` : ''}${a.seat ? ` ${a.seat}` : ''} -> ${her.pose}/${her.place} (${secs.toFixed(1)} s)`);
  return true;
}

function say(text) {
  sayAt = now();
  cmd({ do: 'say', text });
}

// --- viewers' clicks (already checked by the relay: a known type, numbers in the room) ------------------------------
function onViewer(ev) {
  const t = now();
  switch (ev.t) {
    case 'poke': {
      const r = pokeReaction(ev.part, her.pose, busy());
      const done = r.act ? act(r.act) : true;
      if (t - sayAt > SAY_GAP) say(pick(LINES[done ? r.line : 'other']));
      return;
    }
    case 'walk': case 'seat': case 'cat': {
      if (t - orderAt < ORDER_GAP) return;
      orderAt = t;
      act(ev.t === 'walk' ? { do: 'go', x: ev.x, z: ev.z } : ev.t === 'seat' ? { do: 'sit', seat: ev.seat } : { do: 'cat' });
      return;
    }
    case 'food': {
      if (food.size >= MAX_FOOD) return;
      const id = ++foodId;
      food.set(id, { id, x: ev.x, z: ev.z, lands: t + FOOD_LANDS, announced: false });
      changed({ do: 'food', id, x: ev.x, z: ev.z });
      return;
    }
  }
}

// --- her own time ------------------------------------------------------------------------------------------------
function tick() {
  if (busy()) return;
  const t = now();
  // a rice ball on the floor: she goes for the nearest (and says something about it if it only just landed)
  let best = null;
  for (const f of food.values()) if (f.lands <= t && (!best || dist(f.x, f.z) < dist(best.x, best.z))) best = f;
  if (best) {
    if (!best.announced && t - best.lands < 3000) say(pick(LINES.food));
    best.announced = true;
    act({ do: 'eat', id: best.id });
    return;
  }
  if (t >= her.restUntil) {
    her.restUntil = t + rand(...restTime(her.pose)) * 1000;
    const w = pickWhim(her.pose, her.place);
    if (w) act(w);
  }
}
setInterval(tick, 250);

// --- talking to the relay ------------------------------------------------------------------------------------------
let ws = null, open = false, retry = 1000, lastPong = 0, snapSentAt = 0, snapDirty = true;

function snapshot() {
  return {
    seq, x: Math.round(her.x * 100) / 100, z: Math.round(her.z * 100) / 100, pose: her.pose, place: her.place,
    food: [...food.values()].map(({ id, x, z }) => ({ id, x, z })),
  };
}
function send(m) { if (open) ws.send(JSON.stringify(m)); }
function cmd(c) { if (viewers > 0) send({ t: 'cmd', cmd: c }); }
function sendSnap() { send({ t: 'snap', snap: snapshot() }); snapSentAt = now(); snapDirty = false; }

/** She changed: the pages watching play it; the relay's copy of where she is (for pages joining) follows. */
function changed(c) {
  seq++;
  cmd({ ...c, seq });
  snapDirty = true;
  if (viewers > 0) sendSnap();
}
setInterval(() => { if (open && snapDirty && now() - snapSentAt > SNAP_IDLE) sendSnap(); }, 5000);

function connect() {
  // the key goes in the request's Authorization header: the relay refuses the connection outright without it
  ws = new WebSocket(`${RELAY}/host`, { headers: { Authorization: `Bearer ${KEY}` } });
  ws.addEventListener('open', () => { lastPong = now(); });
  ws.addEventListener('message', (e) => {
    if (e.data === 'pong') { lastPong = now(); return; }
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    if (m.t === 'welcome') {
      open = true; retry = 1000; viewers = m.viewers || 0;
      log(`connected to the relay (${viewers} watching)`);
      sendSnap();
    } else if (m.t === 'viewers') {
      const more = m.n > viewers;
      viewers = m.n;
      log(`${viewers} watching`);
      if (more) sendSnap();                         // somebody new: where she is now
    } else if (m.t === 'ev' && m.ev) onViewer(m.ev);
  });
  ws.addEventListener('close', (e) => {
    open = false;
    // (a refused key shows as 1006 here: the relay answered 401 instead of opening the connection)
    // replaced by another host (4000): there is only one at a time, so wait long instead of taking it back at once
    const wait = e.code === 4000 ? 5 * 60_000 : retry;
    log(`relay connection closed (${e.code}${e.reason ? ` ${e.reason}` : ''}), again in ${wait / 1000} s`);
    setTimeout(connect, wait);
    retry = Math.min(retry * 2, 60000);
  });
  ws.addEventListener('error', () => {});           // 'close' follows
}
// keepalive: the relay answers 'ping' without waking up; no answer for a minute = a dead connection
setInterval(() => {
  if (!open) return;
  if (now() - lastPong > 60000) { log('no answer from the relay, reconnecting'); ws.close(); return; }
  ws.send('ping');
}, 25000);
connect();

function log(s) { console.log(`${new Date().toLocaleTimeString('zh-CN', { hour12: false })} ${s}`); }

/** KEY=value lines (no quotes needed, # comments); the environment wins. */
function loadEnv(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}
