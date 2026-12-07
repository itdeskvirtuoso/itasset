// Login History + Work History helpers. Every write here is best-effort: an audit problem
// is logged on the server but never breaks the user's actual request.
const LoginSession = require('../models/LoginSession');
const ActivityLog = require('../models/ActivityLog');

const ONLINE_MS = 3 * 60 * 1000;          // a tab that checked in within 3 minutes is "online"
const SESSION_MS = 24 * 60 * 60 * 1000;   // session tokens last 1 day (routes/auth.js)

function clientIp(req) {
  const ip = String((req && (req.ip || (req.socket && req.socket.remoteAddress))) || '');
  return ip.replace(/^::ffff:/, '');
}

// "Chrome on Windows", "Edge on Android", ...
function deviceFromUA(ua) {
  const s = String(ua || '');
  const browser = /Edg\//.test(s) ? 'Edge'
    : /OPR\/|Opera/.test(s) ? 'Opera'
      : /Firefox\//.test(s) ? 'Firefox'
        : /Chrome\//.test(s) ? 'Chrome'
          : /Safari\//.test(s) ? 'Safari' : 'Browser';
  const os = /Windows/.test(s) ? 'Windows'
    : /Android/.test(s) ? 'Android'
      : /iPhone|iPad|iPod/.test(s) ? 'iOS'
        : /Mac OS X|Macintosh/.test(s) ? 'macOS'
          : /Linux/.test(s) ? 'Linux' : 'Unknown OS';
  return `${browser} on ${os}`;
}

const reqMeta = (req) => {
  const userAgent = String((req && req.headers && req.headers['user-agent']) || '').slice(0, 300);
  return { ip: clientIp(req), userAgent, device: deviceFromUA(userAgent) };
};

async function startSession(req, user) {
  const doc = await LoginSession.create({
    kind: 'session', user: user._id || user.id, username: user.username, role: user.role,
    loginAt: new Date(), lastSeenAt: new Date(), ...reqMeta(req)
  });
  return String(doc._id);
}

async function recordFailedLogin(req, username, reason, user) {
  try {
    await LoginSession.create({
      kind: 'failed', user: user ? (user._id || user.id) : null,
      username: String(username || '').slice(0, 64), role: user ? user.role : '',
      loginAt: new Date(), lastSeenAt: new Date(), failReason: reason, ...reqMeta(req)
    });
  } catch (err) {
    console.error('[audit/failed-login]', err.message);
  }
}

// Ends a user's open sessions (password reset, block, delete); `exceptSid` keeps the caller's own
async function endSessions(userId, reason, exceptSid) {
  try {
    const filter = { user: userId, kind: 'session', logoutAt: null };
    if (exceptSid) filter._id = { $ne: exceptSid };
    await LoginSession.updateMany(filter, { $set: { logoutAt: new Date(), endReason: reason } });
  } catch (err) {
    console.error('[audit/end-sessions]', err.message);
  }
}

async function logActivity(req, action, target, details) {
  try {
    const u = (req && req.user) || {};
    await ActivityLog.create({
      at: new Date(), user: u.id || null, username: u.username || '', role: u.role || '',
      action, target: String(target || '').slice(0, 200), details: String(details || '').slice(0, 2000), ip: clientIp(req)
    });
  } catch (err) {
    console.error('[audit/activity]', err.message);
  }
}

// online | idle | closed | expired | logged_out | ended | failed
function sessionStatus(s, now = Date.now()) {
  if (s.kind === 'failed') return 'failed';
  if (s.logoutAt) return s.endReason === 'logout' ? 'logged_out' : 'ended';
  const seen = new Date(s.lastSeenAt).getTime();
  if (now - seen <= ONLINE_MS && now - new Date(s.loginAt).getTime() < SESSION_MS) return 'online';
  if (s.closedAt && new Date(s.closedAt).getTime() >= seen) return 'closed';
  if (now - new Date(s.loginAt).getTime() >= SESSION_MS) return 'expired';
  return 'idle';
}

// The same rules as one MongoDB filter, for the status dropdown
function statusClause(status, now = new Date()) {
  const onlineSince = new Date(now.getTime() - ONLINE_MS);
  const validSince = new Date(now.getTime() - SESSION_MS);
  const open = { kind: 'session', logoutAt: null };
  const closed = { closedAt: { $ne: null }, $expr: { $gte: ['$closedAt', '$lastSeenAt'] } };
  switch (status) {
    // A token is valid while (now - loginAt) < SESSION_MS, i.e. loginAt > validSince
    case 'online': return { ...open, lastSeenAt: { $gte: onlineSince }, loginAt: { $gt: validSince } };
    case 'closed': return { ...open, ...closed, $nor: [{ lastSeenAt: { $gte: onlineSince }, loginAt: { $gt: validSince } }] };
    case 'idle': return { ...open, lastSeenAt: { $lt: onlineSince }, loginAt: { $gt: validSince }, $nor: [closed] };
    case 'expired': return { ...open, loginAt: { $lte: validSince }, $nor: [closed] };
    case 'logged_out': return { kind: 'session', endReason: 'logout', logoutAt: { $ne: null } };
    case 'ended': return { kind: 'session', logoutAt: { $ne: null }, endReason: { $ne: 'logout' } };
    case 'failed': return { kind: 'failed' };
    default: return null;
  }
}

// ---------- Login History: keep 30 days ----------
// The TTL index in models/LoginSession.js deletes rows older than 30 days by itself.
// A database made with the old 180-day index keeps that index until it is changed, so this
// changes it in place (collMod), or re-creates it if the server refuses, and removes rows
// that are already older than 30 days. Runs at server start.
async function keepLoginHistoryDays(Model = LoginSession) {
  const days = Model.LOGIN_HISTORY_DAYS || 30;
  const seconds = days * 24 * 60 * 60;
  const coll = Model.collection;
  let indexes = [];
  try { indexes = await coll.indexes(); } catch (e) { /* collection not created yet */ }
  const ttl = indexes.find((i) => i.name === 'ttl_loginAt');
  if (ttl && ttl.expireAfterSeconds !== seconds) {
    try {
      await require('mongoose').connection.db.command({ collMod: coll.collectionName, index: { name: 'ttl_loginAt', expireAfterSeconds: seconds } });
    } catch (err) {
      await coll.dropIndex('ttl_loginAt');
      await coll.createIndex({ loginAt: 1 }, { expireAfterSeconds: seconds, name: 'ttl_loginAt' });
    }
    console.log(`✅ Login History now kept ${days} days.`);
  }
  await purgeOldLogins(Model, true);
}

let lastPurge = 0;
// Removes Login History older than 30 days at most once an hour (MongoDB's own TTL cleanup
// runs every minute; this is the safety net, e.g. on shared hosting)
async function purgeOldLogins(Model = LoginSession, force = false) {
  if (!force && Date.now() - lastPurge < 60 * 60 * 1000) return 0;
  lastPurge = Date.now();
  const days = Model.LOGIN_HISTORY_DAYS || 30;
  const r = await Model.deleteMany({ loginAt: { $lt: new Date(Date.now() - days * 24 * 60 * 60 * 1000) } });
  return r.deletedCount || 0;
}

// Sign-ins that can still be used right now (not logged out, token not expired). "Clear"
// keeps these so nobody - including the admin clearing - is signed out by it.
function stillSignedInClause(now = new Date()) {
  return { kind: 'session', logoutAt: null, loginAt: { $gt: new Date(now.getTime() - SESSION_MS) } };
}

module.exports = {
  ONLINE_MS, SESSION_MS, clientIp, deviceFromUA, startSession, recordFailedLogin,
  endSessions, logActivity, sessionStatus, statusClause,
  keepLoginHistoryDays, purgeOldLogins, stillSignedInClause
};
