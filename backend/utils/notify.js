// Admin notifications (top menu -> Notifications, Super Admin only).
// Best-effort like the audit log: a problem here never breaks the user's own save.
const Notification = require('../models/Notification');

const clean = (v) => String(v == null ? '' : v).trim();

// Someone who is not a Super Admin changed an asset's Remark -> one message for the admins
async function notifyRemarkChange(req, asset, oldRemark, newRemark) {
  try {
    const u = (req && req.user) || {};
    if (!asset || u.role === 'Super Admin') return;
    const before = clean(oldRemark);
    const after = clean(newRemark);
    if (before === after) return;
    await Notification.create({
      type: 'remark',
      asset: asset._id,
      assetTag: clean(asset.assetTagNumber),
      assetInfo: [asset.deviceType, asset.make, asset.ownership, asset.assignedToName ? `with ${asset.assignedToName}` : '']
        .map(clean).filter(Boolean).join(' · '),
      oldValue: before.slice(0, 1000),
      newValue: after.slice(0, 1000),
      byUser: u.id || null,
      byUsername: u.username || '',
      byRole: u.role || ''
    });
  } catch (err) {
    console.error('[notify/remark]', err.message);
  }
}

module.exports = { notifyRemarkChange };
