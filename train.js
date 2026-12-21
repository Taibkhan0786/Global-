// train.js - Train Agent: DOCX/TXT/MD/PDF upload -> text extract -> training docs; agent config; knowledge overrides; prompt preview
const express = require('express');
const multer = require('multer');
const zlib = require('zlib');
const { TrainingDoc, AgentConfig, Lead } = require('./models');
const { requireAuth, requireRole, audit } = require('./auth');
const K = require('./agent-knowledge');
const C = require('./conversation');
const P = require('./pipeline');

const router = require('./middleware-security').asyncRouter();
const edit = [requireAuth, requireRole('admin')];

/* ---------------- text extraction (no external deps) ---------------- */
// DOCX ek zip hai (OOXML) - word/document.xml se text nikaalte hain
// zip entries nikaalo: central directory se (sizes hamesha sahi), nahi mile toh local headers se
function zipEntries(buf) {
  const files = {};
  const decode = (method, raw) => { try { return method === 0 ? raw : zlib.inflateRawSync(raw); } catch { return null; } };
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd >= 0) {
    const count = buf.readUInt16LE(eocd + 10);
    let off = buf.readUInt32LE(eocd + 16);
    for (let i = 0; i < count && off + 46 <= buf.length; i++) {
      if (buf.readUInt32LE(off) !== 0x02014b50) break;
      const method = buf.readUInt16LE(off + 10);
      const compSize = buf.readUInt32LE(off + 20);
      const nameLen = buf.readUInt16LE(off + 28), extraLen = buf.readUInt16LE(off + 30), commentLen = buf.readUInt16LE(off + 32);
      const local = buf.readUInt32LE(off + 42);
      const name = buf.subarray(off + 46, off + 46 + nameLen).toString();
      if (compSize > 0 && local + 30 <= buf.length) {
        const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        const out = decode(method, buf.subarray(dataStart, dataStart + compSize));
        if (out) files[name] = out;
      }
      off += 46 + nameLen + extraLen + commentLen;
    }
  }
  if (Object.keys(files).length) return files;
  // fallback: local file headers (central directory ke bina zip)
  const sig = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
  let off = 0;
  while (off + 30 <= buf.length) {
    if (!buf.subarray(off, off + 4).equals(sig)) break;
    const method = buf.readUInt16LE(off + 8);
    const compSize = buf.readUInt32LE(off + 18);
    const nameLen = buf.readUInt16LE(off + 26);
    const extraLen = buf.readUInt16LE(off + 28);
    const name = buf.subarray(off + 30, off + 30 + nameLen).toString();
    const dataStart = off + 30 + nameLen + extraLen;
    if (compSize > 0) {
      const out = decode(method, buf.subarray(dataStart, dataStart + compSize));
      if (out) files[name] = out;
    }
    off = dataStart + compSize;
  }
  return files;
}
function extractDocxText(buf) {
  const xml = zipEntries(buf)['word/document.xml'];
  if (!xml) throw Object.assign(new Error('DOCX me word/document.xml nahi mila'), { status: 400 });
  return xml.toString('utf8')
    .replace(/<\/w:p>/g, '\n').replace(/<w:tab\/>/g, ' ').replace(/<w:br\/>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/[ \t]{2,}/g, ' ').split('\n').map(l => l.trim()).join('\n').trim();
}
function extractPdfText(buf) {
  // simple PDF text extraction (FlateDecode streams + Tj/TJ operators). Scanned/complex PDF par khali aa sakta hai.
  const s = buf.toString('latin1');
  const out = [];
  const re = /stream\r?\n([\s\S]*?)endstream/g; let m;
  while ((m = re.exec(s))) {
    try {
      const txt = zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1');
      const tj = /\((?:[^()\\]|\\.)*\)/g; let t;
      while ((t = tj.exec(txt))) out.push(t[0].slice(1, -1));
    } catch { /* skip */ }
  }
  return out.join(' ').replace(/\\(\(|\)|\\)/g, '$1').trim();
}
function extractHtmlText(buf) {
  return buf.toString('utf8').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s{2,}/g, ' ').trim();
}
function extractText(file) {
  const name = (file.originalname || '').toLowerCase();
  const mime = String(file.mimetype || '');
  if (/\.docx$/.test(name)) return extractDocxText(file.buffer);
  if (/\.pdf$/.test(name) || mime === 'application/pdf') return extractPdfText(file.buffer);
  if (/\.html?$/.test(name)) return extractHtmlText(file.buffer);
  return file.buffer.toString('utf8').replace(/\u0000/g, '').trim(); // txt / md / csv / json
}
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });

/* ---------------- training docs ---------------- */
router.get('/docs', requireAuth, async (req, res) => {
  const docs = await TrainingDoc.find().sort({ uploadedAt: -1 });
  res.json({ docs, builtIn: { services: K.SERVICES.length, packages: K.PACKAGES.length, objections: K.OBJECTIONS.length, hardRules: K.HARD_RULES.length } });
});
router.post('/docs', edit, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'File bhejo (txt, md, csv, json, docx, pdf - max 8 MB)' });
  let content = '';
  try { content = extractText(req.file); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  content = String(content || '').replace(/\r\n/g, '\n').trim();
  if (content.length < 20) return res.status(400).json({ error: 'File me readable text nahi mila (scanned PDF ho sakta hai - text copy karke .txt bhejo)' });
  const title = String(req.body.title || req.file.originalname || 'Training doc').trim().slice(0, 120);
  const doc = await TrainingDoc.create({ title, fileName: req.file.originalname, mimeType: req.file.mimetype, size: req.file.size, content: content.slice(0, 60000), uploadedBy: req.admin.email || 'api-key' });
  await audit(req, 'training_upload', `${title} (${content.length} chars)`, 'admin');
  res.json({ ok: true, doc, chars: content.length });
});
router.patch('/docs/:id', edit, async (req, res) => {
  const doc = await TrainingDoc.findById(req.params.id);
  if (!doc) return res.status(404).json({ error: 'Doc nahi mila' });
  if (req.body.title) doc.title = String(req.body.title).trim().slice(0, 120);
  if (req.body.active !== undefined) doc.active = req.body.active === true || req.body.active === 'true';
  if (req.body.content) doc.content = String(req.body.content).slice(0, 60000);
  await doc.save();
  await audit(req, 'training_update', doc.title, 'admin');
  res.json({ ok: true, doc });
});
router.delete('/docs/:id', edit, async (req, res) => {
  const r = await TrainingDoc.findByIdAndDelete(req.params.id);
  if (!r) return res.status(404).json({ error: 'Doc nahi mila' });
  await audit(req, 'training_delete', r.title, 'admin');
  res.json({ ok: true });
});

/* ---------------- agent config ---------------- */
const num = (v, min, max) => { const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? n : null; };
const str = (v, max) => typeof v === 'string' ? v.trim().slice(0, max) : undefined;
const bool = (v) => (typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : undefined);

function validateConfig(body, cfg, actorRole) {
  const errors = [];
  if (body.agentName !== undefined) { const v = str(body.agentName, 40); if (!v) errors.push('agentName khali nahi ho sakta'); else cfg.agentName = v; }
  if (body.agentPersona !== undefined) cfg.agentPersona = str(body.agentPersona, 200) || cfg.agentPersona;
  if (body.agencyName !== undefined) cfg.agencyName = str(body.agencyName, 100) || cfg.agencyName;
  if (body.dailyCallLimit !== undefined) { const v = num(body.dailyCallLimit, 1, 2000); if (v == null) errors.push('dailyCallLimit 1-2000'); else cfg.dailyCallLimit = v; }
  if (body.maxParallel !== undefined) { const v = num(body.maxParallel, 1, 20); if (v == null) errors.push('maxParallel 1-20'); else cfg.maxParallel = v; }
  if (body.callStartHour !== undefined) { const v = num(body.callStartHour, 0, 23); if (v == null || v !== Math.floor(v)) errors.push('callStartHour 0-23'); else cfg.callStartHour = v; }
  if (body.callEndHour !== undefined) { const v = num(body.callEndHour, 1, 24); if (v == null || v !== Math.floor(v)) errors.push('callEndHour 1-24'); else cfg.callEndHour = v; }
  if (cfg.callEndHour <= cfg.callStartHour) errors.push('callEndHour callStartHour se bada hona chahiye');
  if (body.callDays !== undefined) {
    const d = [...new Set((Array.isArray(body.callDays) ? body.callDays : []).map(Number).filter(x => Number.isInteger(x) && x >= 0 && x <= 6))].sort();
    if (!d.length) errors.push('callDays me kam se kam ek din chahiye'); else cfg.callDays = d;
  }
  if (body.callingEnabled !== undefined) cfg.callingEnabled = bool(body.callingEnabled) ?? cfg.callingEnabled;
  if (body.leadSkipWebsite !== undefined) cfg.leadSkipWebsite = bool(body.leadSkipWebsite) ?? cfg.leadSkipWebsite;
  if (body.maxAttempts !== undefined) { const v = num(body.maxAttempts, 1, 10); if (v == null) errors.push('maxAttempts 1-10'); else cfg.maxAttempts = v; }
  if (body.noAnswerRetryHours !== undefined) { const v = num(body.noAnswerRetryHours, 1, 168); if (v == null) errors.push('noAnswerRetryHours 1-168'); else cfg.noAnswerRetryHours = v; }
  if (body.retryBackoffMinutes !== undefined) { const v = num(body.retryBackoffMinutes, 1, 1440); if (v == null) errors.push('retryBackoffMinutes 1-1440'); else cfg.retryBackoffMinutes = v; }
  if (body.staleCallMinutes !== undefined) { const v = num(body.staleCallMinutes, 2, 120); if (v == null) errors.push('staleCallMinutes 2-120'); else cfg.staleCallMinutes = v; }
  if (body.callGapSeconds !== undefined) { const v = num(body.callGapSeconds, 0, 3600); if (v == null) errors.push('callGapSeconds 0-3600'); else cfg.callGapSeconds = v; }
  if (body.aiDisclosure !== undefined) { if (!['upfront', 'on_ask'].includes(body.aiDisclosure)) errors.push('aiDisclosure upfront ya on_ask'); else cfg.aiDisclosure = body.aiDisclosure; }
  if (body.extraInstructions !== undefined) cfg.extraInstructions = str(body.extraInstructions, 2000) || '';
  // scheduler/calling controls sirf owner badle
  if (actorRole !== 'owner' && ['callingEnabled', 'dailyCallLimit', 'maxParallel', 'callStartHour', 'callEndHour', 'callDays', 'maxAttempts', 'noAnswerRetryHours', 'retryBackoffMinutes', 'staleCallMinutes', 'callGapSeconds'].some(k => body[k] !== undefined)) {
    errors.push('Calling/scheduler settings sirf owner badal sakta hai');
  }
  if (body.services !== undefined || body.packages !== undefined || body.objections !== undefined || body.companyFacts !== undefined) {
    const kn = validateKnowledge(body);
    if (kn.errors.length) errors.push(...kn.errors); else Object.assign(cfg, kn.values);
  }
  return errors;
}
function validateKnowledge(body) {
  const errors = [], values = {};
  const clean = (list, label, max, fn) => {
    if (!Array.isArray(list)) { errors.push(`${label} array hona chahiye`); return; }
    if (list.length > max) { errors.push(`${label} me max ${max} entries`); return; }
    const out = [];
    list.forEach((item, i) => {
      const r = fn(item || {}, i);
      if (r.error) errors.push(`${label}[${i + 1}]: ${r.error}`); else out.push(r.value);
    });
    if (!errors.length) values[label] = out;
  };
  if (body.services !== undefined) clean(body.services, 'services', 30, (s, i) => {
    const name = str(s.name, 60), desc = str(s.desc, 300) || '';
    const key = str(s.key, 30)?.toLowerCase().replace(/[^a-z0-9_]/g, '') || `custom_${i + 1}`;
    return name ? { value: { id: i + 1, key, name, desc } } : { error: 'name zaroori hai' };
  });
  if (body.packages !== undefined) clean(body.packages, 'packages', 20, (p, i) => {
    const name = str(p.name, 60);
    return name ? { value: { id: str(p.id, 40) || `pkg_${i + 1}`, name, for: str(p.for, 160) || '', includes: Array.isArray(p.includes) ? p.includes.map(x => String(x).slice(0, 120)).slice(0, 20) : [], note: str(p.note, 300) || '' } } : { error: 'name zaroori hai' };
  });
  if (body.objections !== undefined) clean(body.objections, 'objections', 40, (o) => {
    const q = str(o.q, 160), a = str(o.a, 600);
    return q && a ? { value: { q, a, key: str(o.key, 30) || undefined } } : { error: 'q aur a dono zaroori hain' };
  });
  if (body.companyFacts !== undefined) {
    if (!Array.isArray(body.companyFacts)) errors.push('companyFacts array hona chahiye');
    else { if (body.companyFacts.length > 30) errors.push('companyFacts me max 30'); values.companyFacts = body.companyFacts.map(f => String(f).trim().slice(0, 300)).filter(Boolean); }
  }
  return { errors, values };
}
router.get('/config', requireAuth, async (req, res) => {
  const cfg = await P.getAgentConfig();
  res.json({ config: cfg, knowledge: C.effectiveKnowledge(cfg), builtIn: { services: K.SERVICES, packages: K.PACKAGES, objections: K.OBJECTIONS }, roles: { canEditScheduler: req.admin.role === 'owner' } });
});
router.put('/config', edit, async (req, res) => {
  const cfg = await P.getAgentConfig();
  const before = JSON.stringify(cfg.toObject());
  const errors = validateConfig(req.body || {}, cfg, req.admin.role);
  if (errors.length) return res.status(400).json({ error: errors[0], errors });
  const changed = Object.keys(req.body).filter(k => JSON.stringify(cfg.get(k)) !== JSON.stringify(JSON.parse(before)[k] ?? undefined));
  cfg.updatedAt = new Date();
  await cfg.save();
  await audit(req, 'config_update', `changed: ${changed.join(', ') || 'nothing'}`, 'admin');
  res.json({ ok: true, config: cfg });
});

/* ---------------- knowledge editor ---------------- */
router.get('/knowledge', requireAuth, async (req, res) => {
  const cfg = await P.getAgentConfig();
  res.json({ builtIn: { company: K.COMPANY, services: K.SERVICES, packages: K.PACKAGES, objections: K.OBJECTIONS, methodology: K.METHODOLOGY, callFlow: K.CALL_FLOW, followupRules: K.FOLLOWUP_RULES, hardRules: K.HARD_RULES, discoveryQuestions: K.DISCOVERY_QUESTIONS, pitchRules: K.PITCH_RULES },
    overrides: { services: cfg.services || [], packages: cfg.packages || [], objections: cfg.objections || [], companyFacts: cfg.companyFacts || [] },
    effective: C.effectiveKnowledge(cfg) });
});
router.put('/knowledge', edit, async (req, res) => {
  const cfg = await P.getAgentConfig();
  const kn = validateKnowledge(req.body || {});
  if (kn.errors.length) return res.status(400).json({ error: kn.errors[0], errors: kn.errors });
  if (kn.values.services) cfg.services = kn.values.services;
  if (kn.values.packages) cfg.packages = kn.values.packages;
  if (kn.values.objections) cfg.objections = kn.values.objections;
  if (kn.values.companyFacts) cfg.companyFacts = kn.values.companyFacts;
  cfg.updatedAt = new Date();
  await cfg.save();
  await audit(req, 'knowledge_update', Object.keys(kn.values).join(', '), 'admin');
  res.json({ ok: true, effective: C.effectiveKnowledge(cfg) });
});
// overrides hatao -> built-in knowledge wapas
router.post('/knowledge/reset', edit, async (req, res) => {
  const cfg = await P.getAgentConfig();
  cfg.services = []; cfg.packages = []; cfg.objections = []; cfg.companyFacts = [];
  cfg.updatedAt = new Date();
  await cfg.save();
  await audit(req, 'knowledge_reset', 'built-in knowledge wapas', 'admin');
  res.json({ ok: true, effective: C.effectiveKnowledge(cfg) });
});

/* ---------------- prompt preview ---------------- */
router.post('/preview', requireAuth, async (req, res) => {
  let lead = null;
  if (req.body.leadId) lead = await Lead.findById(req.body.leadId);
  const sample = { name: str(req.body.name, 80) || 'Sharma Electricals', category: str(req.body.category, 60) || 'electrician', city: str(req.body.city, 60) || 'Mancherial', hasWebsite: !!req.body.hasWebsite };
  const l = lead ? lead.toObject() : sample;
  const cfg = await P.getAgentConfig();
  const systemPrompt = await P.buildSystemPrompt(l, cfg);
  const agent = C.agentFor({ agentName: cfg.agentName, aiDisclosure: cfg.aiDisclosure, lead: l, services: C.effectiveKnowledge(cfg).services, objections: C.effectiveKnowledge(cfg).objections });
  res.json({ systemPrompt, greeting: agent.greeting(), chars: systemPrompt.length, aiDisclosure: cfg.aiDisclosure, signal: C.signalForLead(l), service: C.findService(C.serviceForSignal(C.signalForLead(l)), C.effectiveKnowledge(cfg).services)?.name || null });
});

module.exports = { router, validateConfig, validateKnowledge, extractText };
