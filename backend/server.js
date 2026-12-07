const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const dotenv = require('dotenv');
const path = require('path');
const { getJwtSecret } = require('./utils/security');

// Load environment variables
dotenv.config();

const app = express();

// Secrets only come from the environment (backend/.env locally, Project Settings on Vercel)
const PORT = process.env.PORT || 5000;
const MONGODB_URI = process.env.MONGODB_URI;
if (!MONGODB_URI) console.error('❌ MONGODB_URI is not set. Add it to backend/.env or the Vercel environment variables.');
if (!getJwtSecret()) console.error('❌ JWT_SECRET is missing or shorter than 32 characters. Sign-in will be refused until it is set.');

// Middleware
app.disable('x-powered-by');
// One proxy in front (nginx on the Ubuntu server, Vercel's edge): req.ip is the real browser IP
// for Login History. Locally there is no proxy and the socket address is used as before.
app.set('trust proxy', 1);
// "simple" parsing keeps every query value a plain string: ?status[$ne]=x can't become a Mongo operator
app.set('query parser', 'simple');

// Same-origin requests need no CORS headers. Other origins must be listed in CORS_ORIGINS
// (comma separated); during local development any localhost port is allowed.
const allowedOrigins = (process.env.CORS_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean);
const isLocalOrigin = (origin) => /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
app.use(cors({
  origin(origin, callback) {
    const allowed = !origin || allowedOrigins.includes(origin) || (process.env.NODE_ENV !== 'production' && isLocalOrigin(origin));
    callback(null, allowed);
  }
}));
app.use(express.json({ limit: '1mb' }));

// SPEED / diagnosis: every API reply says how long the server itself took
// (DevTools > Network > a request > Timing shows it as "app"). If "app" is small but the
// request is slow, the time is lost on the network between the browser and the server;
// if "app" is large, the server is waiting on MongoDB (see /api/health -> dbPingMs).
app.use('/api', (req, res, next) => {
  const started = process.hrtime.bigint();
  const writeHead = res.writeHead;
  res.writeHead = function (...args) {
    if (!res.headersSent) {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      res.setHeader('Server-Timing', `app;dur=${ms.toFixed(1)}`);
    }
    return writeHead.apply(this, args);
  };
  next();
});
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

const Role = require('./models/Role');
const User = require('./models/User');

const LoginSession = require('./models/LoginSession');
const { keepLoginHistoryDays } = require('./utils/audit');

async function seedDefaults() {
  const roleCount = await Role.countDocuments();
  if (roleCount === 0) {
    await Role.insertMany([
      { name: 'Super Admin', permissions: ['*'] },
      { name: 'IT Dept', permissions: ['index.html'] }
    ]);
  }

  // One-time: the old "Employee" role is now called "IT Dept" (its users move with it).
  // Renaming it back or to anything else is done in Settings -> Roles -> edit.
  if (await Role.exists({ name: 'Employee' }) && !(await Role.exists({ name: 'IT Dept' }))) {
    await Role.updateOne({ name: 'Employee' }, { $set: { name: 'IT Dept' } });
    const moved = await User.updateMany({ role: 'Employee' }, { $set: { role: 'IT Dept' } });
    console.log(`✅ Role "Employee" renamed to "IT Dept" (${moved.modifiedCount || 0} users).`);
  }

  // Login History is kept 30 days: MongoDB deletes older rows by itself (TTL index).
  // An existing index from the old 180-day setting is changed in place.
  keepLoginHistoryDays(LoginSession).catch((err) => console.error('Login History 30-day cleanup:', err.message));

  // A first Super Admin is only created when the database has none and an initial password
  // is supplied through the environment. No password is ever written in the code.
  const initialPassword = process.env.ADMIN_INITIAL_PASSWORD || '';
  if (await User.exists({ role: 'Super Admin' })) return;
  if (initialPassword.length < 12) {
    console.warn('⚠️  No Super Admin exists. Set ADMIN_INITIAL_PASSWORD (12+ characters) to create the "admin" account.');
    return;
  }
  const bcrypt = require('bcryptjs');
  await User.create({
    username: 'admin',
    password: await bcrypt.hash(initialPassword, await bcrypt.genSalt(10)),
    role: 'Super Admin'
  });
  console.log('✅ Super Admin account "admin" seeded. Remove ADMIN_INITIAL_PASSWORD from the environment now.');
}

// One shared connection per server instance. On Vercel an instance can outlive a failed
// connect, so a failure clears the cached promise and the next request tries again.
let dbPromise = null;
function connectDB() {
  if (mongoose.connection.readyState === 1) return Promise.resolve();
  if (!dbPromise) {
    dbPromise = mongoose.connect(MONGODB_URI, { serverSelectionTimeoutMS: 8000 })
      .then(() => {
        console.log('✅ Connected to MongoDB successfully');
        // In the background: requests don't wait for these checks after every (cold) start
        seedDefaults().catch((err) => console.error('Error seeding data:', err));
      })
      .catch((err) => {
        dbPromise = null;
        throw err;
      });
  }
  return dbPromise;
}

if (MONGODB_URI) connectDB().catch((err) => console.error('❌ MongoDB connection error:', err.message));

// Basic health check endpoint (also reports the database state, without any secrets)
// dbPingMs = one round trip from this server to MongoDB Atlas. Every API request makes at
// least 2 of them (sign-in check + the data), so above ~100 ms the app feels slow: host the
// app in (or near) the same region as the Atlas cluster.
const startedAt = Date.now();
app.get('/api/health', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  let database = 'not-configured';
  let dbPingMs = null;
  let connectMs = null;
  if (MONGODB_URI) {
    try {
      const t0 = Date.now();
      await connectDB();
      connectMs = Date.now() - t0;
      const t1 = process.hrtime.bigint();
      await mongoose.connection.db.admin().ping();
      dbPingMs = Math.round(Number(process.hrtime.bigint() - t1) / 1e5) / 10;
      database = 'connected';
    } catch (err) {
      database = 'unreachable';
    }
  }
  res.json({
    status: 'ok',
    message: 'IT Asset Manager API is running',
    database,
    dbPingMs,
    connectMs,
    serverUptimeSec: Math.round((Date.now() - startedAt) / 1000),
    host: process.env.VERCEL ? `vercel ${process.env.VERCEL_REGION || ''}`.trim() : 'self-hosted'
  });
});

// Every other API route needs the database: wait for it instead of letting queries hang,
// and say clearly what is wrong when it can't be reached.
app.use('/api', async (req, res, next) => {
  if (!MONGODB_URI) {
    return res.status(503).json({ message: 'Database is not configured on the server (MONGODB_URI missing). Contact the administrator.' });
  }
  try {
    await connectDB();
    next();
  } catch (err) {
    console.error('❌ MongoDB connection error:', err.message);
    res.status(503).json({ message: 'Cannot reach the database right now. Please try again in a minute.' });
  }
});

// Routes
const authRoutes = require('./routes/auth');
const assetRoutes = require('./routes/assets');
const roleRoutes = require('./routes/roles');
const userRoutes = require('./routes/users');
const profileRoutes = require('./routes/profile');
const auditRoutes = require('./routes/audit');
const dataRoutes = require('./routes/data');
const notificationRoutes = require('./routes/notifications');

app.use('/api/auth', authRoutes);
app.use('/api/assets', assetRoutes);
app.use('/api/roles', roleRoutes);
app.use('/api/users', userRoutes);
app.use('/api/profile', profileRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/data', dataRoutes);
app.use('/api/notifications', notificationRoutes);

// Unknown API paths get a JSON 404 instead of the SPA's index.html
app.use('/api', (req, res) => {
  res.status(404).json({ message: 'API route not found' });
});

// ---- CLEAN ADDRESS BAR (security) ----
// The address bar only ever shows the site itself: http://localhost:5000/ or https://<domain>/.
// No auth.html, index.html or #page. "/" sends the dashboard when the browser has the
// itasset_app cookie (set by the page after a good sign-in, removed at logout), otherwise
// the home / sign-in page. The cookie only picks the page: every API call still needs a
// valid sign-in token, so a hand-made cookie shows an empty dashboard that sends you back.
const FRONTEND_DIR = path.join(__dirname, '../frontend');
const APP_COOKIE = 'itasset_app';
const hasAppCookie = (req) => (req.headers.cookie || '').split(';').some((c) => c.trim() === `${APP_COOKIE}=1`);
function sendPage(res, file) {
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Vary', 'Cookie');
  res.sendFile(path.join(FRONTEND_DIR, file));
}
app.get('/', (req, res) => sendPage(res, hasAppCookie(req) ? 'index.html' : 'auth.html'));
// A typed page name (/auth.html, /index.html, any .html) goes back to "/"
app.use((req, res, next) => {
  if ((req.method === 'GET' || req.method === 'HEAD') && /\.html?$/i.test(req.path)) return res.redirect(302, '/');
  next();
});

// Serve frontend static files (CSS, JS, images - never the pages: those come from "/" above).
// SPEED: the browser keeps CSS / JS / images / fonts for 7 days instead of asking the server
// again on every page load. The pages are always re-checked, and they load CSS / JS
// with ?v=NN, so a new deploy is picked up at once (bump ?v= when changing a CSS / JS file).
const STATIC_MAX_AGE = 7 * 24 * 60 * 60; // seconds
app.use(express.static(FRONTEND_DIR, {
  index: false,
  setHeaders(res, filePath) {
    if (/\.html?$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'no-cache');
    } else {
      res.setHeader('Cache-Control', `public, max-age=${STATIC_MAX_AGE}`);
    }
  }
}));

// Any other address: a missing file is a plain 404, every other path goes back to "/"
app.get('*', (req, res) => {
  if (path.extname(req.path)) return res.status(404).end();
  res.redirect(302, '/');
});

// Start Server
// On Vercel the platform imports this module and handles listening itself.
// Everywhere else - local development AND the self-hosted Ubuntu server - this
// process must bind the port, so NODE_ENV=production must not disable it.
if (!process.env.VERCEL) {
  const server = app.listen(PORT, () => {
    console.log(`\u{1F680} Server running on port ${PORT} (${process.env.NODE_ENV || 'development'})`);
  });

  server.on('error', (err) => {
    if (err.code !== 'EADDRINUSE') throw err;

    if (process.platform !== 'win32') {
      console.error(`\u274C Port ${PORT} is already in use. Check with: sudo ss -ltnp | grep ${PORT}`);
      process.exit(1);
    }

    console.log(`\u26A0\uFE0F  Port ${PORT} is in use. Killing the old process...`);
    const { execSync } = require('child_process');
    try {
      // Find and kill the process occupying the port (Windows)
      const result = execSync(`netstat -ano | findstr ":${PORT}" | findstr "LISTENING"`, { encoding: 'utf8' });
      const lines = result.trim().split('\n');
      const pids = new Set();
      for (const line of lines) {
        const parts = line.trim().split(/\s+/);
        const pid = parts[parts.length - 1];
        if (pid && pid !== String(process.pid)) pids.add(pid);
      }
      for (const pid of pids) {
        try {
          execSync(`taskkill /PID ${pid} /F`, { encoding: 'utf8' });
          console.log(`   \u2705 Killed old process (PID ${pid})`);
        } catch (e) { /* already dead */ }
      }
      // Wait a moment then retry
      setTimeout(() => {
        app.listen(PORT, () => {
          console.log(`\u{1F680} Server running on http://localhost:${PORT}`);
        });
      }, 1000);
    } catch (e) {
      console.error(`\u274C Could not free port ${PORT}. Please run: taskkill /IM node.exe /F`);
      process.exit(1);
    }
  });
}

module.exports = app;
