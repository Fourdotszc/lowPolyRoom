/**
 * What the room's page and the host (host/room-host.mjs, on the owner's computer) both need to know about her: her
 * poses and the clips between them, the places in the room, what she does on her own and what she says. Plain data
 * and functions only (no three.js), so Node can import it as it is.
 *
 * In the page, machine.js plays all this. With a host online (see fish.js "live"), the host decides what she does
 * from the same tables and every viewer's page only plays what it is told.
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

/** Shortest chain of clips from a pose to another, staying in one place: [{ clip, to }], or null if impossible there. */
export function plan(from, place, to) {
  const prev = new Map([[from, null]]);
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

// --- the room (three.js x, z) -------------------------------------------------------------------------------------
// Named places she wanders between. The page snaps them to the nearest walkable cell.
export const SPOTS = {
  房间中间: [3.2, -2.4],
  椅子旁: [2.45, -2.15],
  床边: [1.35, -3.95],
  鱼缸前: [3.1, -5.05],
  扶手椅旁: [3.25, -3.6],
  书架前: [4.45, -2.5],               // not right beside her cat (CAT)
};
// where she sits on each seat, and where she stands to jump up onto it (back to the camera)
export const SEAT_SPOTS = {
  bed: { seat: [1.75, -4.75], approach: [1.6, -3.95] },
  sofa: { seat: [4.12, -4.40], approach: [3.75, -3.85] },
  chair: { seat: [1.64, -2.12], approach: [1.27, -1.75] },
};
// her cat sits here
export const CAT = [4.2, -3.0];

// --- her own will ---------------------------------------------------------------------------------------------------
// What she does next when she has been resting a while, by pose and place: [[weight, action], ...]. An action is a
// command both sides understand (machine.js `act`): { do: 'wander' | 'pose' | 'shot' | 'sit' | 'cat' | 'floor' | 'up' }.
// null: stay as she is.
const P = (pose) => ({ do: 'pose', pose });
export const BEHAVIOUR = {
  'stand/floor': [[30, { do: 'wander' }], [10, P('sit')], [5, P('lie')], [10, P('hold_stand')], [4, { do: 'shot', name: 'hop' }],
    [9, { do: 'sit', seat: 'bed' }], [9, { do: 'sit', seat: 'sofa' }], [6, { do: 'sit', seat: 'chair' }], [5, { do: 'cat' }]],
  'sit/floor': [[35, P('stand')], [30, P('hold_sit')], [15, P('lie')], [20, null]],
  'sit/seat': [[35, P('hold_sit')], [30, { do: 'floor' }], [20, null]],
  'sit/bed': [[30, P('hold_sit')], [25, P('lie')], [25, { do: 'floor' }], [20, null]],
  'lie/any': [[30, P('sleep')], [30, P('hold_prone')], [20, P('sit')], [20, { do: 'up' }]],
  'sleep/any': [[100, P('lie')]],
  'hold_stand/floor': [[100, P('stand')]],
  'hold_sit/any': [[100, P('sit')]],
  'hold_prone/any': [[100, P('prone')]],
};
// seconds she rests in a pose before the next whim
export const REST_TIME = { sleep: [25, 45], hold_stand: [8, 16], hold_sit: [8, 16], hold_prone: [10, 18], lie: [8, 16] };
export const restTime = (pose) => REST_TIME[pose] || [6, 14];

/** A whim for where she is (`cat`: whether she has a cat to pet), or null. */
export function pickWhim(pose, place, { cat = true, random = Math.random } = {}) {
  const seat = place === 'floor' ? 'floor' : place === 'bed' ? 'bed' : 'seat';
  const table = (BEHAVIOUR[`${pose}/${seat}`] || BEHAVIOUR[`${pose}/any`] || []).filter(([, a]) => cat || a?.do !== 'cat');
  const total = table.reduce((s, [w]) => s + w, 0);
  let r = random() * total;
  for (const [w, a] of table) if ((r -= w) < 0) return a;
  return null;
}

/**
 * A click on her (`part`: 'head' | 'face' | 'body') while she is in `pose`, `busy` or not: what she does (an action
 * as above, or null) and which LINES she answers with.
 */
export function pokeReaction(part, pose, busy) {
  if (pose === 'sleep') return { act: P('lie'), line: 'wake' };
  if (pose.startsWith('hold_')) return { act: P(pose.replace('hold_', '')), line: 'phone' };
  if (pose === 'stand' && !busy) {
    return { act: { do: 'shot', name: part === 'head' ? 'petted' : part === 'face' ? 'pinched' : 'hop' },
      line: part === 'head' ? 'pat' : part === 'face' ? 'pinch' : 'poke' };
  }
  if (pose === 'sit' && !busy && part !== 'body') {
    return { act: { do: 'shot', name: part === 'head' ? 'sit_petted' : 'sit_pinched' }, line: part === 'head' ? 'pat' : 'pinch' };
  }
  return { act: null, line: 'other' };
}

export const LINES = {
  wake: ['唔…', '嗯…？', '再睡五分钟…'],
  phone: ['嗯？', '在看手机啦', '怎么啦'],
  pat: ['嘿嘿～', '再摸摸', '舒服～'],
  pinch: ['唔唔！', '别捏啦…', '嘿嘿'],
  poke: ['在呢在呢', '呀！', '干嘛戳我～'],
  other: ['嗯？', '在呢', '嘿嘿'],
  food: ['咦？', '吃的！', '是给我的吗'],
  ate: ['好吃！', '饭团！', '嗯嗯…还有吗'],
  cat: ['乖猫猫～', '摸摸头', '喵～'],
};

export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
