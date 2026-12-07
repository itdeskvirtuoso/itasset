// Top menu -> Notifications (Super Admin only)
//   GET    /api/notifications?filter=unread&page&limit   list, newest first, with "read" for this admin
//   GET    /api/notifications/count                      { unread, latest } for the menu badge
//   POST   /api/notifications/read   { ids: [...] } or { all: true }   mark as read for this admin
//   DELETE /api/notifications/:id                        remove one
//   DELETE /api/notifications                            clear all
const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const auth = require('../middleware/auth');
const { requireSuperAdmin } = require('../middleware/roleCheck');
const Notification = require('../models/Notification');
const { toStr, sendError } = require('../utils/security');
const { logActivity } = require('../utils/audit');

router.use(auth, requireSuperAdmin);

const me = (req) => new mongoose.Types.ObjectId(req.user.id);
const shape = (n, adminId) => ({
  _id: n._id, at: n.at, type: n.type, asset: n.asset, assetTag: n.assetTag, assetInfo: n.assetInfo,
  oldValue: n.oldValue, newValue: n.newValue, byUsername: n.byUsername, byRole: n.byRole,
  read: (n.readBy || []).some((id) => String(id) === String(adminId))
});

router.get('/count', async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const unreadFilter = { readBy: { $ne: me(req) } };
    const [unread, latest] = await Promise.all([
      Notification.countDocuments(unreadFilter),
      Notification.findOne(unreadFilter).sort({ at: -1, _id: -1 }).lean()
    ]);
    res.json({ unread, latest: latest ? shape(latest, req.user.id) : null });
  } catch (err) {
    sendError(res, err, 'notifications/count');
  }
});

router.get('/', async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const filter = toStr(req.query.filter) === 'unread' ? { readBy: { $ne: me(req) } } : {};
    const [total, unread, docs] = await Promise.all([
      Notification.countDocuments(filter),
      Notification.countDocuments({ readBy: { $ne: me(req) } }),
      Notification.find(filter).sort({ at: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean()
    ]);
    res.json({ items: docs.map((n) => shape(n, req.user.id)), total, unread, page, limit, pages: Math.max(Math.ceil(total / limit), 1) });
  } catch (err) {
    sendError(res, err, 'notifications/list');
  }
});

router.post('/read', async (req, res) => {
  try {
    const filter = req.body && req.body.all === true ? {}
      : { _id: { $in: (Array.isArray(req.body && req.body.ids) ? req.body.ids : []).filter((id) => mongoose.isValidObjectId(id)) } };
    if (!filter._id && req.body.all !== true) return res.status(400).json({ message: 'Nothing to mark.' });
    const r = await Notification.updateMany(filter, { $addToSet: { readBy: me(req) } });
    res.json({ updated: r.modifiedCount || 0 });
  } catch (err) {
    sendError(res, err, 'notifications/read');
  }
});

router.delete('/:id', async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid id.' });
    await Notification.deleteOne({ _id: req.params.id });
    res.json({ message: 'Removed' });
  } catch (err) {
    sendError(res, err, 'notifications/delete');
  }
});

router.delete('/', async (req, res) => {
  try {
    const r = await Notification.deleteMany({});
    logActivity(req, 'notifications.clear', '', `${r.deletedCount || 0} notifications cleared`);
    res.json({ deleted: r.deletedCount || 0, message: 'All notifications cleared.' });
  } catch (err) {
    sendError(res, err, 'notifications/clear');
  }
});

module.exports = router;
