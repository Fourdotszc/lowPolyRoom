import * as THREE from 'three';

/**
 * Animation state machine for the new (NewSetting.png) character, in the spirit of a Unity Animator Controller.
 *
 * States are POSES (each with an idle loop, or none if she never rests there); EDGES are the transition clips
 * between them (scripts/fish_batch.py makes every clip start on the exact frame the previous one ends on). A state
 * also has a PLACE: the floor, or a seat (bed / sofa / chair) she has jumped onto; some edges only exist in some
 * places (no standing up on the bed, no lying down on the chair...).
 *
 * Asking for a state (`request`) runs a breadth-first search over (pose, place) and queues the shortest chain of
 * clips: from asleep on the bed to walking across the room is wake_up -> sit_up -> jump_down -> walk. Clicks, the
 * rice balls and her own whims (BEHAVIOUR) all go through it, so she never pops from one pose to another.
 *
 * Facing: one clip per turn; the other direction is the same clip mirrored (st.mirror). Walking picks front / back
 * walk from the direction on screen and turns (turn_lr, turn_to_back...) instead of flipping the sprite.
 * Jumping onto / off a seat: the clips jump on the spot; the room moves her up to the seat while she is in the air
 * (`air` frames in sprites.json).
 */

export const POSES = {
  stand: { idle: 'new_idle', view: 'front' },
  back: { idle: null, view: 'back' },          // only on the way somewhere: she turns to the front when she stops
  back_diag: { idle: null, view: 'diag' },     // three-quarter back (away and to the left): walking diagonally away
  sit: { idle: 'new_sit_idle' },
  lie: { idle: 'new_lie_idle' },
  prone: { idle: null },                       // only for the phone: she rolls back onto her side afterwards
  sleep: { idle: 'new_sleep' },
  hold_stand: { idle: 'new_phone_stand' },
  hold_sit: { idle: 'new_phone_sit' },
  hold_prone: { idle: 'new_phone_prone' },
};

// places where each pose may happen
const ANYWHERE = ['floor', 'bed', 'sofa', 'chair'];
const LYING = ['floor', 'bed'];
export const ALLOWED = {
  stand: ['floor'], back: ['floor'], back_diag: ['floor'], hold_stand: ['floor'],
  sit: ANYWHERE, hold_sit: ANYWHERE,
  lie: LYING, prone: LYING, sleep: LYING, hold_prone: LYING,
};

// [from, to, clip]: in every place both poses are allowed in
export const EDGES = [
  ['stand', 'sit', 'new_sit_down'], ['sit', 'stand', 'new_stand_up'],
  ['stand', 'lie', 'new_lie_down_stand'], ['lie', 'stand', 'new_get_up'],
  ['sit', 'lie', 'new_lie_down'], ['lie', 'sit', 'new_sit_up'],
  ['lie', 'sleep', 'new_fall_asleep'], ['sleep', 'lie', 'new_wake_up'],
  ['lie', 'prone', 'new_roll_prone'], ['prone', 'lie', 'new_roll_side'],
  ['stand', 'hold_stand', 'new_phone_out_stand'], ['hold_stand', 'stand', 'new_phone_in_stand'],
  ['sit', 'hold_sit', 'new_phone_out_sit'], ['hold_sit', 'sit', 'new_phone_in_sit'],
  ['prone', 'hold_prone', 'new_phone_out_prone'], ['hold_prone', 'prone', 'new_phone_in_prone'],
  ['stand', 'back', 'new_turn_to_back'], ['back', 'stand', 'new_turn_to_front'],
  ['back', 'back_diag', 'new_turn_back_to_diag'], ['back_diag', 'back', 'new_turn_diag_to_back'],
];
// standing one-shots: stand -> stand
export const ONE_SHOTS = { hop: 'new_hop', petted: 'new_petted', pinched: 'new_pinched', eat: 'new_eat', pet_cat: 'new_pet_cat' };
// seated one-shots: sit -> sit, wherever she sits (floor, bed, sofa, chair)
export const SIT_SHOTS = { sit_petted: 'new_sit_petted', sit_pinched: 'new_sit_pinched' };
const WALK = { front: 'new_walk', back: 'new_walk_back', diag: 'new_walk_back_diag' };
const POSE_OF_VIEW = { front: 'stand', back: 'back', diag: 'back_diag' };

/**
 * Facing while walking: a view (front / back / diag) and st.mirror. Each turn clip is an edge [from, to, clip, flip]
 * that works unmirrored and mirrored alike (flip: it ends facing the other way, e.g. turn_lr). turnsTo() searches
 * them for the shortest chain, so a missing optional clip (a direct front <-> diag turn...) only means a detour
 * through the back view.
 */
const FACING_TURNS = [
  ['front', 'back', 'new_turn_to_back', false], ['back', 'front', 'new_turn_to_front', false],
  ['front', 'front', 'new_turn_lr', true], ['back', 'back', 'new_turn_back_lr', true],
  ['back', 'diag', 'new_turn_back_to_diag', false], ['diag', 'back', 'new_turn_diag_to_back', false],
  ['front', 'diag', 'new_turn_to_diag', false], ['diag', 'front', 'new_turn_diag_to_front', false],
  ['diag', 'diag', 'new_turn_diag_lr', true],
];
const JUMP_APEX = 0.1;   // metres: how far above the higher end (floor or seat) the top of a jump arc is

/** A jump clip's frames in the air: [takeoff, landing] (sprites.json `air`, measured by scripts/build_sprites.py). */
export const airFrames = (a) => a.air || [Math.round(a.frames * 0.25), Math.round(a.frames * 0.6)];

/** Shortest chain of clips from (pose, place) to a pose (optionally in a given place), staying in one place. */
export function plan(from, place, to) {
  const key = (p) => p;
  const prev = new Map([[key(from), null]]);
  const queue = [from];
  while (queue.length) {
    const p = queue.shift();
    if (p === to) break;
    for (const [a, b, clip] of EDGES) {
      if (a !== p || prev.has(b) || !ALLOWED[b].includes(place) || !ALLOWED[a].includes(place)) continue;
      prev.set(b, { from: a, clip });
      queue.push(b);
    }
  }
  if (!prev.has(to)) return null;
  const steps = [];
  for (let p = to; prev.get(p); p = prev.get(p).from) steps.unshift({ clip: prev.get(p).clip, to: p });
  return steps;
}

/**
 * The controller. `ctx`: { st, anims, setAnim(id), camera, nav, spots, seats, food, say, speed, cat, petSpot, eatSpot }.
 * It owns st.pose / st.place / st.mirror / st.y and the queue of things to do; fish.js only draws.
 */
export function createMachine(ctx) {
  const { st, anims, camera, nav, food, say } = ctx;
  st.pose = 'stand'; st.place = 'floor'; st.queue = []; st.cur = null; st.lift = null; st.restFor = 0;
  st.restAfter = rand(6, 14);
  const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3();
  const has = (id) => !!anims[id];

  /** Turn clips from facing `from` ([view, mirror]) to `view` (and `mirror`, or either if null); null if no way. */
  function turnsTo(view, mirror = null, from = [POSES[st.pose]?.view || 'front', st.mirror]) {
    const key = ([v, m]) => `${v}:${m}`;
    const prev = new Map([[key(from), null]]);
    const queue = [from];
    let end = null;
    while (queue.length) {
      const f = queue.shift();
      if (f[0] === view && (mirror === null || f[1] === mirror)) { end = f; break; }
      for (const [a, b, clip, flip] of FACING_TURNS) {
        const t = [b, flip ? !f[1] : f[1]];
        if (a !== f[0] || !has(clip) || prev.has(key(t))) continue;
        prev.set(key(t), { f, clip, flip });
        queue.push(t);
      }
    }
    if (!end) return null;
    const items = [];
    for (let f = end; prev.get(key(f)); f = prev.get(key(f)).f) {
      const { clip, flip } = prev.get(key(f));
      items.unshift(clipItem(clip, { to: POSE_OF_VIEW[f[0]], ...(flip ? { flip: true } : {}) }));
    }
    return items;
  }

  // --- queue items: { clip, to?, flip?, lift?, onStart?, onEnd? } | { walk: [[x, z]...] } | { call: fn } ----------
  function clipItem(clip, extra = {}) { return { clip, ...extra }; }

  /**
   * Where a new plan starts: the pose and place she will be in once the clip that is playing has finished (a
   * transition always plays to its end; loops and walks are cut at once). Planning from `st.pose` while she is
   * half-way through taking out her phone would queue clips that start without the phone in her hands.
   */
  function future() {
    const it = st.cur;
    if (!it || !it.clip || anims[it.clip]?.loop) return { pose: st.pose, place: st.place };
    return { pose: it.to || st.pose, place: it.jump === 'up' ? it.seat : it.jump === 'down' ? 'floor' : st.place };
  }

  /** Clips that get her into `pose` from where she will be (null if impossible there). */
  function toPose(pose, { pose: from, place } = future()) {
    if (from === pose) return [];
    const steps = plan(from, place, pose);
    return steps && steps.map((s) => clipItem(s.clip, { to: s.to }));
  }

  /** Clips that get her standing on the floor from anywhere (jumping off a seat if she is on one). */
  function toFloorStanding() {
    const f = future();
    if (f.place === 'floor') return toPose('stand', f) || [];
    const toSit = toPose('sit', f) || [];
    return [...toSit, clipItem('new_jump_down', { to: 'stand', jump: 'down' })];
  }

  function replace(items) {
    // the clip that is playing finishes first (no popping); loops and walks are interrupted at once
    st.queue = items;
    if (!st.cur || st.cur.walk || (st.cur.clip && anims[st.cur.clip]?.loop)) next();
  }

  // --- commands ------------------------------------------------------------------------------------------------
  function goTo(x, z, then = []) {
    const to = nav.snap(x, z);
    if (!to) return false;
    // already on her feet facing some way (front / back / diagonal, e.g. a new destination mid-walk): walk from there,
    // walkStep() picks the turns; turning to the front first would only make her turn back again
    const f = future();
    const onFeet = f.place === 'floor' && POSES[f.pose]?.view;
    replace([...(onFeet ? [] : toFloorStanding()), { walk: to }, ...then]);
    return true;
  }

  function doPose(pose) {
    const items = toPose(pose);
    if (!items) return false;
    replace(items);
    return true;
  }

  function oneShot(name) {
    if (SIT_SHOTS[name]) {
      const toSit = toPose('sit');
      if (!has(SIT_SHOTS[name]) || !toSit) return false;
      replace([...toSit, clipItem(SIT_SHOTS[name], { to: 'sit' })]);
      return true;
    }
    const clip = ONE_SHOTS[name];
    if (!has(clip)) return false;
    replace([...toFloorStanding(), clipItem(clip, { to: 'stand' })]);
    return true;
  }

  function sitOn(seatName, then = []) {
    const seat = ctx.seats[seatName];
    if (!seat || !has('new_jump_up_sit')) return false;
    if (future().place === seatName) { replace([...(toPose('sit') || []), ...then]); return true; }
    replace([...toFloorStanding(), { walk: seat.approach }, { face: 'back' },
      clipItem('new_jump_up_sit', { to: 'sit', jump: 'up', seat: seatName }), ...then]);
    return true;
  }

  // --- running the queue ---------------------------------------------------------------------------------------
  function next() {
    st.cur = st.queue.shift() || null;
    if (!st.cur) { rest(); return; }
    const it = st.cur;
    if (it.call) { it.call(); next(); return; }
    if (it.face) {                                // make sure she faces the front / back before the next clip
      if (POSES[st.pose]?.view) st.queue.unshift(...(turnsTo(it.face, it.mirror ?? null) || []));   // mirror: that way too
      next();
      return;
    }
    if (it.walk) {
      const path = nav.findPath(st.pos.x, st.pos.y, it.walk[0], it.walk[1]);
      if (!path) { next(); return; }
      it.path = path.map(([x, z]) => new THREE.Vector2(x, z));
      // exact: end right on this point, not on the centre of its grid cell (where she eats a rice ball). `reach`: it may
      // lie up to this many metres off the walkable floor (into the margin kept around furniture: petting her cat close
      // to a piece of furniture, she crouches with her back to it)
      const end = it.path[it.path.length - 1];
      if (it.exact && (nav.free(...it.exact) || Math.hypot(it.exact[0] - end.x, it.exact[1] - end.y) <= (it.reach || 0))) {
        end.set(...it.exact);
      }
      // pick the walk clip (or the next turn) now, not on the next frame: after a left / right turn st.mirror has just
      // flipped, and the turn's last frame drawn once more with it would show her facing the old way for a frame
      walkStep(0);
      return;                                      // update() walks it
    }
    if (!has(it.clip)) { if (it.to) st.pose = it.to; next(); return; }   // missing clip: jump to the pose
    ctx.setAnim(it.clip);
    if (it.jump) startJump(it);
    it.onStart?.();
  }

  function rest() {
    // nothing queued: settle into a pose that has an idle loop
    if (!POSES[st.pose].idle) {
      st.queue = POSES[st.pose].view ? turnsTo('front') || [] : toPose('lie') || [];
      if (st.queue.length) { next(); return; }
    }
    if (has(POSES[st.pose].idle)) ctx.setAnim(POSES[st.pose].idle);   // (a missing clip keeps the last picture)
    st.restFor = 0;
  }

  /** Called by fish.js when a non-looping clip has played its last frame. */
  function clipEnded() {
    const it = st.cur;
    if (!it || !it.clip) return;
    if (it.to) st.pose = it.to;
    if (it.flip) st.mirror = !st.mirror;
    if (it.jump) endJump(it);
    it.onEnd?.();
    next();
  }

  // --- jumping onto / off a seat -------------------------------------------------------------------------------
  function startJump(it) {
    const floorY = nav.floorAt(st.pos.x, st.pos.y);
    if (it.jump === 'up') {
      const seat = ctx.seats[it.seat];
      st.lift = { from: [st.pos.x, st.y ?? floorY, st.pos.y], to: [seat.x, seat.y, seat.z], clip: it.clip };
    } else {
      const seat = ctx.seats[st.place];
      const land = seat ? seat.approach : nav.snap(st.pos.x, st.pos.y);
      st.lift = { from: [st.pos.x, st.y, st.pos.y], to: [land[0], nav.floorAt(land[0], land[1]), land[1]], clip: it.clip };
    }
  }
  function endJump(it) {
    const [x, y, z] = st.lift.to;
    st.pos.set(x, z); st.y = y;
    st.place = it.jump === 'up' ? it.seat : 'floor';
    if (st.place === 'floor') st.y = null;
    st.lift = null;
  }
  /**
   * While a jump clip plays: where she is (her lowest point). Between its `air` frames she flies like a thrown
   * ball: across at an even speed, up and down on a parabola that peaks JUMP_APEX above the higher end, so she
   * leaves the ground fast and drops onto the seat (an eased lift started and ended slowly and read as floating up).
   * fish.js takes the clip's own rise out of those frames (airLift), so this arc is the jump you see.
   */
  function liftAt(frame) {
    const L = st.lift, a = anims[L.clip];
    const [f0, f1] = airFrames(a);
    const f = frame + Math.min(1, st.clock * (a.fps || 12));      // between frames too: a smooth arc at 30 fps
    const u = Math.min(1, Math.max(0, (f - f0) / Math.max(1, f1 - f0)));
    const [x0, y0, z0] = L.from, [x1, y1, z1] = L.to, dy = y1 - y0;
    // y0 + dy*u + k*u*(1-u), with k chosen so the top of the parabola is JUMP_APEX above max(y0, y1)
    const m = Math.max(0, dy) + JUMP_APEX, b = 2 * m - dy;
    const k = b + Math.sqrt(Math.max(0, b * b - dy * dy));
    return [x0 + (x1 - x0) * u, y0 + dy * u + k * u * (1 - u), z0 + (z1 - z0) * u];
  }

  // --- walking -------------------------------------------------------------------------------------------------
  function viewOf(pose) { return POSES[pose]?.view; }
  const diagReady = () => has(WALK.diag) && has('new_turn_back_to_diag') && has('new_turn_diag_to_back');
  /**
   * Which view to walk in for a step going `up` the screen (sine of its angle: 1 = straight up), from view `cur`.
   * The thresholds overlap (hysteresis) so a path that wobbles a little doesn't make her turn to and fro. Without
   * the diagonal clips: away from the camera above ~27 degrees, back to the front below ~3 (as before).
   */
  function facingFor(cur, up) {
    if (!diagReady()) {
      if (cur === 'front') return up > 0.45 ? 'back' : 'front';
      return up < 0.05 ? 'front' : 'back';
    }
    if (cur === 'back') return up > 0.85 ? 'back' : up > 0.3 ? 'diag' : 'front';
    if (cur === 'diag') return up > 0.96 ? 'back' : up > 0.3 ? 'diag' : 'front';
    return up > 0.92 ? 'back' : up > 0.5 ? 'diag' : 'front';
  }
  function walkStep(dt) {
    const it = st.cur, next_ = it.path[0];
    const d = next_.clone().sub(st.pos);
    const len = d.length();
    tmpA.set(st.pos.x, 0, st.pos.y).project(camera);
    tmpB.set(next_.x, 0, next_.y).project(camera);
    const sx = tmpB.x - tmpA.x, sy = tmpB.y - tmpA.y, sl = Math.hypot(sx, sy) || 1;
    const cur = viewOf(st.pose) || 'front';
    const view = facingFor(cur, sy / sl);
    // the tail trails behind: front and diagonal walks mirrored when going right, the back walk when going left.
    // With the diagonal set the back walk is only for straight up the screen: its side is left as it is.
    let mirror = st.mirror;
    if (view === 'diag') mirror = sx > 0;
    else if (Math.abs(sx) / sl > 0.35 && !(view === 'back' && diagReady())) mirror = view === 'front' ? sx > 0 : sx < 0;
    if (view !== cur || mirror !== st.mirror) {
      const turns = turnsTo(view, mirror) ?? turnsTo(view);
      if (turns?.length) { st.queue.unshift(...turns, it); next(); return; }
      st.mirror = mirror;                          // no turn clip for it: flip at once
    }

    if (has(WALK[view]) || has(WALK.front)) ctx.setAnim(has(WALK[view]) ? WALK[view] : WALK.front);
    const step = ctx.speed * dt;
    if (len <= step) {
      st.pos.copy(next_);
      it.path.shift();
      if (!it.path.length) next();
    } else st.pos.addScaledVector(d, step / len);
  }

  // --- her own will --------------------------------------------------------------------------------------------
  const BEHAVIOUR = {
    // state: [[weight, action], ...]
    'stand/floor': [[30, () => wander()], [10, () => doPose('sit')], [5, () => doPose('lie')],
      [10, () => doPose('hold_stand')], [4, () => oneShot('hop')], [9, () => sitOn('bed')], [9, () => sitOn('sofa')],
      [6, () => sitOn('chair')], [ctx.cat ? 5 : 0, () => petCat()]],
    'sit/floor': [[35, () => doPose('stand')], [30, () => doPose('hold_sit')], [15, () => doPose('lie')], [20, null]],
    'sit/seat': [[35, () => doPose('hold_sit')], [30, () => replace(toFloorStanding())], [20, null]],
    'sit/bed': [[30, () => doPose('hold_sit')], [25, () => doPose('lie')], [25, () => replace(toFloorStanding())], [20, null]],
    'lie/any': [[30, () => doPose('sleep')], [30, () => doPose('hold_prone')], [20, () => doPose('sit')],
      [20, () => doPose(st.place === 'floor' ? 'stand' : 'sit')]],
    'sleep/any': [[100, () => doPose('lie')]],
    'hold_stand/floor': [[100, () => doPose('stand')]],
    'hold_sit/any': [[100, () => doPose('sit')]],
    'hold_prone/any': [[100, () => doPose('prone')]],
  };
  const REST_TIME = { sleep: [25, 45], hold_stand: [8, 16], hold_sit: [8, 16], hold_prone: [10, 18], lie: [8, 16] };

  function wander() {
    const names = Object.keys(ctx.spots).filter((n) => Math.hypot(ctx.spots[n][0] - st.pos.x, ctx.spots[n][1] - st.pos.y) > 0.5);
    const [x, z] = ctx.spots[pick(names)];
    goTo(x, z);
  }
  // She stands behind the cat facing front (ctx.petSpot: where her hand lands on its head on screen), mirrored the
  // way she walks there, crouches and pets it.
  function petCat() {
    if (!ctx.cat) return;
    const [x, z] = ctx.cat;
    tmpA.set(x, 0, z).project(camera);
    tmpB.set(st.pos.x, 0, st.pos.y).project(camera);
    const mirror = tmpA.x > tmpB.x;                // walking right on screen: the front walk is mirrored
    const spot = ctx.petSpot ? ctx.petSpot(mirror) : [x, z - 0.4];
    const to = nav.snap(...spot);
    if (!to) return;
    replace([...toFloorStanding(), { walk: to, exact: spot, reach: 0.3 }, { face: 'front', mirror },
      clipItem(ONE_SHOTS.pet_cat, { to: 'stand', onEnd: () => say(pick(['乖猫猫～', '摸摸头', '喵～'])) })]);
  }
  function whim() {
    const seat = st.place === 'floor' ? 'floor' : (st.place === 'bed' ? 'bed' : 'seat');
    const table = BEHAVIOUR[`${st.pose}/${seat}`] || BEHAVIOUR[`${st.pose}/any`] || [];
    const total = table.reduce((s, [w]) => s + w, 0);
    let r = Math.random() * total;
    for (const [w, fn] of table) { if ((r -= w) < 0) { fn?.(); return; } }
  }

  function update(dt) {
    if (st.cur?.walk && st.cur.path) walkStep(dt);
    if (!st.cur) {
      st.restFor += dt;
      if (food.nearest(st.pos.x, st.pos.y) && !st.goingForFood) seekFood();
      else if (st.restFor > st.restAfter) {
        st.restFor = 0;
        const [a, b] = REST_TIME[st.pose] || [6, 14];
        st.restAfter = rand(a, b);
        whim();
      }
    }
    if (st.lift) {
      const [x, y, z] = liftAt(st.frame);
      st.pos.set(x, z); st.y = y;
    }
  }

  function seekFood() {
    const f = food.nearest(st.pos.x, st.pos.y);
    if (!f) return;
    st.goingForFood = true;
    const [x, z] = f.landing;
    // The eat clip starts with the rice ball drawn on the floor at her feet: she stands so that it lies exactly on
    // the thrown one (ctx.eatSpot), facing front and mirrored the way the thrown one is (decided when it was thrown:
    // the way she was going to walk to it, so she rarely has to turn), and the thrown one goes the moment the clip
    // starts.
    let mirror = f.mirror;
    if (mirror === undefined) {
      tmpA.set(x, 0, z).project(camera);
      tmpB.set(st.pos.x, 0, st.pos.y).project(camera);
      mirror = tmpA.x > tmpB.x;                    // walking right on screen: the front walk is mirrored
    }
    const spot = ctx.eatSpot ? ctx.eatSpot(x, z, mirror) : [x + 0.28, z + 0.05];
    const to = nav.snap(...spot);
    if (!to) { st.goingForFood = false; return; }
    replace([...toFloorStanding(), { walk: to, exact: spot }, { face: 'front', mirror }, {
      call: () => {
        st.goingForFood = false;
        if (!food.has(f)) { seekFood(); return; }
        st.queue.unshift(clipItem(ONE_SHOTS.eat, { to: 'stand', onStart: () => food.take(f),
          onEnd: () => { say(pick(['好吃！', '饭团！', '嗯嗯…还有吗'])); } }));
      },
    }]);
  }

  /** A click on her. `part`: 'head' | 'face' | 'body' (from where on the sprite it landed). */
  function clicked(part) {
    if (st.pose === 'sleep') { doPose('lie'); say(pick(['唔…', '嗯…？', '再睡五分钟…'])); return; }
    if (st.pose.startsWith('hold_')) { doPose(st.pose.replace('hold_', '')); say(pick(['嗯？', '在看手机啦', '怎么啦'])); return; }
    const pat = () => pick(['嘿嘿～', '再摸摸', '舒服～']), pinch = () => pick(['唔唔！', '别捏啦…', '嘿嘿']);
    if (st.pose === 'stand' && !st.cur) {
      oneShot(part === 'head' ? 'petted' : part === 'face' ? 'pinched' : 'hop');
      say(part === 'head' ? pat() : part === 'face' ? pinch() : pick(['在呢在呢', '呀！', '干嘛戳我～']));
      return;
    }
    // seated (floor or a seat): the head gets a pat, the face a pinch; while sit_idle plays (a loop, so st.cur is null)
    if (st.pose === 'sit' && !st.cur && part !== 'body' && oneShot(part === 'head' ? 'sit_petted' : 'sit_pinched')) {
      say(part === 'head' ? pat() : pinch());
      return;
    }
    say(pick(['嗯？', '在呢', '嘿嘿']));
  }

  return {
    update, clipEnded, goTo, doPose, oneShot, sitOn, clicked, seekFood, petCat, seats: ctx.seats,
    get busy() { return !!st.cur; },
    get state() { return { pose: st.pose, place: st.place, mirror: st.mirror, clip: st.cur?.clip || (st.cur?.walk ? 'walk' : null), queue: st.queue.map((q) => q.clip || (q.walk ? 'walk' : q.call ? 'call' : q.face)) }; },
  };
}

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
