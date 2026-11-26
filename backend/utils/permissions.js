// Page / action permissions. A user normally gets the permissions of their ROLE
// (Settings -> Roles). A Super Admin can instead give one user their OWN list
// ("Custom access"), e.g. two Employees with different access. Super Admin always has '*'.
const ASSIGNABLE_PERMISSIONS = [
  'index.html', 'assets.html', 'edit_asset', 'delete_asset', 'allocations.html',
  'returns.html', 'warranty.html', 'reports.html', 'settings.html'
];

// Clean list from the client: only known permissions, no duplicates; Dashboard is always included
function cleanPermissions(list) {
  if (!Array.isArray(list) || !list.every((p) => typeof p === 'string' && ASSIGNABLE_PERMISSIONS.includes(p))) return null;
  return [...new Set(['index.html', ...list])];
}

// The permissions that apply to a signed-in user (req.user from middleware/auth.js)
async function effectivePermissions(user, Role) {
  if (!user) return [];
  if (user.role === 'Super Admin') return ['*'];
  if (user.customAccess) return Array.isArray(user.permissions) ? user.permissions : ['index.html'];
  const role = await Role.findOne({ name: user.role }).select('permissions').lean();
  return role ? role.permissions : [];
}

module.exports = { ASSIGNABLE_PERMISSIONS, cleanPermissions, effectivePermissions };
