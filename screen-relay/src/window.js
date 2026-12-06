/**
 * The watching budget as a rolling window: minutes counted per UTC day, and a grant is allowed only while the days
 * in the window, with it, stay within the budget. The window is today and the DAYS - 1 days before it: any stretch of
 * DAYS - 1 whole days (a billing month of up to 31 days, starting at any hour) lies inside such a window, so it can
 * never hold more than the budget, wherever Cloudflare's month begins.
 *
 * `days` is { 'YYYY-MM-DD': minutes }. Pure functions (no Worker APIs), so the tests can run them as they are.
 */
export const DAYS = 32;

const DAY = 86400e3;
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
const startOf = (day) => Date.parse(`${day}T00:00:00Z`);

/** the days still in the window at time `now` (older ones dropped) */
export function prune(days, now) {
  const first = dayOf(now - (DAYS - 1) * DAY);
  return Object.fromEntries(Object.entries(days).filter(([d]) => d >= first));
}

/** minutes used in the window */
export const used = (days, now) => Object.values(prune(days, now)).reduce((a, b) => a + b, 0);

/** count `minutes` on today */
export function charge(days, now, minutes) {
  const out = prune(days, now);
  const today = dayOf(now);
  out[today] = (out[today] ?? 0) + minutes;
  return out;
}

/**
 * seconds until `minutes` more fit in the budget (0: they fit now). Days leave the window oldest first, each at the
 * start of the day DAYS days after it.
 */
export function waitFor(days, now, minutes, budget) {
  const inWindow = Object.entries(prune(days, now)).sort(([a], [b]) => (a < b ? -1 : 1));
  let total = inWindow.reduce((a, [, m]) => a + m, 0);
  if (total + minutes <= budget) return 0;
  for (const [day, m] of inWindow) {
    total -= m;
    if (total + minutes <= budget) return Math.max(1, Math.ceil((startOf(day) + DAYS * DAY - now) / 1000));
  }
  return Infinity;           // more than the whole budget: never
}
