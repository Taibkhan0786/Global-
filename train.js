// train.js - Train Agent feature: DOCX/TXT/PDF upload -> text extract -> agent knowledge
const express = require('express');
const multer = require('multer');
const { TrainingDoc, AgentConfig } = require('./models');
const { requireAuth, logAudit } = require('./auth');

const router = express.Router();

// DOCX ek zip hai (OOXML) - word/document.xml se text nikaalte hain (no external dep)
function extractDocxText(buf) {
  // pure-JS minimal zip reader: local file headers parse karke word/document.xml dhoondo
  // NOTE: multer buffer shared pool me hota hai (byteOffset > 0), isliye hamesha
  // relative subarray use karo - DataView absolute offsets galat data dete hain
  const JSZipLike = (() => {
    const sig = Buffer.from([0x50, 0x4b, 0x03, 0x04]); // PK\x03\x04
    let off = 0; const files = {};
    const u16 = (o) => buf.readUInt16LE(off + o);
    const u32 = (o) => buf.readUInt32LE(off + o);
    while (off + 30 <= buf.length) {
      if (!buf.subarray(off, off + 4).equals(sig)) break;
      const method = u16(8);
      const compSize = u32(18);
      const nameLen = u16(26);
      const extraLen = u16(28);
      const name = buf.subarray(off + 30, off + 30 + nameLen).toString();
      const dataStart = off + 30 + nameLen + extraLen;
      if (compSize > 0) {
        const raw = buf.subarray(dataStart, dataStart + compSize);
        if (method === 0) files[name] = raw;
        else files[name] = require('zlib').inflateRawSync(raw);
      }
      off = dataStart + compSize;
    }
    return files;
  })();
  const xml = JSZipLike['word/document.xml'];
  if (!xml) throw new Error('invalid_docx: word/document.xml missing');
  let text = xml.toString('utf8');
  // paragraph boundaries
  text = text.replace(/<\/w:p>/g, '\n');
  // <w:t> runs
  text = text.replace(/<w:t[^>]*>/g, '').replace(/<\/w:t>/g, '');
  // baaki sab XML tags hata do
  text = text.replace(/<[^>]+>/g, '');
  return text.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/[ \t]{2,}/g, ' ').trim();
}

function extractPdfText(buf) {
  // Simple PDF text extraction (uncompressed streams only). Agar complex ho toh empty string.
  const s = buf.toString('latin1');
  let out = [];
  const re = /stream\r?\n([\s\S]*?)endstream/g; let m;
  while ((m = re.exec(s))) {
    const chunk = m[1];
    // FlateDecode streams try karo
    try {
      const dec = require('zlib').inflateSync(Buffer.from(chunk, 'latin1'));
      const txt = dec.toString('latin1');
      // Tj / TJ operators se text nikaalo
      const tj = /\((?:[^()\\]|\\.)*\)/g; let t;
      while ((t = tj.exec(txt))) out.push(t[0].slice(1, -1));
    } catch { /* skip */ }
  }
  return out.join(' ').replace(/\\(\(|\)|\\)/g, '$1').trim();
}

function extractTxt(buf) { return buf.toString('utf8'); }

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok = ['application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/plain', 'application/pdf', 'text/markdown',
      'application/msword'].includes(file.mimetype) ||
      /\.(docx|txt|md|pdf)$/i.test(file.originalname);
    cb(null, ok);
  },
});

/* ---- Train Agent: upload training doc ---- */
router.post('/api/train/upload', requireAuth, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'no_file_or_bad_type' });
    const { title } = req.body || {};
    let content, mimeType = req.file.mimetype;
    if (/\.docx$/i.test(req.file.originalname) || mimeType.includes('wordprocessingml')) {
      content = extractDocxText(req.file.buffer);
    } else if (/\.pdf$/i.test(req.file.originalname) || mimeType === 'application/pdf') {
      content = extractPdfText(req.file.buffer);
    } else {
      content = extractTxt(req.file.buffer);
    }
    if (!content || content.length < 30) return res.status(400).json({ error: 'empty_or_unreadable' });
    if (content.length > 200000) content = content.slice(0, 200000); // 200KB text cap
    const doc = await TrainingDoc.create({
      title: (title || req.file.originalname).slice(0, 120),
      fileName: req.file.originalname, mimeType, size: req.file.size,
      content, uploadedBy: req.user.email,
    });
    logAudit(req.user.email, 'train_upload', `${doc.fileName} (${content.length} chars)`, req.ip);
    res.json({ ok: true, id: doc._id, title: doc.title, chars: content.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/api/train/docs', requireAuth, async (req, res) => {
  res.json(await TrainingDoc.find().select('title fileName size active uploadedBy uploadedAt').sort({ uploadedAt: -1 }));
});

router.get('/api/train/doc/:id', requireAuth, async (req, res) => {
  const d = await TrainingDoc.findById(req.params.id).select('title content');
  if (!d) return res.status(404).json({ error: 'not_found' });
  res.json(d);
});

router.post('/api/train/toggle/:id', requireAuth, async (req, res) => {
  const d = await TrainingDoc.findById(req.params.id);
  if (!d) return res.status(404).json({ error: 'not_found' });
  d.active = !d.active; await d.save();
  logAudit(req.user.email, 'train_toggle', `${d.title} -> ${d.active}`, req.ip);
  res.json({ ok: true, active: d.active });
});

router.delete('/api/train/:id', requireAuth, async (req, res) => {
  const d = await TrainingDoc.findByIdAndDelete(req.params.id);
  logAudit(req.user.email, 'train_delete', d ? d.title : 'none', req.ip);
  res.json({ ok: true });
});

/* ---- agent extra instructions + config update ---- */
router.post('/api/agent/config', requireAuth, async (req, res) => {
  const allowed = ['agentName', 'agentPersona', 'dailyCallLimit', 'callStartHour', 'callEndHour',
    'callingEnabled', 'maxParallel', 'leadSkipWebsite', 'extraInstructions'];
  const set = {};
  for (const k of allowed) if (req.body[k] !== undefined) set[k] = req.body[k];
  const cfg = await AgentConfig.findOneAndUpdate({ key: 'global' }, { $set: set }, { new: true, upsert: true });
  logAudit(req.user.email, 'agent_config', Object.keys(set).join(','), req.ip);
  res.json(cfg);
});

router.get('/api/agent/config', requireAuth, async (req, res) => {
  res.json(await AgentConfig.findOne({ key: 'global' }) || (await AgentConfig.create({})));
});

module.exports = { router };
