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

module.exports = {
  ONLINE_MS, SESSION_MS, clientIp, deviceFromUA, startSession, recordFailedLogin,
  endSessions, logActivity, sessionStatus, statusClause
};
