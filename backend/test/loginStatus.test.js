// Login History: the status shown on a row (sessionStatus) and the status dropdown filter
// (statusClause, a MongoDB query) must always agree. No database or npm packages needed.
//   node test/loginStatus.test.js
'use strict';
const assert = require('assert');
const Module = require('module');
const realLoad = Module._load;
Module._load = function (req) { // utils/audit.js loads the models; they are not needed here
  if (/models\/(LoginSession|ActivityLog)$/.test(req)) return {};
  return realLoad.apply(this, arguments);
};
const { sessionStatus, statusClause, ONLINE_MS, SESSION_MS } = require('../utils/audit');

// Tiny MongoDB matcher for the operators statusClause uses
const val = (d, k) => (d[k] === undefined ? null : d[k]);
const cmp = (a, b) => (a instanceof Date ? a.getTime() : a) - (b instanceof Date ? b.getTime() : b);
function matches(doc, q) {
  return Object.entries(q).every(([k, v]) => {
    if (k === '$and') return v.every((x) => matches(doc, x));
    if (k === '$or') return v.some((x) => matches(doc, x));
    if (k === '$nor') return !v.some((x) => matches(doc, x));
    if (k === '$expr') {
      const [op, [a, b]] = Object.entries(v)[0];
      const A = val(doc, a.slice(1)), B = val(doc, b.slice(1));
      if (A === null || B === null) return op === '$gte' ? (A === null && B === null) || (A !== null && B === null) : false;
      if (op === '$gte') return cmp(A, B) >= 0;
      throw new Error('op ' + op);
    }
    const d = val(doc, k);
    if (v === null) return d === null;
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      return Object.entries(v).every(([op, x]) => {
        if (op === '$ne') return x === null ? d !== null : String(d) !== String(x);
        if (d === null) return false;
        if (op === '$gte') return cmp(d, x) >= 0;
        if (op === '$lt') return cmp(d, x) < 0;
        if (op === '$gt') return cmp(d, x) > 0;
        if (op === '$lte') return cmp(d, x) <= 0;
        throw new Error('op ' + op);
      });
    }
    return String(d) === String(v);
  });
}

const now = new Date('2026-11-26T12:00:00Z');
const t = (msAgo) => new Date(now.getTime() - msAgo);
let seed = 7;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
const ago = () => [0, 30e3, ONLINE_MS - 1, ONLINE_MS, ONLINE_MS + 1, 10 * 60e3, 5 * 3600e3, SESSION_MS - 1, SESSION_MS, SESSION_MS + 1, 3 * SESSION_MS][rnd(11)];

const STATUSES = ['online', 'idle', 'closed', 'expired', 'logged_out', 'ended', 'failed'];
const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
const N = 20000;
for (let i = 0; i < N; i++) {
  const loginAgo = ago();
  const seenAgo = Math.min(ago(), loginAgo);
  const doc = {
    kind: rnd(10) === 0 ? 'failed' : 'session',
    loginAt: t(loginAgo),
    lastSeenAt: t(seenAgo),
    closedAt: rnd(3) === 0 ? t(Math.max(seenAgo - [0, 1000, -1000][rnd(3)], 0)) : null,
    logoutAt: rnd(5) === 0 ? t(0) : null,
    endReason: ['logout', 'password_reset', 'blocked', ''][rnd(4)]
  };
  const shown = sessionStatus(doc, now.getTime());
  counts[shown]++;
  const hits = STATUSES.filter((s) => matches(doc, statusClause(s, now)));
  assert.deepStrictEqual(hits, [shown], `doc ${JSON.stringify(doc)} shows "${shown}" but filters matched ${JSON.stringify(hits)}`);
}
console.log(`loginStatus: ${N} sessions - every row matched exactly its own status filter`, JSON.stringify(counts));
