// models.js - Mongoose schemas (Global Admire AI Sales Caller)
const mongoose = require('mongoose');

/* Lead: Google Places se aaya business */
const Lead = mongoose.model('Lead', new mongoose.Schema({
  placeId: { type: String, unique: true, index: true },
  name: String, phone: String, address: String, category: String, city: String,
  rating: Number, reviews: Number, hasWebsite: Boolean,
  status: { type: String, default: 'new', index: true },
  // new|calling|called|interested|not_interested|callback|dnc|failed|no_answer
  callId: String, summary: String, transcript: String, structured: Object,
  callbackTime: String, attempts: { type: Number, default: 0 }, calledAt: Date,
  nextFollowUp: Date,
  history: [{ type: Object }],
}, { timestamps: true }));

/* Admin user: Google login + 2FA */
const Admin = mongoose.model('Admin', new mongoose.Schema({
  googleId: { type: String, unique: true, index: true },
  email: { type: String, unique: true, required: true, index: true },
  name: String, avatar: String,
  role: { type: String, default: 'admin' }, // owner|admin|viewer
  twofaEnabled: { type: Boolean, default: false },
  twofaSecret: String, // encrypted otpauth URL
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

/* Agent config: admin panel se control hota hai */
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
  services: [String],
  packages: [Object],
  companyFacts: [String],
  extraInstructions: String,
  updatedAt: { type: Date, default: Date.now },
}, { timestamps: true }));

/* Call log: har call ka record */
const CallLog = mongoose.model('CallLog', new mongoose.Schema({
  callId: String, leadId: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead' },
  leadName: String, phone: String,
  startedAt: Date, endedAt: Date, durationSeconds: Number,
  endedReason: String, outcome: String,
  transcript: String, summary: String, structured: Object,
  cost: Number,
}, { timestamps: true }));

/* Audit log: security + admin actions */
const AuditLog = mongoose.model('AuditLog', new mongoose.Schema({
  actor: String, action: String, detail: String, ip: String,
  at: { type: Date, default: Date.now },
}));

module.exports = { Lead, Admin, TrainingDoc, AgentConfig, CallLog, AuditLog };
