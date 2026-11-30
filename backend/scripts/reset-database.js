/**
 * Fresh start: delete ALL asset data and every login except the Super Admin(s),
 * and DROP the unused collections (allocations, returns, passwordresets = old OTP).
 *
 *   node scripts/reset-database.js          -> PREVIEW only: shows what would be deleted, deletes nothing
 *   node scripts/reset-database.js --yes    -> backup to backups/ , delete + drop, verify
 *
 * Deleted:  all Assets, every Employee login, Login History + Work History
 * Dropped:  allocations, returns, passwordresets collections (not used by the app)
 * Kept:     Super Admin login(s) with their passwords, Role permissions
 * Run from the backend folder.
 */
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');

const YES = process.argv.includes('--yes');
const KEEP = { role: 'Super Admin' };
const JUNK = ['allocations', 'returns', 'passwordresets'];          // whole collections to drop
const DEAD_PERMS = ['allocations.html', 'returns.html'];            // pages that no longer exist

(async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) { console.error('MONGODB_URI missing in backend/.env'); process.exit(1); }
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000 });
  const db = mongoose.connection.db;
  console.log('Connected to database:', mongoose.connection.name);

  const users = db.collection('users');
  // Never lock everyone out: there must be a Super Admin to keep
  const admins = await users.find(KEEP, { projection: { username: 1 } }).toArray();
  if (!admins.length) {
    console.error('\nSTOPPED - no Super Admin account found. Nothing deleted (you would be locked out).');
    await mongoose.disconnect(); process.exit(1);
  }

  const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
  // [label, collection name, filter]  - emptied, collection kept
  const clear = [
    ['Assets', 'assets', {}],
    ['Employee logins', 'users', { role: { $ne: 'Super Admin' } }],
    ['Login History', 'loginsessions', {}],
    ['Work History', 'activitylogs', {}]
  ].filter(([, name]) => existing.has(name));
  const drop = JUNK.filter((name) => existing.has(name));

  console.log('\nKEEP  Super Admin login(s):', admins.map((u) => u.username).join(', '));
  const gone = await users.find(clear.find((c) => c[1] === 'users')?.[2] || { _id: null }, { projection: { username: 1, role: 1 } }).toArray();
  console.log('DELETE logins:', gone.length ? gone.map((u) => `${u.username} (${u.role})`).join(', ') : 'none');
  const counts = {};
  for (const [label, name, filter] of clear) counts[label] = await db.collection(name).countDocuments(filter);
  for (const name of drop) counts[`DROP ${name}`] = await db.collection(name).countDocuments({});
  console.log('Counts:', counts);
  if (!drop.length) console.log('(allocations / returns / passwordresets are already gone)');

  if (!YES) {
    console.log('\nPREVIEW ONLY - nothing deleted. If this list is right, run:\n  node scripts/reset-database.js --yes');
    await mongoose.disconnect(); return;
  }

  // 1. Backup everything that will go (passwords stay hashed)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(__dirname, '..', 'backups', 'reset-' + stamp);
  fs.mkdirSync(dir, { recursive: true });
  const backup = async (file, name, filter, expected) => {
    const docs = await db.collection(name).find(filter).toArray();
    if (docs.length !== expected) throw new Error(`Backup count mismatch for ${name} - nothing deleted`);
    fs.writeFileSync(path.join(dir, file + '.json'), JSON.stringify(docs, null, 2));
  };
  for (const [label, name, filter] of clear) await backup(label.replace(/\s+/g, '-'), name, filter, counts[label]);
  for (const name of drop) await backup(name, name, {}, counts[`DROP ${name}`]);
  console.log('\nBackup saved in', dir);

  // 2. Delete, drop, and clean dead permission names out of roles / custom access
  for (const [label, name, filter] of clear) {
    const r = await db.collection(name).deleteMany(filter);
    console.log(`Deleted ${r.deletedCount} - ${label}`);
  }
  for (const name of drop) {
    await db.collection(name).drop();
    console.log(`Dropped collection - ${name}`);
  }
  if (existing.has('roles')) await db.collection('roles').updateMany({}, { $pull: { permissions: { $in: DEAD_PERMS } } });
  await users.updateMany({}, { $pull: { permissions: { $in: DEAD_PERMS } } });

  // 3. Verify
  let ok = true;
  for (const [label, name, filter] of clear) {
    const left = await db.collection(name).countDocuments(filter);
    if (left) { ok = false; console.log(`${label} remaining: ${left}`); }
  }
  const after = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
  for (const name of JUNK) if (after.has(name)) { ok = false; console.log(`Still there: ${name}`); }
  const kept = await users.countDocuments(KEEP);
  console.log(`Super Admin logins still there: ${kept}`);
  console.log(ok && kept === admins.length
    ? '\nDONE - verified: everything deleted, junk collections dropped, Super Admin kept.'
    : '\nWARNING - check the lines above!');
  await mongoose.disconnect();
})().catch(async (e) => { console.error('ERROR:', e.message); try { await mongoose.disconnect(); } catch (x) { /* ignore */ } process.exit(1); });
