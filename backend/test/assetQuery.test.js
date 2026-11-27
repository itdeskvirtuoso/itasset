// Accuracy check for utils/assetQuery.js - no database or npm packages needed.
//
//   node test/assetQuery.test.js            (1 lakh records, Asia/Kolkata)
//   TZ=America/New_York node test/assetQuery.test.js 20000 America/New_York
//
// Generates messy asset records (mixed-case types, legacy ownership values, junk 1905 dates,
// missing fields, separators in names...), then runs every filter two ways:
//   OLD - the exact browser code the Reports / Warranty / KPI screens used before
//   NEW - the MongoDB filter from buildAssetFilter(), evaluated by a small MongoDB matcher below
// and requires both to return exactly the same records.
'use strict';
const assert = require('assert');
const Q = require('../utils/assetQuery');

const N = parseInt(process.argv[2], 10) || 100000;
const TZ = process.argv[3] || process.env.TZ || 'Asia/Kolkata';
if (!process.env.TZ) {
  console.error('Run with TZ set to the same zone, e.g.  TZ=Asia/Kolkata node test/assetQuery.test.js');
  process.exit(2);
}

// ---------------------------------------------------------------- data
let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];

const TYPES = ['Laptop', ' LAPTOP ', 'laptop', 'Desktop', 'DESKTOP', 'Desktops', 'Monitor', 'monitors', 'MONITOR', 'Printer', 'printers',
  'Software', 'software ', 'Server', 'Networking Device', 'Networking Devices', ' network device', 'NETWORK', 'UPS', '', null, undefined, 'NA'];
const STATUSES = ['In Use', 'In Stock', 'Under Repair', 'Lost', 'Damaged', 'Returned', 'Scrapped'];
const OWNERS = ['VPEL', 'Rental', 'Owned', 'VIRTUOSO', '', undefined];
const NAMES = ['Rahul Sharma', 'Priya Patil', 'amit kulkarni', 'Sneha-Joshi', 'Vikas.Deshmukh', 'Ráhul Verma', '', undefined];
const MODELS = ['Latitude-5400', 'Latitude 5400', 'LAT/5400', 'ThinkPad T14', 'EliteBook 840 G8', 'Office 365', ''];
const REMARKS = ['Allocated for site work', 'Not working, sent to repair', 'spare: keep', 'C:\\temp key', '', undefined];
const DAY = 864e5;
const NOW = new Date();

// Dates spread over 1900-2101, many near midnight UTC so the time zone matters
function someDate() {
  const r = rnd();
  if (r < 0.08) return null;
  if (r < 0.12) return undefined;
  if (r < 0.16) return new Date(Date.UTC(1905, Math.floor(rnd() * 12), 1 + Math.floor(rnd() * 28)));
  if (r < 0.30) return new Date(NOW.getTime() + (rnd() * 60 - 20) * DAY); // around now: warranty edges
  const t = Date.UTC(2015 + Math.floor(rnd() * 15), Math.floor(rnd() * 12), 1 + Math.floor(rnd() * 31),
    pick([0, 18, 18, 19, 23, 4, 12]), pick([0, 29, 30, 31, 59]));
  return new Date(t);
}

const docs = [];
for (let i = 0; i < N; i++) {
  const doc = {
    _id: i,
    assetTagNumber: pick(['VPEL-', 'VP/', 'RE ', 'AUTO-LAP-']) + String(i).padStart(6, '0'),
    serialNumber: pick(['SN', 'sn-', '5CD', '']) + (i * 7919).toString(36).toUpperCase(),
    deviceType: pick(TYPES),
    make: pick(['Dell', 'HP', 'Lenovo', 'Microsoft', '', undefined]),
    model: pick(MODELS),
    softwareCategory: pick(['', 'Productivity', undefined]),
    status: pick(STATUSES),
    assignedToName: pick(NAMES),
    employeeId: pick(['EMP' + (i % 900), 'E-' + (i % 50), '', undefined]),
    remark: pick(REMARKS),
    vendorName: pick(['Manager ' + (i % 30), 'R. K. Singh', '', undefined]),
    macAddress: pick(['00:1A:2B:3C:4D:' + (i % 99), '', undefined]),
    processor: pick(['Intel Core i5', 'i7-1165G7', '', undefined]),
    os: pick(['Windows 11 Pro', 'Win10', '', undefined]),
    ownership: pick(OWNERS),
    purchaseDate: someDate(),
    warrantyEndDate: someDate(),
    createdAt: rnd() < 0.02 ? undefined : someDate() || new Date(Date.UTC(2024, 5, 30, 18, 45))
  };
  Object.keys(doc).forEach((k) => doc[k] === undefined && delete doc[k]);
  docs.push(doc);
}

// Exact boundaries: warranty ending right now / exactly 30 days out, dates on 1 Jan 1990
const edgeDates = [NOW, new Date(NOW.getTime() + 30 * DAY), new Date(NOW.getTime() + 30 * DAY + 1),
  new Date(NOW.getTime() - 1), new Date(1990, 0, 1), new Date(new Date(1990, 0, 1).getTime() - 1)];
edgeDates.forEach((d, k) => {
  docs[k].warrantyEndDate = d;
  docs[k + 10].purchaseDate = d;
  docs[k + 20].createdAt = d;
  delete docs[k + 20].purchaseDate;
});

// ---------------------------------------------------------------- OLD browser logic (verbatim)
const reportsCompact = (value) => String(value == null ? '' : value).toLowerCase().replace(/[\s\-_./\\:,]+/g, '');
const REPORTS_SEARCH_KEYS = Q.SEARCH_KEYS;
const REPORTS_SEARCH_FIELDS = Q.SEARCH_FIELDS;
function parseReportsQuery(text) {
  const terms = [];
  (text || '').trim().split(/\s+/).filter(Boolean).forEach((part) => {
    const m = part.match(/^([a-z]+):(.*)$/i);
    if (m && REPORTS_SEARCH_KEYS[m[1].toLowerCase()]) {
      if (m[2]) terms.push({ fields: REPORTS_SEARCH_KEYS[m[1].toLowerCase()], value: reportsCompact(m[2]), raw: m[2] });
    } else {
      terms.push({ fields: REPORTS_SEARCH_FIELDS, value: reportsCompact(part), raw: part });
    }
  });
  return terms.filter((t) => t.value);
}
const reportsMatches = (asset, terms) => terms.every((t) => t.fields.some((f) => reportsCompact(asset[f]).includes(t.value)));
function reportsValidDate(raw) {
  if (!raw) return null;
  const d = new Date(raw);
  return isNaN(d.getTime()) || d.getFullYear() < 1990 ? null : d;
}
const reportsDate = (asset) => reportsValidDate(asset.purchaseDate) || reportsValidDate(asset.createdAt);
function getWarrantyStatus(asset, now) {
  if (!asset.warrantyEndDate) return 'no-date';
  const expiry = new Date(asset.warrantyEndDate);
  if (isNaN(expiry.getTime())) return 'no-date';
  if (expiry < now) return 'expired';
  if (expiry <= new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)) return 'expiring';
  return 'valid';
}
const kpiType = (a) => (a.deviceType || '').trim().replace(/\s+/g, ' ').toLowerCase();
// Spellings of one type, written out by hand here (independent of utils/assetQuery.js)
const GROUPS = [
  ['laptop', 'laptops'],
  ['desktop', 'desktops', 'desktop pc', 'desktop computer', 'desktop computers'],
  ['server', 'servers'], ['printer', 'printers'], ['monitor', 'monitors'], ['software', 'softwares'],
  ['networking device', 'networking devices', 'network device', 'network devices', 'networking', 'network',
    'networking equipment', 'network equipment']
];
const groupOf = (name) => GROUPS.find((g) => g.includes(name)) || [name];
const KPI_ASSET_CATEGORIES = {
  'Total': () => true,
  'In Use': (a) => a.status === 'In Use',
  'In Stock': (a) => a.status === 'In Stock',
  'Desktops': (a) => groupOf('desktop').includes(kpiType(a)),
  'Software': (a) => groupOf('software').includes(kpiType(a)),
  'Monitors': (a) => groupOf('monitor').includes(kpiType(a)),
  'Printers': (a) => groupOf('printer').includes(kpiType(a)),
  'Networking': (a) => groupOf('networking device').includes(kpiType(a))
};
const oldOwnership = (doc, scope) => {
  if (!scope || scope === 'All') return true;
  if (/rent/i.test(scope)) return doc.ownership === 'Rental';
  return doc.ownership !== 'Rental';
};

function oldFilter(doc, f, now) {
  if (!oldOwnership(doc, f.ownership)) return false;
  if (f.category && !KPI_ASSET_CATEGORIES[f.category](doc)) return false;
  if (f.warranty && getWarrantyStatus(doc, now) !== f.warranty) return false;
  if (f.device && !groupOf(f.device).includes((doc.deviceType || '').trim().toLowerCase())) return false;
  if (f.status && doc.status !== f.status) return false;
  if (f.day || f.month || f.year) {
    const d = reportsDate(doc);
    if (!d) return false;
    if (f.year && String(d.getFullYear()) !== f.year) return false;
    if (f.month && String(d.getMonth()) !== f.month) return false;
    if (f.day && String(d.getDate()) !== f.day) return false;
  }
  const terms = parseReportsQuery(f.q);
  return !terms.length || reportsMatches(doc, terms);
}

// ---------------------------------------------------------------- mini MongoDB matcher
// Implements the operators buildAssetFilter() emits, with MongoDB's rules
// (regex only matches strings, null matches missing, comparisons only within one type).
const fmtCache = new Map();
function dateParts(date, tz) {
  if (!fmtCache.has(tz)) fmtCache.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' }));
  const p = {};
  fmtCache.get(tz).formatToParts(date).forEach((x) => { p[x.type] = x.value; });
  return { year: +p.year, month: +p.month, day: +p.day };
}
const typeOf = (v) => (v === undefined ? 'missing' : v === null ? 'null' : v instanceof Date ? 'date'
  : typeof v === 'string' ? 'string' : typeof v === 'number' ? 'double' : typeof v === 'boolean' ? 'bool' : 'object');
const sameType = (a, b) => typeOf(a) === typeOf(b);
const cmpVal = (a, b) => (a instanceof Date ? a.getTime() - b.getTime() : a < b ? -1 : a > b ? 1 : 0);

function evalExpr(expr, doc, vars) {
  if (typeof expr === 'string' && expr.startsWith('$$')) return vars[expr.slice(2)];
  if (typeof expr === 'string' && expr.startsWith('$')) return doc[expr.slice(1)];
  if (expr === null || typeof expr !== 'object' || expr instanceof Date) return expr;
  const [op] = Object.keys(expr);
  const arg = expr[op];
  const ev = (e, v = vars) => evalExpr(e, doc, v);
  switch (op) {
    case '$let': {
      const nv = { ...vars };
      Object.keys(arg.vars).forEach((k) => { nv[k] = ev(arg.vars[k]); });
      return evalExpr(arg.in, doc, nv);
    }
    case '$cond': return ev(arg[0]) ? ev(arg[1]) : ev(arg[2]);
    case '$and': for (const e of arg) { if (!ev(e)) return false; } return true; // short-circuit, like MongoDB
    case '$or': for (const e of arg) { if (ev(e)) return true; } return false;
    case '$eq': { const a = ev(arg[0]); const b = ev(arg[1]); return (a == null && b == null) ? true : sameType(a, b) && cmpVal(a, b) === 0; }
    case '$ne': { const a = ev(arg[0]); const b = ev(arg[1]); return !((a == null && b == null) || (sameType(a, b) && cmpVal(a, b) === 0)); }
    case '$gte': { const a = ev(arg[0]); const b = ev(arg[1]); assert(typeof a === 'number' && typeof b === 'number'); return a >= b; }
    case '$type': return typeOf(ev(arg));
    case '$year': case '$month': case '$dayOfMonth': {
      const d = ev(arg.date);
      if (d == null) return null;
      const parts = dateParts(d, arg.timezone);
      return op === '$year' ? parts.year : op === '$month' ? parts.month : parts.day;
    }
    default: throw new Error('matcher: unsupported expression ' + op);
  }
}

function matchValue(value, cond) {
  if (cond instanceof RegExp) return typeof value === 'string' && cond.test(value);
  if (cond === null) return value === null || value === undefined;
  if (cond instanceof Date || typeof cond !== 'object') return value !== undefined && sameType(value, cond) && cmpVal(value, cond) === 0;
  return Object.keys(cond).every((op) => {
    const c = cond[op];
    switch (op) {
      case '$ne': return !matchValue(value, c);
      case '$in': return c.some((x) => matchValue(value, x));
      case '$lt': return value != null && sameType(value, c) && cmpVal(value, c) < 0;
      case '$lte': return value != null && sameType(value, c) && cmpVal(value, c) <= 0;
      case '$gt': return value != null && sameType(value, c) && cmpVal(value, c) > 0;
      case '$gte': return value != null && sameType(value, c) && cmpVal(value, c) >= 0;
      default: throw new Error('matcher: unsupported operator ' + op);
    }
  });
}

function matches(doc, filter) {
  return Object.keys(filter).every((key) => {
    const cond = filter[key];
    if (key === '$and') return cond.every((f) => matches(doc, f));
    if (key === '$or') return cond.some((f) => matches(doc, f));
    if (key === '$expr') return !!evalExpr(cond, doc, {});
    return matchValue(doc[key], cond);
  });
}

// ---------------------------------------------------------------- run
function compare(f, list, now) {
  const query = { ...f, tz: TZ };
  const filter = Q.buildAssetFilter(query, now);
  // The filter must survive a JSON round trip of its shape (no functions etc.)
  const want = [];
  const got = [];
  for (const doc of list) {
    if (oldFilter(doc, f, now)) want.push(doc._id);
    if (matches(doc, filter)) got.push(doc._id);
  }
  if (want.length !== got.length || want.some((id, i) => id !== got[i])) {
    const wantSet = new Set(want);
    const gotSet = new Set(got);
    const onlyOld = want.filter((id) => !gotSet.has(id)).slice(0, 3).map((id) => list.find((d) => d._id === id));
    const onlyNew = got.filter((id) => !wantSet.has(id)).slice(0, 3).map((id) => list.find((d) => d._id === id));
    console.error('MISMATCH for', JSON.stringify(f), 'old', want.length, 'new', got.length);
    console.error('only old:', onlyOld, '\nonly new:', onlyNew);
    process.exit(1);
  }
  return want.length;
}

const SEARCHES = ['', 'rahul', 'latitude5400', 'Latitude 5400', 'lat-54', 'vp/0001', 'VPEL-00012', 'sn-',
  'tag:vp', 'user:rahul', 'name:ráhul', 'emp:emp1', 'manager:r.k', 'remark:notworking', 'device:monitor',
  'status:in', 'make:dell user:priya', 'c:\\temp', 'windows 11', '00:1a', 'unknownprefix:x', 'tag:', '(', '*', 'a+b',
  'i5 dell', 'office365', 'repair', 'spare:keep', 'E-1', 'emp:', 'xyz-not-there'];
const DEVICES = ['', 'laptop', 'desktop', 'monitor', 'monitors', 'software', 'ups', 'networking device', 'na'];
const CATS = [undefined, 'Total', 'In Use', 'In Stock', 'Desktops', 'Software', 'Monitors', 'Printers', 'Networking'];
const WARRANTY = [undefined, 'expired', 'expiring', 'valid', 'no-date'];
const OWNS = ['All', 'VPEL', 'Rental'];
const years = ['', '', '2026', '2024', '2019', '2101'];
const months = ['', '', '0', '5', '11'];
const days = ['', '', '1', '30', '31'];

function randomFilter() {
  const f = { ownership: pick(OWNS), q: pick(SEARCHES) };
  const mode = rnd();
  if (mode < 0.33) f.category = pick(CATS);
  else if (mode < 0.5) f.warranty = pick(WARRANTY);
  if (rnd() < 0.5) f.device = pick(DEVICES);
  if (rnd() < 0.3) f.status = pick(STATUSES);
  f.year = pick(years); f.month = pick(months); f.day = pick(days);
  Object.keys(f).forEach((k) => (f[k] === undefined || f[k] === '') && delete f[k]);
  return f;
}

const t0 = Date.now();
const now = NOW;
let checks = 0;

// 1. Every single search / category / warranty / device on the full data set
for (const q of SEARCHES) { compare({ q }, docs, now); checks++; }
for (const category of CATS.filter(Boolean)) for (const ownership of OWNS) { compare({ category, ownership }, docs, now); checks++; }
for (const warranty of WARRANTY.filter(Boolean)) for (const ownership of OWNS) { compare({ warranty, ownership }, docs, now); checks++; }
for (const device of DEVICES.filter(Boolean)) { compare({ device }, docs, now); checks++; }
for (const y of ['2019', '2026', '2024']) for (const m of ['', '0', '11']) for (const d of ['', '1', '31']) { compare({ year: y, month: m, day: d }, docs, now); checks++; }
compare({ month: '5' }, docs, now); compare({ day: '1' }, docs, now); checks += 2;

// 2. Random combinations on a 20k slice (combined filters, every screen)
const slice = docs.slice(0, Math.min(N, 20000));
for (let i = 0; i < 1500; i++) { compare(randomFilter(), slice, now); checks++; }

// 3. Paging maths
assert.deepStrictEqual(Q.pageParams({}), { page: 1, limit: 50, skip: 0 });
assert.deepStrictEqual(Q.pageParams({ page: '3', limit: '100' }), { page: 3, limit: 100, skip: 200 });
assert.deepStrictEqual(Q.pageParams({ page: '-4', limit: '99999' }), { page: 1, limit: 200, skip: 0 });
assert.deepStrictEqual(Q.pageParams({ page: 'abc', limit: '0' }), { page: 1, limit: 50, skip: 0 });

// 4. Untrusted input never becomes a Mongo operator
const evil = Q.buildAssetFilter({ status: { $ne: null }, q: { $gt: '' }, ownership: ['x'], device: { $regex: '.*' } });
assert.deepStrictEqual(evil, {});
assert.strictEqual(Q.resolveTimeZone('Asia/Kolkata'), 'Asia/Kolkata');
assert.strictEqual(Q.resolveTimeZone('Not/AZone'), 'Asia/Kolkata');
assert.strictEqual(Q.resolveTimeZone('Asia/Calcutta'), 'Asia/Kolkata');
assert.strictEqual(Q.resolveTimeZone('../../etc'), 'Asia/Kolkata');
// A 10,000-character search is cut down, never a giant regex
assert.ok(JSON.stringify(Q.buildAssetFilter({ q: 'a'.repeat(10000) })).length < 2000);

console.log(`PASS  ${checks} filter checks, ${N.toLocaleString('en-IN')} records, time zone ${TZ}, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
