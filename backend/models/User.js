const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
// Name removed
  username: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    lowercase: true
  },
  password: {
    type: String,
    required: true
  },
  role: {
    type: String,
    enum: ['Super Admin', 'Employee'],
    required: true
  },
  isBlocked: {
    type: Boolean,
    default: false
  },
  phone: {
    type: String,
    trim: true
  },
  employeeId: {
    type: String,
    trim: true
  },
  // Set whenever the password changes; sessions signed in before this moment stop working
  passwordChangedAt: {
    type: Date,
    default: null
  },
  // Temporary password set by a Super Admin: the user must choose a new password at the
  // next sign-in, before the temporary one expires (routes/auth.js /login, /set-new-password)
  mustChangePassword: {
    type: Boolean,
    default: false
  },
  tempPasswordExpiresAt: {
    type: Date,
    default: null
  },
  // Custom access: when true this user gets `permissions` below instead of their role's
  // (utils/permissions.js). Ignored for Super Admin, who always has full access.
  customAccess: {
    type: Boolean,
    default: false
  },
  permissions: {
    type: [String],
    default: []
  }
}, { timestamps: true });

module.exports = mongoose.model('User', userSchema);
