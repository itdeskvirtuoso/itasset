/**
 * Delete ALL assets from the database — safely.
 *
 *   node scripts/delete-all-assets.js          -> dry run: only shows the count, deletes nothing
 *   node scripts/delete-all-assets.js --yes    -> backup to backups/ , delete all, verify 0 left
 *
 * Optional: add --with-history to also clear Allocations and Returns.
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

(async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) { console.error('MONGODB_URI missing in backend/.env'); process.exit(1); }
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000 });
  console.log('Connected to database:', mongoose.connection.name);

  const models = [Asset, ...(WITH_HISTORY ? [Allocation, Return] : [])];
  const counts = {};
  for (const M of models) counts[M.modelName] = await M.countDocuments();
  console.log('Documents found:', counts);

  if (!YES) {
    console.log('\nDRY RUN - nothing deleted. Run again with --yes to delete.');
    await mongoose.disconnect(); return;
  }

  // 1. Backup everything first
  const dir = path.join(__dirname, '..', 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  for (const M of models) {
    const docs = await M.find().lean();
    const file = path.join(dir, `${M.modelName}-backup-${stamp}.json`);
    fs.writeFileSync(file, JSON.stringify(docs, null, 2));
    if (docs.length !== counts[M.modelName]) throw new Error(`Backup count mismatch for ${M.modelName}`);
    console.log(`Backup saved: ${file} (${docs.length} records)`);
  }

  // 2. Delete
  for (const M of models) {
    const r = await M.deleteMany({});
    console.log(`Deleted ${r.deletedCount} from ${M.modelName}`);
  }

  // 3. Verify
  let ok = true;
  for (const M of models) {
    const left = await M.countDocuments();
    console.log(`${M.modelName} remaining: ${left}`);
    if (left !== 0) ok = false;
  }
  console.log(ok ? '\nDONE - all deleted, verified 0 remaining.' : '\nWARNING - some records remain!');
  await mongoose.disconnect();
})().catch(async (e) => { console.error('ERROR:', e.message); try { await mongoose.disconnect(); } catch {} process.exit(1); });
