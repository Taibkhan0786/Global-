// server.js - Global Admire AI Sales Caller (upgraded)
// Modules: models.js, auth.js (Google OAuth + TOTP 2FA), train.js (Train Agent), pipeline.js (lead+call)
require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const cron = require('node-cron');
const cookieParser = require('cookie-parser');
const helmet = require('./middleware-security');
const { rateLimiter } = require('./middleware-security');
const { Lead, CallLog, AuditLog, AgentConfig } = require('./models');
const { router: authRouter, requireAuth, requireOwner, logAudit } = require('./auth');
const { router: trainRouter } = require('./train');
const { findLeads, placeCall, callNext, processFollowups, handleVapiWebhook, normPhone, getAgentConfig } = require('./pipeline');

const {
  PORT = 4000, MONGO_URI, ADMIN_KEY, NODE_ENV,
} = process.env;

/* ---------------- MongoDB connect (auto fallback to in-memory) ---------------- */
async function connectDB() {
  const uri = MONGO_URI && !MONGO_URI.includes('CHANGE_ME')
    ? MONGO_URI
    : null;
  if (uri) {
    try {
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 4000 });
      console.log('✅ MongoDB connected (external)');
      return;
    } catch (e) {
      console.warn('⚠️ external Mongo nahi mila, in-memory fallback:', e.message);
    }
  }
  // Dev/test fallback: in-memory mongo (data restart par jaata hai)
  const { MongoMemoryServer } = require('mongodb-memory-server');
  const mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  console.log('✅ MongoDB (in-memory) started for dev/test at', mongod.getUri());
  // TEST_MODE ke saath: dev-test admin seed karo taaki login ke bina bhi panel test ho sake
  if (process.env.TEST_MODE === 'true') {
    const { Admin } = require('./models');
    await Admin.findOneAndUpdate({ googleId: 'test-google-id' }, {
      googleId: 'test-google-id', email: 'test@globaladmire.in', name: 'Test Admin', role: 'owner',
    }, { upsert: true });
    console.log('🧪 TEST_MODE: test admin seeded (test@globaladmire.in)');
  }
}

/* ---------------- App ---------------- */
const app = express();
app.set('trust proxy', 1);
app.use(helmet);           // security headers + basic hardening
app.use(rateLimiter());    // rate limiting (2FA endpoints par strict)
app.use(express.json({ limit: '12mb' }));
app.use(cookieParser());

/* ---------- Vapi webhook (public, Vapi se aata hai) ---------- */
app.post('/webhook/vapi', async (req, res) => {
  res.sendStatus(200);
  try { await handleVapiWebhook(req.body); } catch (e) { console.error('webhook', e); }
});

/* ---------- Auth routes (Google OAuth + 2FA) ---------- */
app.use(authRouter);

/* ---------- Train agent routes ---------- */
app.use(trainRouter);

/* ---------- Legacy API-key routes (backward compat / integration testing) ---------- */
const apiKeyAuth = (req, res, next) =>
  (ADMIN_KEY && req.headers['x-admin-key'] === ADMIN_KEY) ? next() : res.status(401).json({ error: 'unauthorized' });

app.post('/api/find-leads', apiKeyAuth, async (req, res) => {
  try { res.json(await findLeads(req.body)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

/* ---------- Session-protected APIs ---------- */
app.post('/api/find-leads', requireAuth, async (req, res) => {
  try { res.json(await findLeads(req.body)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/leads', requireAuth, async (req, res) => {
  const q = req.query.status ? { status: req.query.status } : {};
  const limit = Math.min(parseInt(req.query.limit || '200', 10), 500);
  res.json(await Lead.find(q).sort({ updatedAt: -1 }).limit(limit).select('-transcript'));
});

app.get('/api/leads/:id', requireAuth, async (req, res) => {
  const lead = await Lead.findById(req.params.id);
  if (!lead) return res.status(404).json({ error: 'not found' });
  res.json(lead);
});

app.post('/api/call-now/:id', requireAuth, async (req, res) => {
  const lead = await Lead.findById(req.params.id);
  if (!lead) return res.status(404).json({ error: 'not found' });
  try {
    lead.callId = await placeCall(lead);
    lead.status = 'calling'; lead.calledAt = new Date(); lead.attempts++;
    await lead.save();
    logAudit(req.user.email, 'call_now', `${lead.name} (${lead.phone})`, req.ip);
    res.json({ ok: true, callId: lead.callId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/lead/status', requireAuth, async (req, res) => {
  const { id, status } = req.body || {};
  const valid = ['new', 'calling', 'called', 'interested', 'not_interested', 'callback', 'dnc', 'failed', 'no_answer'];
  if (!id || !valid.includes(status)) return res.status(400).json({ error: 'bad' });
  const lead = await Lead.findByIdAndUpdate(id, { status }, { new: true });
  if (!lead) return res.status(404).json({ error: 'not found' });
  logAudit(req.user.email, 'lead_status', `${lead.name} -> ${status}`, req.ip);
  res.json({ ok: true });
});

app.get('/api/stats', requireAuth, async (req, res) => {
  const rows = await Lead.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]);
  const byStatus = Object.fromEntries(rows.map(r => [r._id, r.n]));
  const calls = await CallLog.countDocuments();
  const interested = await Lead.countDocuments({ status: 'interested' });
  const total = Object.values(byStatus).reduce((a, b) => a + b, 0);
  const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
  const todayCalls = await CallLog.countDocuments({ createdAt: { $gte: todayStart } });
  res.json({ byStatus, total, calls, interested, todayCalls });
});

app.post('/api/dnc', requireAuth, async (req, res) => {
  const n = normPhone(req.body.phone);
  if (!n) return res.status(400).json({ error: 'bad_phone' });
  await Lead.updateMany({ phone: n }, { status: 'dnc' });
  logAudit(req.user.email, 'dnc_add', n, req.ip);
  res.json({ ok: true });
});

app.get('/api/calls', requireAuth, async (req, res) => {
  res.json(await CallLog.find().sort({ createdAt: -1 }).limit(100).select('-transcript'));
});

app.get('/api/calls/:id/transcript', requireAuth, async (req, res) => {
  const c = await CallLog.findById(req.params.id).select('transcript summary');
  if (!c) return res.status(404).json({ error: 'not found' });
  res.json(c);
});

app.get('/api/audit', requireAuth, requireOwner, async (req, res) => {
  res.json(await AuditLog.find().sort({ at: -1 }).limit(100));
});

/* ---------- Agent knowledge endpoint (built-in base) ---------- */
app.get('/api/agent/knowledge', requireAuth, async (req, res) => {
  const K = require('./agent-knowledge');
  res.json({ company: K.COMPANY, services: K.SERVICES, packages: K.PACKAGES, callFlow: K.CALL_FLOW, objections: K.OBJECTIONS, followupRules: K.FOLLOWUP_RULES });
});

/* ---------- Test mode: simulated pipeline (API keys ke bina) ---------- */
const TEST_MODE = process.env.TEST_MODE === 'true';
if (TEST_MODE) {
  // Fake findLeads: Google Places ki jagah sample leads generate karo
  app.post('/api/test/find-leads', requireAuth, async (req, res) => {
    const { category, city } = req.body || {};
    const samples = ['Sharma Electricals', 'Gupta General Store', 'Rajesh Kirtane Medical', 'New Style Salon', 'Tasty Bites Cafe'];
    let saved = 0;
    for (let i = 0; i < samples.length; i++) {
      await Lead.updateOne({ placeId: `test-${i}-${category}` }, {
        $setOnInsert: { placeId: `test-${i}-${category}`, name: samples[i], phone: `+9198${String(760000000 + i * 111111).slice(0, 9)}`, address: `Test ${city}`, category: category || 'shop', city: city || 'Test City', rating: 4.2, reviews: 20 + i * 5, hasWebsite: false }
      }, { upsert: true });
      saved++;
    }
    res.json({ ok: true, saved, query: (category || 'shop') + ' in ' + (city || 'Test City') });
  });

  // Fake webhook simulate: call end report jaisa event generate karo
  app.post('/api/test/simulate-call/:id', requireAuth, async (req, res) => {
    const lead = await Lead.findById(req.params.id);
    if (!lead) return res.status(404).json({ error: 'not found' });
    const outcome = req.body.outcome || 'interested';
    const fakeReport = { message: { type: 'end-of-call-report', call: { id: `test-${Date.now()}` }, endedReason: 'customer-ended-call', durationSeconds: 180, transcript: 'Simulated call transcript', analysis: { summary: 'Test call - interested tha', structuredData: { outcome, callback_time: req.body.callback_time, whatsapp_number: req.body.whatsapp, services_wanted: req.body.services || ['Google Ads'], notes: 'test' } } } };
    const r = await handleVapiWebhook(fakeReport, lead._id);
    lead.callId = fakeReport.message.call.id; await lead.save();
    res.json({ ok: true, result: r });
  });

  // Prompt preview: system prompt dekh lo (bina Vapi ke)
  app.get('/api/test/prompt/:id', requireAuth, async (req, res) => {
    const lead = await Lead.findById(req.params.id);
    if (!lead) return res.status(404).json({ error: 'not found' });
    const { buildSystemPrompt } = require('./pipeline');
    res.json({ prompt: await buildSystemPrompt(lead) });
  });

  // 2FA test hook: admin ke liye 2FA directly enable karo (TEST_MODE only)
  app.post('/api/test/2fa/secret', requireAuth, async (req, res) => {
    const { Admin } = require('./models');
    const totp = require('./totp');
    const jwtLib = require('jsonwebtoken');
    const admin = await Admin.findOne({ googleId: req.user.sub });
    if (!admin) return res.status(404).json({ error: 'no_admin' });
    const secret = await totp.generateSecret();
    const tmpToken = jwtLib.sign({ setupSecret: secret, sub: admin.googleId }, process.env.JWT_SECRET || 'change-me-jwt-secret-long-random', { expiresIn: '10m' });
    // direct enable bhi kar do (test flow)
    await Admin.updateOne({ googleId: admin.googleId }, { twofaEnabled: true, twofaSecret: secret });
    res.json({ ok: true, secret, tmpToken });
  });
}

/* ---------- Cron schedules ---------- */
async function startCrons() {
  cron.schedule('*/2 * * * *', callNext, { timezone: 'Asia/Kolkata' }); // har 2 min ek call
  cron.schedule('*/10 * * * *', processFollowups, { timezone: 'Asia/Kolkata' }); // follow-ups
  console.log('⏰ crons active (calls 2-min, followups 10-min)');
}

/* ---------- Frontend admin panel serve ---------- */
const path = require('path');
const fs = require('fs');
const pub = path.join(__dirname, 'public');
if (fs.existsSync(pub)) {
  app.use(express.static(pub));
  app.get(['/login', '/2fa', '/admin', '/admin/*'], (_, res) => res.sendFile(path.join(pub, 'index.html')));
}

app.get('/health', (_, res) => res.json({
  ok: true, service: 'global-admire-ai-sales-caller', testMode: TEST_MODE,
  mongo: mongoose.connection.readyState === 1 ? 'connected' : 'down',
}));

connectDB().then(() => {
  startCrons();
  app.listen(PORT, () => console.log(`🚀 Global Admire AI Sales Caller running on :${PORT}`));
}).catch(e => { console.error('DB connect fail', e); process.exit(1); });

module.exports = app;
