/**
 * Delete ONLY the Software licences that are marked Rental — safely.
 * Software is VPEL only now (same rule as Networking Device), so a Rental software record
 * should not exist. Nothing else is touched: VPEL software and every other Rental asset stay.
 *
 *   node scripts/delete-rental-software.js          -> dry run: shows what would go, deletes nothing
 *   node scripts/delete-rental-software.js --yes    -> backup to backups/, delete, verify
 *
 * Run from the backend folder.
 */
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const Asset = require('../models/Asset');
const { DEVICE_TYPES } = require('../utils/assetQuery');

const YES = process.argv.includes('--yes');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Every spelling of Software ("Software", " softwares ", ...) - same as the app's Software card
const SOFTWARE_RE = new RegExp('^\\s*(?:' + DEVICE_TYPES['Software'].map(esc).join('|') + ')\\s*$', 'i');
// Same rule as the Rental tab: ownership = 'Rental'
const RENTAL_SOFTWARE = { ownership: 'Rental', deviceType: SOFTWARE_RE };
const OTHERS = { $nor: [RENTAL_SOFTWARE] };

(async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) { console.error('MONGODB_URI missing in backend/.env'); process.exit(1); }
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000 });
  console.log('Connected to database:', mongoose.connection.name);

  const [target, others] = await Promise.all([Asset.countDocuments(RENTAL_SOFTWARE), Asset.countDocuments(OTHERS)]);
  console.log(`Rental software: ${target} | Every other asset: ${others}`);

  if (target === 0) {
    console.log('\nNo Rental software records - nothing to delete. The Rental tab is already clean.');
    await mongoose.disconnect(); return;
  }
  const docs = await Asset.find(RENTAL_SOFTWARE).lean();
  docs.slice(0, 20).forEach((d) => console.log(`  - ${d.assetTagNumber || '(no tag)'} | ${d.model || d.make || ''} | ${d.serialNumber || ''}`));
  if (docs.length > 20) console.log(`  ... and ${docs.length - 20} more`);

  if (!YES) {
    console.log(`\nDRY RUN - nothing deleted. ${target} Rental software record(s) would be deleted; ${others} other assets stay.`);
    console.log('Run again with --yes to delete.');
    await mongoose.disconnect(); return;
  }

  // 1. Backup first
  if (docs.length !== target) throw new Error('Backup count mismatch - nothing deleted.');
  const dir = path.join(__dirname, '..', 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, `RentalSoftware-backup-${stamp}.json`);
  fs.writeFileSync(file, JSON.stringify(docs, null, 2));
  console.log(`Backup saved: ${file} (${docs.length} records)`);

  // 2. Delete only those exact records
  const r = await Asset.deleteMany({ _id: { $in: docs.map((d) => d._id) } });
  console.log(`Deleted ${r.deletedCount} Rental software record(s)`);

  // 3. Verify: none left, everything else unchanged
  const [left, othersAfter] = await Promise.all([Asset.countDocuments(RENTAL_SOFTWARE), Asset.countDocuments(OTHERS)]);
  console.log(`Rental software remaining: ${left} | Other assets now: ${othersAfter} (before: ${others})`);
  console.log(left === 0 && othersAfter === others
    ? '\nDONE - Rental software removed, every other asset untouched.'
    : '\nWARNING - counts do not match, check the backup file.');
  await mongoose.disconnect();
})().catch(async (e) => { console.error('ERROR:', e.message); try { await mongoose.disconnect(); } catch {} process.exit(1); });
