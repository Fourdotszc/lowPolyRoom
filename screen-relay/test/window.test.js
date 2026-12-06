// The rolling budget window (src/window.js), at fixed times: `node test/window.test.js` (part of `npm test`).
import assert from 'node:assert/strict';
import { DAYS, prune, used, charge, waitFor } from '../src/window.js';

const at = (iso) => Date.parse(iso);
const BUDGET = 100;              // minutes

const tests = {
  'the window is today and the 31 days before it'() {
    assert.equal(DAYS, 32);
    const days = { '2026-11-03': 1, '2026-11-04': 2, '2026-12-05': 4 };
    // on Dec 5, the window starts Nov 4 (Dec 5 - 31 days): Nov 3 is out
    assert.deepEqual(prune(days, at('2026-12-05T12:00:00Z')), { '2026-11-04': 2, '2026-12-05': 4 });
    assert.equal(used(days, at('2026-12-05T12:00:00Z')), 6);
  },
  'charging adds to today and drops what left the window'() {
    let days = charge({}, at('2026-12-05T01:00:00Z'), 2);
    days = charge(days, at('2026-12-05T23:00:00Z'), 2);
    assert.deepEqual(days, { '2026-12-05': 4 });
    days = charge({ '2026-10-01': 50, ...days }, at('2026-12-06T00:00:00Z'), 2);
    assert.deepEqual(days, { '2026-12-05': 4, '2026-12-06': 2 });
  },
  'a new calendar month does not reset it (the point of the window)'() {
    const days = { '2026-11-30': 99 };
    assert.equal(used(days, at('2026-12-01T00:00:01Z')), 99);
    assert.ok(waitFor(days, at('2026-12-01T00:00:01Z'), 2, BUDGET) > 0);
  },
  'within budget: no wait'() {
    assert.equal(waitFor({ '2026-12-01': 50 }, at('2026-12-05T00:00:00Z'), 2, BUDGET), 0);
    assert.equal(waitFor({ '2026-12-01': 98 }, at('2026-12-05T00:00:00Z'), 2, BUDGET), 0);      // exactly fills it
  },
  'over budget: wait until enough of the oldest days have left'() {
    const days = { '2026-11-20': 30, '2026-11-25': 30, '2026-12-01': 40 };
    const now = at('2026-12-05T10:00:00Z');
    // 100 used; 2 more need 2 freed: Nov 20 leaving (at Nov 20 + 32 days = Dec 22, 00:00 UTC) frees 30
    assert.equal(waitFor(days, now, 2, BUDGET), (at('2026-12-22T00:00:00Z') - now) / 1000);
    // 40 more need 40 freed: Nov 20 and Nov 25 must leave (Dec 27)
    assert.equal(waitFor(days, now, 40, BUDGET), (at('2026-12-27T00:00:00Z') - now) / 1000);
  },
  'any 31 days hold at most the budget, whatever hour the billing month starts'() {
    // grant greedily, one lease an hour, for 120 days; then check every 31-day stretch starting at every hour
    const LEASE = 5, HOUR = 3600e3, start = at('2026-01-01T00:00:00Z');
    let days = {};
    const grants = [];
    for (let t = start; t < start + 120 * 24 * HOUR; t += HOUR) {
      if (waitFor(days, t, LEASE, BUDGET) === 0) { days = charge(days, t, LEASE); grants.push(t); }
    }
    assert.ok(grants.length > 3 * (BUDGET / LEASE), 'the budget comes back as days leave the window');
    for (let from = start; from < start + 89 * 24 * HOUR; from += HOUR) {
      const inStretch = grants.filter((t) => t >= from && t < from + 31 * 24 * HOUR).length * LEASE;
      assert.ok(inStretch <= BUDGET, `${inStretch} minutes in the 31 days from ${new Date(from).toISOString()}`);
    }
  },
  'a lease bigger than the whole budget never fits'() {
    assert.equal(waitFor({}, at('2026-12-05T00:00:00Z'), BUDGET + 1, BUDGET), Infinity);
  },
};

let failed = 0;
for (const [title, fn] of Object.entries(tests)) {
  try { fn(); console.log(`ok   ${title}`); } catch (err) { failed++; console.log(`FAIL ${title}\n     ${err.message}`); }
}
console.log(failed ? `${failed} failed` : 'window: all passed');
process.exit(failed ? 1 : 0);
