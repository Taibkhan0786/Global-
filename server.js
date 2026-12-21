// server.js - Global Admire AI Sales Caller v3
// Boot: env check -> DB -> auth (secret + owner bootstrap) -> middleware -> routes -> Vapi webhook -> scheduler -> HTTP
require('dotenv').config();
const express = require('express');
const http = require('http');
const path = require('path');
const mongoose = require('mongoose');
const { securityHeaders, originCheck, rateLimit, errorHandler } = require('./middleware-security');
const auth = require('./auth');
const { router: apiRouter } = require('./routes');
const { router: trainRouter } = require('./train');
const P = require('./pipeline');
const { AuditLog } = require('./models');

const VERSION = '3.0.0';
const E = () => process.env;
const isTestMode = () => E().TEST_MODE === 'true';

// TEST_MODE me demo login khula hota hai - production me allowed nahi (jaan-boojh kar allow karo)
if (isTestMode() && E().NODE_ENV === 'production' && E().TEST_MODE_ALLOW_PRODUCTION !== 'true') {
  console.error('FATAL: TEST_MODE=true ke saath NODE_ENV=production nahi chalta (demo login khula hoga).');
  process.exit(1);
}

async function connectDb() {
  let uri = E().MONGODB_URI;
  if (!uri) {
    if (E().NODE_ENV === 'production') { console.error('FATAL: production me MONGODB_URI zaroori hai'); process.exit(1); }
    const { MongoMemoryServer } = require('mongodb-memory-server');
    const mem = await MongoMemoryServer.create();
    uri = mem.getUri();
    console.log('[db] MONGODB_URI nahi hai - in-memory MongoDB use ho raha hai (data restart par reset)');
  }
  mongoose.set('strictQuery', true);
  await mongoose.connect(uri);
  console.log('[db] connected:', uri.includes('mongodb-memory') ? 'in-memory' : uri.replace(/\/\/[^@]*@/, '//***@'));
}

async function main() {
  await connectDb();
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.use(express.json({ limit: '1mb' }));
  app.use(require('cookie-parser')());
  app.use(originCheck);
  // rate limits: login tight, auth normal, baaki API generous (API key / cron friendly). Env se tune ho sakta hai (tests ke liye).
  const rl = (k, d) => Number(E()[k]) || d;
  app.use('/api/auth/login', rateLimit({ windowMs: 60000, max: rl('LOGIN_RATE_LIMIT', 10), message: 'Login koshish bahut zyada - 1 minute baad try karo' }));
  app.use('/api/auth/2fa', rateLimit({ windowMs: 60000, max: rl('AUTH_RATE_LIMIT', 20), message: '2FA koshish bahut zyada - 1 minute baad try karo' }));
  app.use('/api/auth', rateLimit({ windowMs: 60000, max: rl('AUTH_RATE_LIMIT', 120) }));
  app.use('/api', rateLimit({ windowMs: 60000, max: rl('API_RATE_LIMIT', 900), skip: (req) => req.path.startsWith('/events') || !!req.headers['x-admin-key'] }));
  app.use('/webhook', rateLimit({ windowMs: 60000, max: 300 }));

  const authInit = await auth.init();
  app.use('/api/auth', auth.router);
  app.use('/api/train', trainRouter);
  app.use('/api', apiRouter);

  // Vapi end-of-call-report (server-to-server). Secret set ho toh header zaroori.
  app.post('/webhook/vapi', express.json({ limit: '4mb' }), async (req, res) => {
    if (!P.webhookAuthorized(req)) {
      await AuditLog.create({ actor: 'vapi', action: 'webhook_denied', detail: 'secret missing/mismatch', type: 'security' }).catch(() => {});
      return res.status(401).json({ error: 'unauthorized' });
    }
    try {
      const r = await P.handleVapiWebhook(req.body, { mode: 'live' });
      res.json(r);
    } catch (e) {
      console.error('[webhook]', e);
      res.status(500).json({ error: 'processing failed' });
    }
  });

  app.get('/health', (req, res) => res.json({ ok: true, version: VERSION, uptime: Math.round(process.uptime()), testMode: isTestMode(), db: mongoose.connection.readyState === 1 }));

  // static admin panel (single file) + SPA fallback
  app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', etag: true, maxAge: 0 }));
  app.get(/^\/(?!api\/|webhook\/|health$).*/, (req, res) => res.sendFile(path.join(__dirname, 'public/index.html')));
  app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));
  app.use('/webhook', (req, res) => res.status(404).json({ error: 'not_found' }));
  app.use(errorHandler);

  // scheduler: har minute ek tick (stale reaper + window check + calls + follow-ups)
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const r = await P.callNext();
      const f = await P.processFollowups();
      if (r.placed.length || f.queued) console.log(`[scheduler] calls ${r.placed.length}, follow-ups queued ${f.queued}`);
    } catch (e) { console.error('[scheduler]', e.message); } finally { running = false; }
  };
  const TICK_MS = Math.max(5000, Number(E().SCHEDULER_INTERVAL_MS) || 60000);
  const timer = setInterval(tick, TICK_MS);
  const bootTimer = setTimeout(tick, 1500);

  const server = http.createServer(app);
  const port = Number(E().PORT) || 3000;
  await new Promise((resolve) => server.listen(port, () => resolve()));
  console.log(`READY http://localhost:${port} (v${VERSION}${isTestMode() ? ' TEST_MODE' : ''}${authInit.needsSetup ? ' | SETUP PENDING - /api/auth/setup' : ''})`);

  const stop = () => {
    clearInterval(timer); clearTimeout(bootTimer);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  return { app, server };
}

main().catch((e) => { console.error('FATAL', e); process.exit(1); });
