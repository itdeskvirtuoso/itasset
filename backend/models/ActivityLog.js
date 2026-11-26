const mongoose = require('mongoose');

// Who did what, when (Settings -> Work History). Written by utils/audit.js logActivity().
const ActivityLogSchema = new mongoose.Schema({
  at: { type: Date, default: Date.now },
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  username: { type: String, default: '' },
  role: { type: String, default: '' },
  action: { type: String, required: true },   // e.g. asset.update
  target: { type: String, default: '' },      // e.g. asset tag or username
  details: { type: String, default: '' },     // e.g. "Status: In Stock -> In Use"
  ip: { type: String, default: '' }
}, { timestamps: false });

ActivityLogSchema.index({ at: -1 });
ActivityLogSchema.index({ user: 1, at: -1 });
ActivityLogSchema.index({ action: 1, at: -1 });
ActivityLogSchema.index({ at: 1 }, { expireAfterSeconds: 365 * 24 * 60 * 60, name: 'ttl_at' });

module.exports = mongoose.model('ActivityLog', ActivityLogSchema);
