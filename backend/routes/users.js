const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const User = require('../models/User');
const Role = require('../models/Role');
const auth = require('../middleware/auth');
const { requireSuperAdmin } = require('../middleware/roleCheck');
const bcrypt = require('bcryptjs');
const { sendError, passwordProblem, generateTempPassword } = require('../utils/security');
const { cleanPermissions, permList } = require('../utils/permissions');
const { endSessions, logActivity } = require('../utils/audit');

const TEMP_PASSWORD_HOURS = 24; // a temporary password must be replaced within 24 hours

// Every user-management action is Super Admin only
router.use(auth, requireSuperAdmin);

// Refuses changes that would leave the system without an active Super Admin
async function protectsLastAdmin(target) {
  if (target.role !== 'Super Admin' || target.isBlocked) return false;
  const activeAdmins = await User.countDocuments({ role: 'Super Admin', isBlocked: { $ne: true } });
  return activeAdmins <= 1;
}

// @route   GET /api/users
// @desc    Get all registered users (excluding passwords)
// @access  Private (Super Admin only)
router.get('/', async (req, res) => {
  try {
    const users = await User.find().select('-password').sort({ createdAt: -1 }).lean();
    res.json(users);
  } catch (err) {
    sendError(res, err, 'users/list');
  }
});

// @route   DELETE /api/users/:id
// @desc    Delete a user
// @access  Private (Super Admin only)
router.delete('/:id', async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid user id.' });
    if (req.params.id === req.user.id) return res.status(400).json({ message: 'You cannot delete your own account.' });

    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    if (await protectsLastAdmin(user)) {
      return res.status(400).json({ message: 'This is the last active Super Admin and cannot be removed.' });
    }

    await User.deleteOne({ _id: user._id });
    await endSessions(user._id, 'deleted');
    logActivity(req, 'user.delete', user.username, `${user.role} login removed`);
    res.json({ message: 'User removed' });
  } catch (err) {
    sendError(res, err, 'users/delete');
  }
});

// @route   PUT /api/users/:id/block
// @desc    Set the block status of a user
// @access  Private (Super Admin only)
router.put('/:id/block', async (req, res) => {
  try {
    const { isBlocked } = req.body;
    if (typeof isBlocked !== 'boolean') return res.status(400).json({ message: 'isBlocked must be true or false.' });
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid user id.' });
    if (isBlocked && req.params.id === req.user.id) return res.status(400).json({ message: 'You cannot block your own account.' });

    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    if (isBlocked && await protectsLastAdmin(user)) {
      return res.status(400).json({ message: 'This is the last active Super Admin and cannot be blocked.' });
    }

    user.isBlocked = isBlocked;
    await user.save();
    if (isBlocked) await endSessions(user._id, 'blocked');
    logActivity(req, isBlocked ? 'user.block' : 'user.unblock', user.username, isBlocked ? 'Blocked - signed out everywhere' : 'Access restored');

    res.json({ _id: user._id, username: user.username, role: user.role, isBlocked: user.isBlocked });
  } catch (err) {
    sendError(res, err, 'users/block');
  }
});

// @route   PUT /api/users/:id/access   { customAccess, permissions }
// @desc    Give one user their own access instead of their role's (customAccess: true + list),
//          or put them back on the role's permissions (customAccess: false).
// @access  Private (Super Admin only)
router.put('/:id/access', async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid user id.' });
    const { customAccess } = req.body;
    if (typeof customAccess !== 'boolean') return res.status(400).json({ message: 'customAccess must be true or false.' });
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: 'User not found' });
    if (user.role === 'Super Admin') {
      return res.status(400).json({ message: 'A Super Admin always has full access.' });
    }
    if (customAccess) {
      const permissions = cleanPermissions(req.body.permissions);
      if (!permissions) return res.status(400).json({ message: 'Invalid permission list.' });
      user.customAccess = true;
      user.permissions = permissions;
    } else {
      user.customAccess = false;
      user.permissions = [];
    }
    await user.save();
    logActivity(req, 'user.access', user.username, user.customAccess
      ? `Custom access: ${permList(user.permissions)}`
      : `Back to ${user.role} role permissions`);
    res.json({ _id: user._id, username: user.username, customAccess: user.customAccess, permissions: user.permissions });
  } catch (err) {
    sendError(res, err, 'users/access');
  }
});

// @route   PUT /api/users/:id/role   { role }
// @desc    Move a user to another role (Super Admin or any role from Settings -> Roles)
// @access  Private (Super Admin only)
router.put('/:id/role', async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid user id.' });
    const role = typeof req.body.role === 'string' ? req.body.role.trim() : '';
    if (role !== 'Super Admin' && !(await Role.exists({ name: role }))) return res.status(400).json({ message: 'Invalid role selected.' });
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: 'User not found' });
    if (user.role === role) return res.json({ _id: user._id, username: user.username, role: user.role });
    if (req.params.id === req.user.id) return res.status(400).json({ message: 'You cannot change your own role.' });
    if (await protectsLastAdmin(user)) return res.status(400).json({ message: 'This is the last active Super Admin; its role cannot change.' });
    const before = user.role;
    user.role = role;
    if (role === 'Super Admin') { user.customAccess = false; user.permissions = []; }
    await user.save();
    logActivity(req, 'user.role', user.username, `Role: ${before} → ${role}`);
    res.json({ _id: user._id, username: user.username, role: user.role });
  } catch (err) {
    sendError(res, err, 'users/role');
  }
});

// @route   POST /api/users/:id/temp-password   { password? }
// @desc    Super Admin sets a temporary password for a user (auto-generated if none is given).
//          The admin hands it to the user; at the next sign-in the user must choose a new one
//          (routes/auth.js). Every current session of that user is signed out at once.
// @access  Private (Super Admin only)
router.post('/:id/temp-password', async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid user id.' });
    if (req.params.id === req.user.id) {
      return res.status(400).json({ message: 'For your own account use "Set My Password" (new + confirm).' });
    }
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: 'User not found' });

    const typed = typeof req.body.password === 'string' ? req.body.password.trim() : '';
    const tempPassword = typed || generateTempPassword();
    if (typed) {
      const problem = passwordProblem(typed, user.username);
      if (problem) return res.status(400).json({ message: problem.replace('Password', 'Temporary password') });
    }

    user.password = await bcrypt.hash(tempPassword, await bcrypt.genSalt(10));
    user.mustChangePassword = true;
    user.tempPasswordExpiresAt = new Date(Date.now() + TEMP_PASSWORD_HOURS * 60 * 60 * 1000);
    user.passwordChangedAt = new Date(); // signs out every session of this user
    await user.save();
    await endSessions(user._id, 'password_reset');
    logActivity(req, 'user.temp_password', user.username, `Temporary password set (${typed ? 'typed by admin' : 'auto-generated'}), valid ${TEMP_PASSWORD_HOURS} h; user signed out`);

    res.json({
      username: user.username,
      tempPassword, // shown once to the admin, never stored in plain text
      expiresAt: user.tempPasswordExpiresAt,
      message: `Temporary password set for "${user.username}". Valid ${TEMP_PASSWORD_HOURS} hours.`
    });
  } catch (err) {
    sendError(res, err, 'users/temp-password');
  }
});

module.exports = router;
