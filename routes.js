// routes.js - v3 API: stats, leads (search/filter/pagination/detail/manual), calls + replay, dnc, pipeline, simulate, audit, CSV export, SSE
const express = require('express');
const crypto = require('crypto');
const { Lead, CallLog, Dnc, AuditLog, LEAD_STATUSES, OUTCOMES } = require('./models');
const { requireAuth, requireRole, audit } = require('./auth');
const P = require('./pipeline');
const S = require('./simulator');
const C = require('./conversation');
const T = require('./time');
const { sseHandler } = require('./events');

const router = require('./middleware-security').asyncRouter();
const edit = [requireAuth, requireRole('admin')];
const own = [requireAuth, requireRole('owner')];
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const DAY = 86400000;

/* ---------------- dashboard stats ---------------- */
router.get('/stats', requireAuth, async (req, res) => {
  const cfg = await P.getAgentConfig();
  const now = new Date();
  const base = { isPractice: { $ne: true } };
  const [byStatus, outcomes, perDay, hot, qaRow, leadTotal, callTotal, practiceCalls, dncCount, contacted] = await Promise.all([
    Lead.aggregate([{ $match: base }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    CallLog.aggregate([{ $match: { ...base, createdAt: { $gte: new Date(now.getTime() - 30 * DAY) } } }, { $group: { _id: '$outcome', n: { $sum: 1 } } }]),
    CallLog.aggregate([{ $match: { ...base, createdAt: { $gte: new Date(now.getTime() - 14 * DAY) } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: '+05:30' } }, n: { $sum: 1 }, qa: { $avg: '$qa.score' }, interested: { $sum: { $cond: [{ $in: ['$outcome', ['interested', 'callback']] }, 1, 0] } } } }]),
    Lead.find({ ...base, status: { $in: ['interested', 'callback'] } }).sort({ qaScore: -1, updatedAt: -1 }).limit(6)
      .select('name phone category city status qaScore callbackAt summary attempts updatedAt'),
    CallLog.aggregate([{ $match: { ...base, createdAt: { $gte: new Date(now.getTime() - 7 * DAY) } } },
      { $group: { _id: null, qa: { $avg: '$qa.score' }, calls: { $sum: 1 }, live: { $sum: { $cond: [{ $eq: ['$mode', 'live'] }, 1, 0] } } } }]),
    Lead.countDocuments(base), CallLog.countDocuments(base), CallLog.countDocuments({ isPractice: true }), Dnc.countDocuments(),
    Lead.countDocuments({ ...base, attempts: { $gt: 0 } }),
  ]);
  const counts = Object.fromEntries(byStatus.map(c => [c._id, c.n]));
  const series = [];
  const start = T.istDayStart(now).getTime();
  for (let i = 13; i >= 0; i--) {
    const key = T.istDayKey(new Date(start - i * DAY));
    const row = perDay.find(r => r._id === key);
    series.push({ day: key, calls: row ? row.n : 0, qa: row ? Math.round(row.qa || 0) : 0, interested: row ? row.interested : 0 });
  }
  const statusOrder = ['new', 'calling', 'called', 'callback', 'interested', 'not_interested', 'dnc', 'no_answer', 'failed'];
  res.json({
    leads: { total: leadTotal, byStatus: statusOrder.map(s => ({ status: s, n: counts[s] || 0 })), contacted, dnc: dncCount },
    funnel: { total: leadTotal, contacted, responded: (counts.interested || 0) + (counts.callback || 0) + (counts.not_interested || 0) + (counts.dnc || 0), interested: (counts.interested || 0) + (counts.callback || 0) },
    calls: { total: callTotal, practice: practiceCalls, last7: qaRow[0] ? { calls: qaRow[0].calls, live: qaRow[0].live, qaAvg: Math.round(qaRow[0].qa || 0) } : { calls: 0, live: 0, qaAvg: 0 } },
    outcomes: OUTCOMES.map(o => ({ outcome: o, n: (outcomes.find(x => x._id === o) || {}).n || 0 })),
    perDay: series, hotLeads: hot,
    config: { callingEnabled: cfg.callingEnabled, dailyCallLimit: cfg.dailyCallLimit, agentName: cfg.agentName, aiDisclosure: cfg.aiDisclosure, window: P.callingWindow(cfg, now) },
  });
});

/* ---------------- leads ---------------- */
router.get('/leads', requireAuth, async (req, res) => {
  const search = String(req.query.search || '').trim();
  const status = String(req.query.status || '');
  const source = String(req.query.source || '');
  const practice = req.query.practice === '1';
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 25));
  const q = { isPractice: practice ? true : { $ne: true } };
  if (search) { const r = new RegExp(esc(search.slice(0, 80)), 'i'); q.$or = [{ name: r }, { phone: r }, { category: r }, { city: r }, { notes: r }]; }
  if (LEAD_STATUSES.includes(status)) q.status = status;
  else if (status === 'active') q.status = { $in: ['new', 'calling', 'callback', 'interested'] };
  else if (status === 'done') q.status = { $in: ['not_interested', 'dnc', 'failed'] };
  if (['google', 'manual', 'import', 'test', 'practice'].includes(source)) q.source = source;
  const sorts = { recent: { updatedAt: -1 }, score: { score: -1, createdAt: 1 }, name: { name: 1 }, attempts: { attempts: -1 }, callback: { callbackAt: 1, updatedAt: -1 } };
  const [total, leads, counts] = await Promise.all([
    Lead.countDocuments(q),
    Lead.find(q).sort(sorts[req.query.sort] || sorts.score).skip((page - 1) * limit).limit(limit).select('-transcript -history -structured'),
    Lead.aggregate([{ $match: { isPractice: q.isPractice } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
  ]);
  res.json({ leads, total, page, pages: Math.max(1, Math.ceil(total / limit)), counts: Object.fromEntries(counts.map(c => [c._id, c.n])) });
});

router.get('/leads/export.csv', requireAuth, async (req, res) => {
  const search = String(req.query.search || '').trim();
  const status = String(req.query.status || '');
  const q = { isPractice: { $ne: true } };
  if (search) { const r = new RegExp(esc(search.slice(0, 80)), 'i'); q.$or = [{ name: r }, { phone: r }, { category: r }, { city: r }]; }
  if (LEAD_STATUSES.includes(status)) q.status = status;
  const leads = await Lead.find(q).sort({ score: -1, createdAt: 1 }).limit(5000);
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const head = ['Name', 'Phone', 'Category', 'City', 'Status', 'Source', 'Score', 'Attempts', 'Last outcome', 'QA', 'Callback (IST)', 'Summary', 'Notes', 'Last error', 'Created (IST)', 'Website'];
  const rows = leads.map(l => [l.name, l.phone, l.category, l.city, l.status, l.source, l.score, l.attempts, l.lastOutcome, l.qaScore ?? '', l.callbackAt ? T.fmtIst(l.callbackAt) : '', l.summary, l.notes, l.lastError, l.createdAt ? T.fmtIst(l.createdAt) : '', l.website || ''].map(cell).join(','));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="leads-${T.istDayKey(new Date())}.csv"`);
  await audit(req, 'export_csv', `${leads.length} leads`, 'lead');
  res.send('\uFEFF' + head.map(cell).join(',') + '\n' + rows.join('\n'));
});

router.post('/leads/find', edit, async (req, res) => {
  const r = await P.findLeads({ category: String(req.body.category || '').trim(), city: String(req.body.city || '').trim(), maxPages: Number(req.body.maxPages) || 2 });
  await audit(req, 'find_leads', `${req.body.category} in ${req.body.city}: ${r.saved} saved`, 'lead');
  res.json(r);
});

router.post('/leads', edit, async (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 80);
  const phone = P.normPhone(req.body.phone);
  if (!name) throw bad('Naam chahiye');
  if (!phone) throw bad('Sahi Indian mobile number do (10 digit, +91 optional)');
  const dup = await Lead.findOne({ phone, isPractice: { $ne: true } });
  if (dup && !req.body.allowDuplicate) throw Object.assign(bad(`Ye number already hai: ${dup.name} (${dup.status})`), { status: 409, extra: { leadId: String(dup._id) } });
  const isPractice = req.body.practice === true;
  const lead = await Lead.create({
    placeId: `${isPractice ? 'practice' : 'manual'}-${crypto.randomUUID()}`, name, phone,
    category: String(req.body.category || 'Business').trim().slice(0, 60), city: String(req.body.city || '').trim().slice(0, 60),
    address: String(req.body.address || '').trim().slice(0, 200), notes: String(req.body.notes || '').trim().slice(0, 1000),
    hasWebsite: !!req.body.website, website: req.body.website ? String(req.body.website).slice(0, 200) : undefined,
    rating: Number(req.body.rating) || undefined, source: isPractice ? 'practice' : 'manual', isPractice,
    score: P.scoreLead({ rating: Number(req.body.rating) || undefined, reviews: Number(req.body.reviews) || undefined, hasWebsite: !!req.body.website, category: String(req.body.category || '') }),
    history: [{ at: new Date(), action: 'created', by: req.admin.email || 'api-key', mode: isPractice ? 'practice' : 'manual' }],
  });
  await audit(req, 'lead_create', `${name} ${phone}${isPractice ? ' (practice)' : ''}`, 'lead');
  res.json({ ok: true, lead });
});

router.get('/leads/:id', requireAuth, async (req, res) => {
  const lead = await Lead.findById(req.params.id);
  if (!lead) throw bad('Lead nahi mila', 404);
  const [calls, dnc] = await Promise.all([
    CallLog.find({ leadId: lead._id }).sort({ createdAt: -1 }).limit(20).select('-transcript -structured'),
    Dnc.findOne({ phone: lead.phone }),
  ]);
  res.json({ lead, calls, dnc: !!dnc });
});

router.patch('/leads/:id', edit, async (req, res) => {
  const lead = await Lead.findById(req.params.id);
  if (!lead) throw bad('Lead nahi mila', 404);
  const changes = [];
  if (req.body.name !== undefined) { lead.name = String(req.body.name).trim().slice(0, 80); changes.push('name'); }
  if (req.body.category !== undefined) { lead.category = String(req.body.category).trim().slice(0, 60); changes.push('category'); }
  if (req.body.city !== undefined) { lead.city = String(req.body.city).trim().slice(0, 60); changes.push('city'); }
  if (req.body.notes !== undefined) { lead.notes = String(req.body.notes).trim().slice(0, 1000); changes.push('notes'); }
  if (req.body.score !== undefined) { const n = Number(req.body.score); if (!Number.isFinite(n) || n < 0 || n > 100) throw bad('score 0-100'); lead.score = n; changes.push('score'); }
  if (req.body.callbackAt !== undefined) {
    if (req.body.callbackAt === null || req.body.callbackAt === '') { lead.callbackAt = undefined; changes.push('callback cleared'); }
    else { const d = new Date(req.body.callbackAt); if (isNaN(d)) throw bad('callbackAt ki date galat hai'); lead.callbackAt = d; lead.callbackTime = T.fmtIst(d); changes.push('callback'); }
  }
  if (req.body.status !== undefined) {
    const s = String(req.body.status);
    if (!LEAD_STATUSES.includes(s)) throw bad('Galat status');
    if (s === 'dnc') { await P.addToDnc(lead.phone, { reason: String(req.body.reason || 'admin'), source: 'admin', leadName: lead.name, addedBy: req.admin.email || 'api-key' }); }
    if (s === 'new') lead.nextCallAt = null;
    if (s !== 'callback') lead.nextCallAt = s === 'new' ? null : lead.nextCallAt;
    lead.status = s; changes.push(`status ${s}`);
  }
  if (!changes.length) throw bad('Kuch change nahi diya');
  lead.history.push({ at: new Date(), action: 'admin_update', by: req.admin.email || 'api-key', notes: changes.join(', ') });
  await lead.save();
  await audit(req, 'lead_update', `${lead.name}: ${changes.join(', ')}`, 'lead');
  res.json({ ok: true, lead });
});

router.delete('/leads/:id', edit, async (req, res) => {
  const lead = await Lead.findByIdAndDelete(req.params.id);
  if (!lead) throw bad('Lead nahi mila', 404);
  await CallLog.deleteMany({ leadId: lead._id });
  await audit(req, 'lead_delete', `${lead.name} ${lead.phone}`, 'lead');
  res.json({ ok: true });
});

// manual call (admin): TEST_MODE me simulator, live me Vapi
router.post('/leads/:id/call', edit, async (req, res) => {
  const r = await P.callNow(req.params.id, { force: req.body.force === true, persona: req.body.persona ? String(req.body.persona) : undefined, by: req.admin.email || 'api-key' });
  await audit(req, 'call_now', `${req.params.id}: ${r.outcome || 'placed'}${r.persona ? ` (${r.persona})` : ''}`, 'call');
  res.json(r);
});

/* ---------------- do-not-call list ---------------- */
router.get('/dnc', requireAuth, async (req, res) => {
  const search = String(req.query.search || '').trim();
  const q = {};
  if (search) q.$or = [{ phone: new RegExp(esc(search.slice(0, 40)), 'i') }, { leadName: new RegExp(esc(search.slice(0, 40)), 'i') }, { reason: new RegExp(esc(search.slice(0, 40)), 'i') }];
  const [total, list] = await Promise.all([Dnc.countDocuments(q), Dnc.find(q).sort({ at: -1 }).limit(500)]);
  res.json({ total, list });
});
router.post('/dnc', edit, async (req, res) => {
  const n = await P.addToDnc(req.body.phone, { reason: String(req.body.reason || 'admin request').slice(0, 200), source: 'admin', leadName: req.body.leadName || undefined, addedBy: req.admin.email || 'api-key' });
  if (!n) throw bad('Sahi phone number do');
  await audit(req, 'dnc_add', n, 'lead');
  res.json({ ok: true, phone: n });
});
router.post('/dnc/import', edit, async (req, res) => {
  const phones = [...new Set((Array.isArray(req.body.phones) ? req.body.phones : String(req.body.phones || '').split(/[\s,;]+/)).map(p => P.normPhone(p)).filter(Boolean))].slice(0, 1000);
  for (const p of phones) await P.addToDnc(p, { reason: 'bulk import', source: 'import', addedBy: req.admin.email || 'api-key' });
  await audit(req, 'dnc_import', `${phones.length} numbers`, 'lead');
  res.json({ ok: true, imported: phones.length });
});
router.delete('/dnc/:id', edit, async (req, res) => {
  const d = await Dnc.findByIdAndDelete(req.params.id);
  if (!d) throw bad('DNC entry nahi mili', 404);
  await audit(req, 'dnc_remove', d.phone, 'lead');
  res.json({ ok: true });
});

/* ---------------- call logs + replay ---------------- */
router.get('/calls', requireAuth, async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 25));
  const q = {};
  if (req.query.leadId) q.leadId = req.query.leadId;
  if (OUTCOMES.includes(req.query.outcome)) q.outcome = req.query.outcome;
  if (['live', 'simulated', 'practice', 'stale'].includes(req.query.mode)) q.mode = req.query.mode;
  if (req.query.practice === '1') q.isPractice = true; else q.isPractice = { $ne: true };
  const search = String(req.query.search || '').trim();
  if (search) { const r = new RegExp(esc(search.slice(0, 80)), 'i'); q.$or = [{ leadName: r }, { phone: r }, { summary: r }, { transcript: r }]; }
  const [total, calls] = await Promise.all([
    CallLog.countDocuments(q),
    CallLog.find(q).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).select('-transcript -rounds -structured -qa.checks'),
  ]);
  res.json({ calls, total, page, pages: Math.max(1, Math.ceil(total / limit)) });
});
router.get('/calls/:id', requireAuth, async (req, res) => {
  const call = await CallLog.findById(req.params.id);
  if (!call) throw bad('Call nahi mili', 404);
  const lead = call.leadId ? await Lead.findById(call.leadId).select('name phone status category city notes callbackAt') : null;
  res.json({ call, lead });
});
router.delete('/calls/:id', edit, async (req, res) => {
  const c = await CallLog.findByIdAndDelete(req.params.id);
  if (!c) throw bad('Call nahi mili', 404);
  await audit(req, 'call_delete', c.callId || String(c._id), 'call');
  res.json({ ok: true });
});

/* ---------------- pipeline ---------------- */
router.get('/pipeline/health', requireAuth, async (req, res) => res.json(await P.pipelineHealth()));
router.post('/pipeline/tick', own, async (req, res) => {
  const r = await P.callNext({ force: req.body.force === true });
  await audit(req, 'pipeline_tick', `placed ${r.placed.length}${r.skipped ? `, skipped ${r.skipped}` : ''}${req.body.force ? ' (force)' : ''}`, 'call');
  res.json(r);
});
router.post('/pipeline/followups', own, async (req, res) => res.json(await P.processFollowups(new Date())));
router.post('/pipeline/notify-test', edit, async (req, res) => res.json(await P.notifyTest()));
router.get('/system/info', requireAuth, async (req, res) => {
  const cfg = await P.getAgentConfig();
  res.json({ version: '4.0.0', dbEngine: 'postgres (Neon)', node: process.version, uptimeSec: Math.round(process.uptime()), testMode: P.isTestMode(),
    flags: { vapi: P.has(process.env.VAPI_API_KEY) && P.has(process.env.VAPI_PHONE_NUMBER_ID), places: P.has(process.env.GOOGLE_PLACES_KEY),
      telegram: P.has(process.env.TELEGRAM_BOT_TOKEN), google: !!(P.has(process.env.GOOGLE_CLIENT_ID) && P.has(process.env.GOOGLE_CLIENT_SECRET)),
      webhookSecret: !!process.env.VAPI_WEBHOOK_SECRET, apiKey: P.has(process.env.ADMIN_API_KEY), publicUrl: !!process.env.PUBLIC_URL },
    calling: P.callingWindow(cfg, new Date()), sseClients: require('./events').clientCount() });
});

/* ---------------- simulator / call studio ---------------- */
router.get('/simulate/personas', requireAuth, async (req, res) => {
  const cfg = await P.getAgentConfig();
  res.json({ personas: S.listPersonas().map(p => ({ id: p.id, label: p.label, hint: p.hint, outcome: p.outcome })), rotation: S.SIM_ROTATION, aiDisclosure: cfg.aiDisclosure });
});
// simulation preview (kuch save nahi hota)
router.post('/simulate', requireAuth, async (req, res) => {
  const persona = S.PERSONAS[req.body.persona] ? req.body.persona : 'interested';
  const cfg = await P.getAgentConfig();
  if (req.body.aiDisclosure && ['upfront', 'on_ask'].includes(req.body.aiDisclosure)) cfg.aiDisclosure = req.body.aiDisclosure;
  if (req.body.extraInstructions) cfg.extraInstructions = String(req.body.extraInstructions).slice(0, 2000);
  let lead = null;
  if (req.body.leadId) lead = await Lead.findById(req.body.leadId);
  const l = lead ? lead.toObject() : { name: String(req.body.name || 'Sharma Electricals').slice(0, 80), category: String(req.body.category || 'electrician').slice(0, 60), city: String(req.body.city || 'Mancherial').slice(0, 60), hasWebsite: !!req.body.hasWebsite };
  const sim = S.runSimulation({ lead: l, cfg, persona, seed: req.body.seed ? Number(req.body.seed) : undefined, signal: req.body.signal });
  res.json({ persona, lead: { name: l.name, category: l.category, city: l.city, hasWebsite: !!l.hasWebsite }, rounds: sim.rounds, outcome: sim.outcome, endedReason: sim.endedReason, callbackAt: sim.callbackAt, qa: sim.qa, report: sim.report, transcript: sim.report.message.artifact.transcript });
});
// practice call: practice lead + CallLog (stats/daily limit me nahi ginta)
router.post('/simulate/practice', edit, async (req, res) => {
  const persona = S.PERSONAS[req.body.persona] ? req.body.persona : 'interested';
  const name = String(req.body.name || 'Practice Lead').slice(0, 80);
  const lead = await Lead.create({ placeId: `practice-${crypto.randomUUID()}`, name, phone: '+919000000000', category: String(req.body.category || 'Business').slice(0, 60), city: String(req.body.city || 'Mancherial').slice(0, 60), source: 'practice', isPractice: true, hasWebsite: !!req.body.hasWebsite });
  const r = await P.placeCall(lead, { persona, mode: 'practice' });
  await audit(req, 'practice_call', `${name} (${persona}) -> ${r.outcome}`, 'call');
  res.json({ ...r, leadId: String(lead._id) });
});

/* ---------------- audit log + live events ---------------- */
router.get('/audit', edit, async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit) || 50));
  const q = {};
  if (['auth', 'admin', 'lead', 'call', 'security'].includes(req.query.type)) q.type = req.query.type;
  const [total, items] = await Promise.all([AuditLog.countDocuments(q), AuditLog.find(q).sort({ at: -1 }).skip((page - 1) * limit).limit(limit)]);
  res.json({ items, total, page, pages: Math.max(1, Math.ceil(total / limit)) });
});
router.get('/events', requireAuth, sseHandler);

module.exports = { router };
