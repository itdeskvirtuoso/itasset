const express = require('express');
const router = express.Router();
const Role = require('../models/Role');
const User = require('../models/User');
const auth = require('../middleware/auth');
const { requireSuperAdmin } = require('../middleware/roleCheck');
const { toStr, sendError } = require('../utils/security');
const { ASSIGNABLE_PERMISSIONS, permList, cleanRoleName, effectivePermissions } = require('../utils/permissions');
const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Same name in any letter case ("it dept" = "IT Dept")
const sameName = (name) => ({ name: new RegExp('^' + escapeRe(name) + '$', 'i') });
const { logActivity } = require('../utils/audit');

// @route   GET /api/roles
// @desc    Super Admin: every role with its users. Others: only their own permissions
//          (their role's, or their Custom access), returned under their role name.
// @access  Private
router.get('/', auth, async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    if (req.user.role !== 'Super Admin') {
      const own = await Role.findOne({ name: req.user.role }).select('name').lean();
      if (!own) return res.json([]);
      return res.json([{ _id: own._id, name: own.name, permissions: await effectivePermissions(req.user, Role), customAccess: req.user.customAccess }]);
    }

    const [roles, users] = await Promise.all([
      Role.find().lean(),
      User.find({}, 'username role isBlocked customAccess permissions').lean()
    ]);

    res.json(roles.map((role) => {
      const assignedUsers = users
        .filter((u) => u.role === role.name)
        .map((u) => ({
          _id: u._id,
          username: u.username,
          isBlocked: !!u.isBlocked,
          customAccess: !!u.customAccess,
          permissions: u.permissions || []
        }));
      return {
        _id: role._id,
        name: role.name,
        permissions: role.permissions,
        userCount: assignedUsers.length,
        assignedUsers
      };
    }));
  } catch (err) {
    sendError(res, err, 'roles/list');
  }
});

// @route   POST /api/roles   { name, permissions }
// @desc    Add a new role (e.g. "IT Dept", "HR") with the pages / actions it may use
// @access  Private (Super Admin only)
router.post('/', auth, requireSuperAdmin, async (req, res) => {
  try {
    const name = cleanRoleName(req.body.name);
    if (!name) return res.status(400).json({ message: 'Role name: 2–32 characters (letters, numbers, space, & . _ -).' });
    if (/^super\s*admin$/i.test(name)) return res.status(400).json({ message: '"Super Admin" already exists and always has full access.' });
    const permissions = Array.isArray(req.body.permissions) ? req.body.permissions : [];
    if (!permissions.every((p) => ASSIGNABLE_PERMISSIONS.includes(p))) return res.status(400).json({ message: 'Invalid permission list.' });
    if (await Role.exists(sameName(name))) return res.status(400).json({ message: `A role named "${name}" already exists.` });

    const role = await Role.create({ name, permissions: [...new Set(['index.html', ...permissions])] });
    logActivity(req, 'role.create', role.name, `New role · ${permList(role.permissions)}`);
    res.status(201).json(role);
  } catch (err) {
    sendError(res, err, 'roles/create');
  }
});

// @route   PUT /api/roles/:name   { permissions?, newName? }
// @desc    Change a role's permissions and / or rename it (its users move with it)
// @access  Private (Super Admin only)
router.put('/:name', auth, requireSuperAdmin, async (req, res) => {
  try {
    const name = toStr(req.params.name);
    const { permissions } = req.body;

    if (name === 'Super Admin') {
      return res.status(400).json({ message: 'Super Admin always has full access and cannot be edited.' });
    }
    if (permissions !== undefined && (!Array.isArray(permissions) || !permissions.every((p) => ASSIGNABLE_PERMISSIONS.includes(p)))) {
      return res.status(400).json({ message: 'Invalid permission list.' });
    }

    const role = await Role.findOne({ name });
    if (!role) {
      return res.status(404).json({ message: 'Role not found' });
    }

    const notes = [];
    if (req.body.newName !== undefined && toStr(req.body.newName).trim() !== role.name) {
      const newName = cleanRoleName(req.body.newName);
      if (!newName) return res.status(400).json({ message: 'Role name: 2–32 characters (letters, numbers, space, & . _ -).' });
      if (/^super\s*admin$/i.test(newName)) return res.status(400).json({ message: 'That name is reserved.' });
      const clash = await Role.findOne(sameName(newName)).select('_id').lean();
      if (clash && String(clash._id) !== String(role._id)) return res.status(400).json({ message: `A role named "${newName}" already exists.` });
      const oldName = role.name;
      role.name = newName;
      await role.save();
      const moved = await User.updateMany({ role: oldName }, { $set: { role: newName } });
      notes.push(`Renamed "${oldName}" → "${newName}" (${moved.modifiedCount || 0} users moved)`);
    }

    if (permissions !== undefined) {
      const before = role.permissions.slice();
      role.permissions = [...new Set(permissions)];
      await role.save();
      const added = role.permissions.filter((p) => !before.includes(p));
      const removed = before.filter((p) => !role.permissions.includes(p));
      if (added.length) notes.push(`Allowed: ${permList(added)}`);
      if (removed.length) notes.push(`Removed: ${permList(removed)}`);
    }
    logActivity(req, 'role.update', role.name, notes.join(' | ') || 'No change');

    res.json(role);
  } catch (err) {
    sendError(res, err, 'roles/update');
  }
});

// @route   DELETE /api/roles/:name
// @desc    Remove a role that no user has any more
// @access  Private (Super Admin only)
router.delete('/:name', auth, requireSuperAdmin, async (req, res) => {
  try {
    const name = toStr(req.params.name);
    if (name === 'Super Admin') return res.status(400).json({ message: 'Super Admin cannot be removed.' });
    const role = await Role.findOne({ name });
    if (!role) return res.status(404).json({ message: 'Role not found' });
    const users = await User.countDocuments({ role: name });
    if (users) return res.status(400).json({ message: `${users} user(s) still have the "${name}" role. Move or remove them first.` });
    await Role.deleteOne({ _id: role._id });
    logActivity(req, 'role.delete', name, 'Role removed');
    res.json({ message: `Role "${name}" removed.` });
  } catch (err) {
    sendError(res, err, 'roles/delete');
  }
});

module.exports = router;
