const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Role = require('../models/Role');
const { cleanPermissions, permList } = require('../utils/permissions');

const auth = require('../middleware/auth');
const { requireSuperAdmin } = require('../middleware/roleCheck');
const { getJwtSecret, toStr, sendError, passwordProblem } = require('../utils/security');
const LoginSession = require('../models/LoginSession');
const { startSession, recordFailedLogin, endSessions, logActivity } = require('../utils/audit');
const mongoose = require('mongoose');

const NEW_USER_TEMP_DAYS = 7;          // a new login's first password must be changed within 7 days
const CHANGE_TOKEN_MINUTES = 15;       // time to choose the new password after signing in with a temporary one

// Normal session token. `sid` = this sign-in's Login History record (logout ends it for real).
function signSession(user, secret, sid) {
  const payload = { user: { id: user.id, username: user.username, role: user.role } };
  if (sid) payload.sid = sid;
  return new Promise((resolve, reject) => {
    jwt.sign(payload, secret, { expiresIn: '1d', algorithm: 'HS256' }, (err, token) => (err ? reject(err) : resolve({ token, user: payload.user })));
  });
}

// Short token that can ONLY set the new password (it has no "user" field, so middleware/auth.js
// refuses it for every other API route)
function signChangeToken(user, secret) {
  return jwt.sign({ pwchange: user.id, purpose: 'set-new-password' }, secret, { expiresIn: `${CHANGE_TOKEN_MINUTES}m`, algorithm: 'HS256' });
}

// @route   POST /api/auth/register
// @desc    Register a new user (Only Super Admin)
// @access  Private (Super Admin only)
router.post('/register', auth, requireSuperAdmin, async (req, res) => {
  try {
    // Stored exactly as /login looks it up (trimmed + lowercase), so the new user can sign in
    const username = toStr(req.body.username).toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const role = toStr(req.body.role);

    if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
      return res.status(400).json({ message: 'Username must be 3–32 characters: letters, numbers, dot, dash or underscore.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ message: 'Password must be at least 6 characters.' });
    }
    // This first password is temporary: the user chooses their own at the first sign-in

    // The role must be Super Admin or one of the roles in Settings -> Roles
    if (role !== 'Super Admin' && !(await Role.exists({ name: role }))) {
      return res.status(400).json({ message: 'Invalid role selected.' });
    }
    // Optional: this user's own access instead of the role's (Super Admin always has everything)
    let permissions = [];
    const customAccess = role !== 'Super Admin' && req.body.customAccess === true;
    if (customAccess) {
      permissions = cleanPermissions(req.body.permissions);
      if (!permissions) return res.status(400).json({ message: 'Invalid permission list.' });
    }

    // Check if user exists
    if (await User.exists({ username })) {
      return res.status(400).json({ message: `The username "${username}" is already taken.` });
    }

    // Hash password
    const salt = await bcrypt.genSalt(10);
    const user = await User.create({
      username,
      password: await bcrypt.hash(password, salt),
      role,
      customAccess,
      permissions,
      mustChangePassword: true,
      tempPasswordExpiresAt: new Date(Date.now() + NEW_USER_TEMP_DAYS * 24 * 60 * 60 * 1000)
    });

    logActivity(req, 'user.create', user.username, `New ${user.role} login created (must set own password at first sign-in)`
      + (customAccess ? ` · Custom access: ${permList(permissions)}` : ''));
    res.status(201).json({
      user: { id: user.id, username: user.username, role: user.role },
      mustChangePassword: true,
      tempPasswordExpiresAt: user.tempPasswordExpiresAt
    });
  } catch (err) {
    sendError(res, err, 'auth/register');
  }
});

// @route   POST /api/auth/login
// @desc    Authenticate user & get token
// @access  Public
router.post('/login', async (req, res) => {
  try {
    const secret = getJwtSecret();
    if (!secret) {
      console.error('JWT_SECRET is missing or shorter than 32 characters.');
      return res.status(500).json({ message: 'Sign-in is not configured on the server. Contact the administrator.' });
    }

    // Usernames are stored trimmed + lowercase (models/User.js), so match the same way
    const username = toStr(req.body.username).toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password : '';

    if (!username || !password) {
      return res.status(400).json({ message: 'Please enter both username and password.' });
    }

    // Unknown user and wrong password get the same answer, so accounts can't be probed
    const user = await User.findOne({ username });
    const isMatch = user ? await bcrypt.compare(password, user.password) : false;
    if (!isMatch) {
      await recordFailedLogin(req, username, user ? 'Wrong password' : 'Unknown username', user);
      return res.status(400).json({ message: 'Invalid username or password.' });
    }

    if (user.isBlocked) {
      await recordFailedLogin(req, username, 'Account blocked', user);
      return res.status(403).json({ code: 'ACCOUNT_BLOCKED', message: 'Your account has been blocked by the administrator.' });
    }

    // Temporary password from the admin: no session yet - first choose a new password
    if (user.mustChangePassword) {
      if (!user.tempPasswordExpiresAt || user.tempPasswordExpiresAt.getTime() < Date.now()) {
        await recordFailedLogin(req, username, 'Temporary password expired', user);
        return res.status(403).json({
          code: 'TEMP_PASSWORD_EXPIRED',
          message: 'Your temporary password has expired. Ask the administrator for a new one.'
        });
      }
      return res.json({
        mustChangePassword: true,
        changeToken: signChangeToken(user, secret),
        username: user.username,
        changeWithinSec: CHANGE_TOKEN_MINUTES * 60
      });
    }

    res.json(await signSession(user, secret, await startSession(req, user)));
  } catch (err) {
    sendError(res, err, 'auth/login');
  }
});

// @route   POST /api/auth/set-new-password
// @desc    After signing in with a temporary password: choose the real one (then signed in)
// @access  Change token from /login
router.post('/set-new-password', async (req, res) => {
  try {
    const secret = getJwtSecret();
    if (!secret) return res.status(500).json({ message: 'Sign-in is not configured on the server. Contact the administrator.' });

    let payload;
    try {
      payload = jwt.verify(toStr(req.body.changeToken), secret, { algorithms: ['HS256'] });
    } catch (e) {
      return res.status(401).json({ code: 'CHANGE_EXPIRED', message: 'Time to set the new password ran out. Sign in again with the temporary password.' });
    }
    if (!payload || payload.purpose !== 'set-new-password' || !payload.pwchange) {
      return res.status(401).json({ code: 'CHANGE_EXPIRED', message: 'Sign in again with the temporary password.' });
    }

    const user = await User.findById(payload.pwchange);
    if (!user) return res.status(401).json({ code: 'CHANGE_EXPIRED', message: 'This account no longer exists.' });
    if (user.isBlocked) return res.status(403).json({ code: 'ACCOUNT_BLOCKED', message: 'Your account has been blocked by the administrator.' });
    // The token belongs to the CURRENT temporary password: a newer reset or an already
    // finished change makes it useless
    const changedAtSec = user.passwordChangedAt ? Math.floor(user.passwordChangedAt.getTime() / 1000) : 0;
    if (!user.mustChangePassword || (payload.iat && payload.iat < changedAtSec)) {
      return res.status(401).json({ code: 'CHANGE_EXPIRED', message: 'This password change link is no longer valid. Sign in again.' });
    }
    if (!user.tempPasswordExpiresAt || user.tempPasswordExpiresAt.getTime() < Date.now()) {
      return res.status(403).json({ code: 'TEMP_PASSWORD_EXPIRED', message: 'Your temporary password has expired. Ask the administrator for a new one.' });
    }

    const newPassword = typeof req.body.newPassword === 'string' ? req.body.newPassword : '';
    const problem = passwordProblem(newPassword, user.username);
    if (problem) return res.status(400).json({ message: problem });
    if (await bcrypt.compare(newPassword, user.password)) {
      return res.status(400).json({ message: 'Choose a new password - it cannot be the temporary password.' });
    }

    user.password = await bcrypt.hash(newPassword, await bcrypt.genSalt(10));
    user.mustChangePassword = false;
    user.tempPasswordExpiresAt = null;
    // One second back, so the session token issued right below (same second) still counts as newer
    user.passwordChangedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
    await user.save();

    // The sign-in completes here (the temporary password alone never opened a session)
    const sid = await startSession(req, user);
    logActivity({ ip: req.ip, socket: req.socket, user: { id: String(user._id), username: user.username, role: user.role } },
      'user.password_set', user.username, 'Set own password after signing in with a temporary password');
    res.json(await signSession(user, secret, sid));
  } catch (err) {
    sendError(res, err, 'auth/set-new-password');
  }
});

// @route   POST /api/auth/set-own-password   { newPassword }
// @desc    Super Admin sets their OWN password (new + confirm in the Settings pop-up).
//          This browser stays signed in with a fresh session; every other session of the account ends.
// @access  Private (Super Admin only)
router.post('/set-own-password', auth, requireSuperAdmin, async (req, res) => {
  try {
    const secret = getJwtSecret();
    const newPassword = typeof req.body.newPassword === 'string' ? req.body.newPassword : '';
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ message: 'User not found.' });
    const problem = passwordProblem(newPassword, user.username);
    if (problem) return res.status(400).json({ message: problem });
    if (await bcrypt.compare(newPassword, user.password)) {
      return res.status(400).json({ message: 'New password must be different from your current password.' });
    }

    user.password = await bcrypt.hash(newPassword, await bcrypt.genSalt(10));
    user.mustChangePassword = false;
    user.tempPasswordExpiresAt = null;
    user.passwordChangedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
    await user.save();

    await endSessions(user._id, 'password_changed', req.user.sid);
    logActivity(req, 'user.password_set', user.username, 'Super Admin changed own password; other sessions signed out');
    res.json({ message: 'Your password has been changed.', ...(await signSession(user, secret, req.user.sid)) });
  } catch (err) {
    sendError(res, err, 'auth/set-own-password');
  }
});

// @route   POST /api/auth/logout
// @desc    Ends this sign-in on the server (the token stops working at once)
// @access  Private
router.post('/logout', auth, async (req, res) => {
  try {
    if (req.user.sid) {
      await LoginSession.updateOne({ _id: req.user.sid, logoutAt: null }, { $set: { logoutAt: new Date(), endReason: 'logout' } });
    }
    res.json({ message: 'Signed out.' });
  } catch (err) {
    sendError(res, err, 'auth/logout');
  }
});

// @route   POST /api/auth/heartbeat   { page }
// @desc    Sent every minute by an open tab: keeps "Online" and "Working on <page>" live
// @access  Private
router.post('/heartbeat', auth, async (req, res) => {
  try {
    if (req.user.sid) {
      await LoginSession.updateOne(
        { _id: req.user.sid, logoutAt: null },
        { $set: { lastSeenAt: new Date(), lastPage: toStr(req.body.page).slice(0, 60), closedAt: null } }
      );
    }
    res.json({ ok: true, at: new Date() });
  } catch (err) {
    sendError(res, err, 'auth/heartbeat');
  }
});

// @route   POST /api/auth/tab-closed   { token }   (navigator.sendBeacon, no headers possible)
// @desc    A tab closed without Logout. If the page only reloaded, its next heartbeat clears this.
// @access  The session token in the body
router.post('/tab-closed', express.text({ type: '*/*', limit: '4kb' }), async (req, res) => {
  try {
    let token = '';
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      token = toStr(body.token);
    } catch (e) { token = ''; }
    const payload = token ? jwt.verify(token, getJwtSecret() || '', { algorithms: ['HS256'] }) : null;
    if (payload && payload.sid && mongoose.isValidObjectId(payload.sid)) {
      await LoginSession.updateOne({ _id: payload.sid, logoutAt: null }, { $set: { closedAt: new Date() } });
    }
  } catch (err) {
    // expired / invalid token: nothing to record
  }
  res.status(204).end();
});

// @route   GET /api/auth/me
// @desc    Re-check a saved session against the database (user still exists, not blocked)
// @access  Private
router.get('/me', auth, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('username role employeeId').lean();
    res.json({ user: { id: String(user._id), username: user.username, role: user.role, employeeId: user.employeeId || '' } });
  } catch (err) {
    sendError(res, err, 'auth/me');
  }
});

// @route   GET /api/auth/role-stats
// @desc    Get user counts grouped by role
// @access  Private (Super Admin only)
router.get('/role-stats', auth, requireSuperAdmin, async (req, res) => {
  try {
    const stats = await User.aggregate([{ $group: { _id: '$role', count: { $sum: 1 } } }]);
    res.json(stats);
  } catch (err) {
    sendError(res, err, 'auth/role-stats');
  }
});

module.exports = router;
