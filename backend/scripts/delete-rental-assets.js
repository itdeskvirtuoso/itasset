/**
 * Delete ONLY the Rental assets from the database — safely. VPEL assets are not touched.
 * "Rental" means exactly what the app's Rental tab shows (ownership = 'Rental').
 *
 *   node scripts/delete-rental-assets.js          -> dry run: shows counts only, deletes nothing
 *   node scripts/delete-rental-assets.js --yes    -> backup to backups/, delete Rental assets, verify
 *
 * Optional: add --with-history to also delete the Allocations and Returns of those Rental asset tags.
 * Run from the backend folder.
 */
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const Asset = require('../models/Asset');
const Allocation = require('../models/Allocation');
const Return = require('../models/Return');

const YES = process.argv.includes('--yes');
const WITH_HISTORY = process.argv.includes('--with-history');
const RENTAL = { ownership: 'Rental' };            // same rule as the Rental tab
const NOT_RENTAL = { ownership: { $ne: 'Rental' } }; // the VPEL tab

(async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) { console.error('MONGODB_URI missing in backend/.env'); process.exit(1); }
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000 });
  console.log('Connected to database:', mongoose.connection.name);

  const [total, rental, vpel] = await Promise.all([
    Asset.countDocuments({}), Asset.countDocuments(RENTAL), Asset.countDocuments(NOT_RENTAL)
  ]);
  console.log(`Assets now -> Total: ${total} | Rental: ${rental} | VPEL: ${vpel}`);

  const tags = WITH_HISTORY ? await Asset.distinct('assetTagNumber', RENTAL) : [];
  let allocCount = 0, returnCount = 0;
  if (WITH_HISTORY) {
    [allocCount, returnCount] = await Promise.all([
      Allocation.countDocuments({ assetTagNumber: { $in: tags } }),
      Return.countDocuments({ assetTagNumber: { $in: tags } })
    ]);
    console.log(`History for those Rental tags -> Allocations: ${allocCount} | Returns: ${returnCount}`);
  }

  if (!YES) {
    console.log(`\nDRY RUN - nothing deleted. ${rental} Rental assets would be deleted; ${vpel} VPEL assets stay.`);
    console.log('Run again with --yes to delete.');
    await mongoose.disconnect(); return;
  }
  if (rental === 0) {
    console.log('\nNo Rental assets to delete.');
    await mongoose.disconnect(); return;
  }

  // 1. Backup first
  const dir = path.join(__dirname, '..', 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const save = (name, docs) => {
    const file = path.join(dir, `${name}-backup-${stamp}.json`);
    fs.writeFileSync(file, JSON.stringify(docs, null, 2));
    console.log(`Backup saved: ${file} (${docs.length} records)`);
  };
  const rentalDocs = await Asset.find(RENTAL).lean();
  if (rentalDocs.length !== rental) throw new Error('Backup count mismatch - nothing deleted.');
  save('RentalAssets', rentalDocs);
  if (WITH_HISTORY) {
    save('RentalAllocations', await Allocation.find({ assetTagNumber: { $in: tags } }).lean());
    save('RentalReturns', await Return.find({ assetTagNumber: { $in: tags } }).lean());
  }

  // 2. Delete only Rental
  const r = await Asset.deleteMany(RENTAL);
  console.log(`Deleted ${r.deletedCount} Rental assets`);
  if (WITH_HISTORY) {
    const a = await Allocation.deleteMany({ assetTagNumber: { $in: tags } });
    const b = await Return.deleteMany({ assetTagNumber: { $in: tags } });
    console.log(`Deleted ${a.deletedCount} allocations and ${b.deletedCount} returns`);
  }

  // 3. Verify: Rental = 0 and VPEL unchanged
  const [rentalLeft, vpelAfter] = await Promise.all([Asset.countDocuments(RENTAL), Asset.countDocuments(NOT_RENTAL)]);
  console.log(`Rental remaining: ${rentalLeft} | VPEL now: ${vpelAfter} (before: ${vpel})`);
  console.log(rentalLeft === 0 && vpelAfter === vpel
    ? '\nDONE - all Rental assets deleted, VPEL assets untouched.'
    : '\nWARNING - counts do not match, check the backup file.');
  await mongoose.disconnect();
})().catch(async (e) => { console.error('ERROR:', e.message); try { await mongoose.disconnect(); } catch {} process.exit(1); });
