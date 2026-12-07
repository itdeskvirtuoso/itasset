// CLEAR ALL DATA
//   GET  /api/data/summary                  how many rows each clear would remove (Super Admin)
//   POST /api/data/clear { scope, confirm: 'DELETE', ownership? }
//     scope 'assets'  - the asset register (all, or only VPEL / Rental). Super Admin, or a role /
//                       user with Clear Data access: All, VPEL or Rental (Settings -> Roles / Access)
//     scope 'logins'  - Login History (Super Admin). Sign-ins still in use are kept, so nobody
//                       is signed out by it
//     scope 'work'    - Work History (Super Admin)
//     scope 'all'     - all three above (Super Admin)
// Logins (users), roles and passwords are never touched here. Each clear is written to
// Work History. On a server with a writable disk (Ubuntu / local) the deleted assets are
// first saved to backend/backups/clear-<time>/Assets.json.
const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();
const auth = require('../middleware/auth');
const checkPermission = require('../middleware/roleCheck');
const Asset = require('../models/Asset');
const LoginSession = require('../models/LoginSession');
const ActivityLog = require('../models/ActivityLog');
const { toStr, sendError } = require('../utils/security');
const { logActivity, stillSignedInClause } = require('../utils/audit');

router.use(auth);

const SCOPES = ['assets', 'logins', 'work', 'all'];

// Same reading of ownership as the rest of the app: VPEL includes old rows without one
function ownershipScope(value) {
  const o = toStr(value);
  if (o === 'Rental') return { ownership: 'Rental' };
  if (o === 'VPEL') return { ownership: { $ne: 'Rental' } };
  return {};
}

function backupAssets(rows) {
  if (process.env.VERCEL || !rows.length) return '';
  try {
    const dir = path.join(__dirname, '..', 'backups', 'clear-' + new Date().toISOString().replace(/[:.]/g, '-'));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'Assets.json'), JSON.stringify(rows));
    return path.relative(path.join(__dirname, '..'), dir);
  } catch (err) {
    console.error('[data/backup]', err.message);
    return '';
  }
}

router.get('/summary', checkPermission.requireSuperAdmin, async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const now = new Date();
    const [assets, vpel, rental, logins, kept, work] = await Promise.all([
      Asset.countDocuments({}),
      Asset.countDocuments(ownershipScope('VPEL')),
      Asset.countDocuments(ownershipScope('Rental')),
      LoginSession.countDocuments({}),
      LoginSession.countDocuments(stillSignedInClause(now)),
      ActivityLog.countDocuments({})
    ]);
    res.json({ assets, vpel, rental, logins: logins - kept, loginsKept: kept, work });
  } catch (err) {
    sendError(res, err, 'data/summary');
  }
});

router.post('/clear', async (req, res, next) => {
  const scope = toStr(req.body.scope);
  if (!SCOPES.includes(scope)) return res.status(400).json({ message: 'Unknown clear option.' });
  if (toStr(req.body.confirm) !== 'DELETE') return res.status(400).json({ message: 'Type DELETE to confirm.' });
  // Only the asset register can be cleared by a non Super Admin, with the Clear Data access
  // for that part: All (clear_data), VPEL (clear_vpel) or Rental (clear_rental)
  if (scope === 'assets') {
    const own = toStr(req.body.ownership);
    if (own === 'VPEL') return checkPermission('clear_data', 'clear_vpel')(req, res, next);
    if (own === 'Rental') return checkPermission('clear_data', 'clear_rental')(req, res, next);
    return checkPermission('clear_data')(req, res, next);
  }
  return checkPermission.requireSuperAdmin(req, res, next);
}, async (req, res) => {
  try {
    const scope = toStr(req.body.scope);
    const now = new Date();
    const result = { assets: 0, logins: 0, work: 0, backup: '' };

    if (scope === 'assets' || scope === 'all') {
      const filter = scope === 'all' ? {} : ownershipScope(req.body.ownership);
      result.backup = backupAssets(await Asset.find(filter).lean());
      result.assets = (await Asset.deleteMany(filter)).deletedCount || 0;
    }
    if (scope === 'logins' || scope === 'all') {
      result.logins = (await LoginSession.deleteMany({ $nor: [stillSignedInClause(now)] })).deletedCount || 0;
    }
    if (scope === 'work' || scope === 'all') {
      result.work = (await ActivityLog.deleteMany({})).deletedCount || 0;
    }

    const own = toStr(req.body.ownership);
    const what = {
      assets: `Asset register cleared${scope === 'assets' && ['VPEL', 'Rental'].includes(own) ? ` (${own} only)` : ''}: ${result.assets} assets`,
      logins: `Login History cleared: ${result.logins} rows (current sign-ins kept)`,
      work: `Work History cleared: ${result.work} rows`,
      all: `All data cleared: ${result.assets} assets, ${result.logins} Login History rows, ${result.work} Work History rows`
    }[scope];
    // Written after the clear, so even a cleared Work History shows who cleared it
    await logActivity(req, 'data.clear', scope, what + (result.backup ? ` · backup: ${result.backup}` : ''));

    res.json({ ...result, message: what + '.' });
  } catch (err) {
    sendError(res, err, 'data/clear');
  }
});

module.exports = router;
