const mongoose = require('mongoose');

// One sign-in (kind 'session') or one refused sign-in (kind 'failed'). Settings -> Login History.
// The browser sends a heartbeat every minute while a tab is open (lastSeenAt), a beacon when a
// tab closes (closedAt), and /logout ends the session (logoutAt). Status is worked out from
// these times (utils/audit.js sessionStatus).
const LoginSessionSchema = new mongoose.Schema({
  kind: { type: String, enum: ['session', 'failed'], default: 'session' },
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  username: { type: String, default: '' },
  role: { type: String, default: '' },
  loginAt: { type: Date, default: Date.now },
  lastSeenAt: { type: Date, default: Date.now },
  lastPage: { type: String, default: '' },
  closedAt: { type: Date, default: null },
  logoutAt: { type: Date, default: null },
  // logout | password_reset | password_changed | blocked | deleted
  endReason: { type: String, default: '' },
  failReason: { type: String, default: '' },
  ip: { type: String, default: '' },
  device: { type: String, default: '' },
  userAgent: { type: String, default: '' }
}, { timestamps: false });

LoginSessionSchema.index({ loginAt: -1 });
LoginSessionSchema.index({ user: 1, loginAt: -1 });
LoginSessionSchema.index({ lastSeenAt: -1 });
// Kept for 30 days, then MongoDB deletes the row by itself (server.js also changes an
// older 180-day index to 30 days and removes anything already older)
const LOGIN_HISTORY_DAYS = 30;
LoginSessionSchema.index({ loginAt: 1 }, { expireAfterSeconds: LOGIN_HISTORY_DAYS * 24 * 60 * 60, name: 'ttl_loginAt' });
LoginSessionSchema.statics.LOGIN_HISTORY_DAYS = LOGIN_HISTORY_DAYS;

module.exports = mongoose.model('LoginSession', LoginSessionSchema);
