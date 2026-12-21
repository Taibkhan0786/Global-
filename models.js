// models.js - Mongoose schemas (Global Admire AI Sales Caller v3)
const mongoose = require('mongoose');

// Lead lifecycle. 'no_answer' sirf purane data ke liye rakha hai - naya engine
// no-answer ko CallLog outcome maanta hai aur lead ko 'new' (retry scheduled) ya 'failed' karta hai.
const LEAD_STATUSES = ['new', 'calling', 'called', 'interested', 'not_interested', 'callback', 'dnc', 'failed', 'no_answer'];
// CallLog outcomes
const OUTCOMES = ['interested', 'not_interested', 'callback', 'dnc', 'no_answer', 'busy', 'failed', 'called'];
// Call ke "rounds" (stage) - conversation.js me detail
const STAGES = ['greeting', 'permission', 'discovery', 'pitch', 'objection', 'close', 'wrapup'];

const Round = new mongoose.Schema({
  stage: { type: String, enum: STAGES },
  agent: String,      // agent ne kya bola
  customer: String,   // customer ne kya bola
  intent: String,     // simulator/classifier ne customer ka intent kya pada
  ok: Boolean,        // is round me agent ki line QA check pass hui ya nahi
}, { _id: false });

const QaCheck = new mongoose.Schema({ id: String, label: String, pass: Boolean, note: String }, { _id: false });

/* Lead: Google Places, manual entry ya import se aaya business */
const Lead = mongoose.model('Lead', new mongoose.Schema({
  // har lead ka placeId non-null unique rehta hai (manual: "manual-<id>", practice: "practice-<id>")
  placeId: { type: String, required: true, unique: true, index: true },
  name: { type: String, required: true },
  phone: { type: String, required: true, index: true },
  address: String, category: String, city: String,
  rating: Number, reviews: Number,
  hasWebsite: Boolean, website: String, email: String,
  source: { type: String, enum: ['google', 'manual', 'import', 'test', 'practice'], default: 'google' },
  status: { type: String, enum: LEAD_STATUSES, default: 'new', index: true },
  score: { type: Number, default: 0 },            // 0-100 lead quality score (pipeline.scoreLead)
  notes: String,                                   // admin ki note
  callId: String,
  summary: String, transcript: String, structured: Object,
  callbackTime: String,                            // customer ne jo time bola (text/ISO)
  callbackAt: Date,                                // scheduled callback instant (scheduler isi ka wait karta hai)
  nextCallAt: Date,                                // is instant se pehle scheduler is lead ko nahi uthayega
  attempts: { type: Number, default: 0 },
  calledAt: Date,
  lastOutcome: String,
  lastError: String,
  qaScore: Number,                                 // aakhri call ka QA score
  isPractice: { type: Boolean, default: false },   // practice leads scheduler/stats me nahi aate
  history: [{ type: Object }],
}, { timestamps: true }));
Lead.schema.index({ status: 1, nextCallAt: 1 });

/* Admin user: Google login ya email+password, plus TOTP 2FA */
const Admin = mongoose.model('Admin', new mongoose.Schema({
  // googleId hamesha non-null unique hai (password admins ke liye "pwd-<id>")
  googleId: { type: String, required: true, unique: true, index: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
  name: String, avatar: String,
  role: { type: String, enum: ['owner', 'admin', 'viewer'], default: 'admin' },
  authProvider: { type: String, enum: ['google', 'password', 'test'], default: 'google' },
  passwordHash: String,                           // bcrypt hash (sirf password admins)
  twofaEnabled: { type: Boolean, default: false },
  twofaSecret: String,
  tokenVersion: { type: Number, default: 0 },      // badhane par purane sessions mar jaate hain (logout-all)
  active: { type: Boolean, default: true },
  failedLogins: { type: Number, default: 0 },
  lockUntil: Date,
  mustChangePassword: { type: Boolean, default: false },
  invitedBy: String,
  createdAt: { type: Date, default: Date.now },
  lastLogin: Date,
}));

/* Training document: admin ki side se upload kiya gaya training material */
const TrainingDoc = mongoose.model('TrainingDoc', new mongoose.Schema({
  title: { type: String, required: true },
  fileName: String, mimeType: String, size: Number,
  content: { type: String, required: true }, // extracted plain text
  active: { type: Boolean, default: true },
  uploadedBy: String, uploadedAt: { type: Date, default: Date.now },
}));

/* Agent config: admin panel se control hota hai (single doc, key = 'global') */
const AgentConfig = mongoose.model('AgentConfig', new mongoose.Schema({
  key: { type: String, default: 'global', unique: true },
  agencyName: { type: String, default: 'Global Admire Digital Marketing' },
  agentName: { type: String, default: 'Priya' },
  agentPersona: { type: String, default: 'Global Admire ki senior sales executive' },
  dailyCallLimit: { type: Number, default: 60 },
  callStartHour: { type: Number, default: 10 },
  callEndHour: { type: Number, default: 19 },
  callingEnabled: { type: Boolean, default: true },
  maxParallel: { type: Number, default: 2 },
  leadSkipWebsite: { type: Boolean, default: true },
  maxAttempts: { type: Number, default: 3 },          // ek lead par max call koshish
  noAnswerRetryHours: { type: Number, default: 24 },  // no-answer ke baad kitne ghante baad retry
  retryBackoffMinutes: { type: Number, default: 15 }, // technical fail ke baad retry
  staleCallMinutes: { type: Number, default: 10 },    // itne min me webhook na aaye toh call "stale"
  callGapSeconds: { type: Number, default: 90 },      // do call start ke beech minimum gap
  callDays: { type: [Number], default: [1, 2, 3, 4, 5, 6] }, // IST weekday (0=Sunday)
  aiDisclosure: { type: String, enum: ['upfront', 'on_ask'], default: 'upfront' },
  // knowledge overrides (khali = built-in agent-knowledge.js use hoga)
  services: [Object],
  packages: [Object],
  objections: [Object],
  companyFacts: [String],
  extraInstructions: String,
  updatedAt: { type: Date, default: Date.now },
}, { timestamps: true }));

/* Call log: har call ka record - transcript, rounds, QA, outcome */
const CallLog = mongoose.model('CallLog', new mongoose.Schema({
  callId: { type: String, index: true },
  leadId: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead', index: true },
  leadName: String, phone: String,
  mode: { type: String, enum: ['live', 'simulated', 'practice', 'stale'], default: 'live' },
  isPractice: { type: Boolean, default: false },
  startedAt: Date, endedAt: Date, durationSeconds: Number,
  endedReason: String, outcome: { type: String, enum: OUTCOMES },
  transcript: String, summary: String, structured: Object,
  rounds: [Round],
  qa: { score: Number, checks: [QaCheck], stages: [String], _id: false },
  cost: Number,
  orphan: { type: Boolean, default: false }, // lead nahi mila (bahar se aayi call)
}, { timestamps: true }));

/* Audit log: security + admin actions */
const AuditLog = mongoose.model('AuditLog', new mongoose.Schema({
  actor: String, action: String, detail: String, ip: String,
  type: { type: String, default: 'admin' }, // auth | admin | lead | call | security
  at: { type: Date, default: Date.now },
}));

/* Do-Not-Call list: phone number jo kabhi call nahi hoga (status se alag, global guard) */
const Dnc = mongoose.model('Dnc', new mongoose.Schema({
  phone: { type: String, required: true, unique: true, index: true },
  reason: String,
  source: { type: String, enum: ['customer', 'admin', 'import'], default: 'admin' },
  leadName: String,
  addedBy: String,
  at: { type: Date, default: Date.now },
}));

module.exports = { Lead, Admin, TrainingDoc, AgentConfig, CallLog, AuditLog, Dnc, LEAD_STATUSES, OUTCOMES, STAGES };
