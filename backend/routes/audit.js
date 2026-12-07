// Settings -> Login History and Work History (Super Admin only)
//   GET /api/audit/logins/stats?since=ISO       cards: online now, sign-ins / users today, failed today
//   GET /api/audit/logins?q&user&status&from&to&page&limit
//   GET /api/audit/activity?q&user&action&from&to&page&limit
const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const auth = require('../middleware/auth');
const { requireSuperAdmin } = require('../middleware/roleCheck');
const LoginSession = require('../models/LoginSession');
const ActivityLog = require('../models/ActivityLog');
const { toStr, sendError } = require('../utils/security');
const { escapeRegex } = require('../utils/assetQuery');
const { sessionStatus, statusClause, purgeOldLogins, ONLINE_MS, SESSION_MS } = require('../utils/audit');

router.use(auth, requireSuperAdmin);

const MAX_LIMIT = 500; // CSV export asks for up to 500 rows per page

function pageOf(query) {
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), MAX_LIMIT);
  const page = Math.max(parseInt(query.page, 10) || 1, 1);
  return { limit, page, skip: (page - 1) * limit };
}

// from / to are the browser's own start and end of the chosen days (ISO), so time zones line up
function dateRange(field, query) {
  const out = {};
  const from = new Date(toStr(query.from));
  const to = new Date(toStr(query.to));
  if (!isNaN(from)) out.$gte = from;
  if (!isNaN(to)) out.$lte = to;
  return Object.keys(out).length ? { [field]: out } : null;
}

function searchClause(q, fields) {
  const text = toStr(q).slice(0, 100);
  if (!text) return null;
  const re = new RegExp(escapeRegex(text), 'i');
  return { $or: fields.map((f) => ({ [f]: re })) };
}

const and = (parts) => {
  const list = parts.filter(Boolean);
  return list.length ? { $and: list } : {};
};

// ---------- Login History ----------
router.get('/logins/stats', async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const now = new Date();
    let since = new Date(toStr(req.query.since));
    if (isNaN(since) || now - since > 2 * 24 * 60 * 60 * 1000) since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const [online, signIns, usersToday, failed] = await Promise.all([
      LoginSession.distinct('user', statusClause('online', now)),
      LoginSession.countDocuments({ kind: 'session', loginAt: { $gte: since } }),
      LoginSession.distinct('user', { kind: 'session', loginAt: { $gte: since } }),
      LoginSession.countDocuments({ kind: 'failed', loginAt: { $gte: since } })
    ]);
    res.json({ onlineUsers: online.length, signInsToday: signIns, usersToday: usersToday.length, failedToday: failed, generatedAt: now });
  } catch (err) {
    sendError(res, err, 'audit/login-stats');
  }
});

router.get('/logins', async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    await purgeOldLogins().catch(() => 0); // older than 30 days: gone
    const now = new Date();
    const { limit, page, skip } = pageOf(req.query);
    const user = toStr(req.query.user);
    const filter = and([
      user && mongoose.isValidObjectId(user) ? { user } : null,
      statusClause(toStr(req.query.status), now),
      dateRange('loginAt', req.query),
      searchClause(req.query.q, ['username', 'ip', 'device', 'failReason', 'lastPage', 'role'])
    ]);
    const [total, docs] = await Promise.all([
      LoginSession.countDocuments(filter),
      LoginSession.find(filter).sort({ loginAt: -1, _id: -1 }).skip(skip).limit(limit).lean()
    ]);
    const items = docs.map((d) => {
      const status = sessionStatus(d, now.getTime());
      const end = d.logoutAt || (status === 'closed' ? d.closedAt : null)
        || (status === 'expired' ? new Date(new Date(d.loginAt).getTime() + SESSION_MS) : null);
      const until = end || d.lastSeenAt;
      return {
        _id: d._id, kind: d.kind, status, user: d.user, username: d.username, role: d.role,
        loginAt: d.loginAt, lastSeenAt: d.lastSeenAt, endAt: end, endReason: d.endReason,
        lastPage: d.lastPage, failReason: d.failReason, ip: d.ip, device: d.device,
        durationMs: d.kind === 'failed' ? null : Math.max(new Date(until).getTime() - new Date(d.loginAt).getTime(), 0)
      };
    });
    res.json({ items, total, page, limit, pages: Math.max(Math.ceil(total / limit), 1), onlineWithinSec: ONLINE_MS / 1000, generatedAt: now });
  } catch (err) {
    sendError(res, err, 'audit/logins');
  }
});

// ---------- Work History ----------
router.get('/activity', async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const { limit, page, skip } = pageOf(req.query);
    const user = toStr(req.query.user);
    const action = toStr(req.query.action);
    const filter = and([
      user && mongoose.isValidObjectId(user) ? { user } : null,
      action ? (action.endsWith('.*') ? { action: new RegExp('^' + escapeRegex(action.slice(0, -1))) } : { action }) : null,
      dateRange('at', req.query),
      searchClause(req.query.q, ['username', 'target', 'details', 'ip', 'action'])
    ]);
    const [total, items] = await Promise.all([
      ActivityLog.countDocuments(filter),
      ActivityLog.find(filter).sort({ at: -1, _id: -1 }).skip(skip).limit(limit).lean()
    ]);
    res.json({ items, total, page, limit, pages: Math.max(Math.ceil(total / limit), 1), generatedAt: new Date() });
  } catch (err) {
    sendError(res, err, 'audit/activity');
  }
});

module.exports = router;
