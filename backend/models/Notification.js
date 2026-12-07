const mongoose = require('mongoose');

// Messages for the Super Admin(s): top menu -> Notifications.
// Written by utils/notify.js when someone who is not a Super Admin changes an asset's Remark.
// readBy = the Super Admins who have seen it, so each admin has their own unread count.
const NotificationSchema = new mongoose.Schema({
  at: { type: Date, default: Date.now },
  type: { type: String, default: 'remark' },           // remark
  asset: { type: mongoose.Schema.Types.ObjectId, ref: 'Asset', default: null },
  assetTag: { type: String, default: '' },
  assetInfo: { type: String, default: '' },             // e.g. "Laptop · Dell · VPEL"
  oldValue: { type: String, default: '' },
  newValue: { type: String, default: '' },
  byUser: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  byUsername: { type: String, default: '' },
  byRole: { type: String, default: '' },
  readBy: { type: [mongoose.Schema.Types.ObjectId], default: [] }
}, { timestamps: false });

NotificationSchema.index({ at: -1 });
NotificationSchema.index({ readBy: 1, at: -1 });
// Kept for 90 days
NotificationSchema.index({ at: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60, name: 'ttl_at' });

module.exports = mongoose.model('Notification', NotificationSchema);
