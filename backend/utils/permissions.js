// Page / action permissions. A user normally gets the permissions of their ROLE
// (Settings -> Roles). A Super Admin can instead give one user their OWN list
// ("Custom access"), e.g. two Employees with different access. Super Admin always has '*'.
// export_dashboard / export_reports = Export Excel from the Dashboard card pop-ups / Reports.
// edit_report = may change an asset's Remark in Reports (the admin gets a notification).
// Clear Data (database), from Reports: clear_data = all assets (VPEL + Rental, and either one
// alone), clear_vpel = only VPEL assets, clear_rental = only Rental assets.
const ASSIGNABLE_PERMISSIONS = [
  'index.html', 'assets.html', 'edit_asset', 'delete_asset',
  'warranty.html', 'reports.html', 'settings.html', 'clear_data', 'clear_vpel', 'clear_rental', 'edit_report',
  'export_dashboard', 'export_reports'
];

// Names shown in Work History
const PERMISSION_NAMES = {
  'index.html': 'Dashboard', 'assets.html': 'Asset Master (Add)', edit_asset: 'Edit Asset', delete_asset: 'Delete Asset',
  'warranty.html': 'Warranty Mgmt', 'reports.html': 'Reports', 'settings.html': 'Settings', clear_data: 'Clear Data (All)', clear_vpel: 'Clear Data (VPEL)', clear_rental: 'Clear Data (Rental)',
  edit_report: 'Edit Report (Remark)',
  export_dashboard: 'Export Excel (Dashboard)', export_reports: 'Export Excel / PDF (Reports)'
};
const permList = (list) => (list || []).map((p) => PERMISSION_NAMES[p] || p).join(', ');

// Role names: 2-32 characters, letters / numbers / space & . _ -  ("IT Dept", "HR & Admin")
const ROLE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 &._-]{1,31}$/;
function cleanRoleName(value) {
  const name = String(value == null ? '' : value).trim().replace(/\s+/g, ' ');
  return ROLE_NAME_RE.test(name) ? name : null;
}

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

module.exports = { ASSIGNABLE_PERMISSIONS, PERMISSION_NAMES, permList, cleanRoleName, cleanPermissions, effectivePermissions };
