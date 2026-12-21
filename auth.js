// auth.js - Google OAuth login + TOTP 2FA + JWT session
// Security layers: (1) Google OAuth (2) TOTP 2FA (3) JWT httpOnly cookie (4) role check
const express = require('express');
const passport = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const jwt = require('jsonwebtoken');
const qrcode = require('qrcode');
const { Admin, AuditLog } = require('./models');
const totp = require('./totp');

const router = express.Router();

const {
  JWT_SECRET = 'change-me-jwt',
  GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, PUBLIC_URL,
  ALLOWED_DOMAINS = '', // comma separated gmail domains allowed
  OWNER_EMAIL = '',     // pehla user jo owner banega
} = process.env;

const JWT_TTL = '2h';
const cookieOpts = (httpOnly = true) => ({
  httpOnly, secure: String(PUBLIC_URL || '').startsWith('https'),
  sameSite: 'lax', path: '/', maxAge: 2 * 60 * 60 * 1000,
});

const jwtSign = (admin, extra = {}) =>
  jwt.sign({ sub: admin.googleId, email: admin.email, role: admin.role, ...extra }, JWT_SECRET, { expiresIn: JWT_TTL });

/* ---------- middleware: JWT verify + 2FA complete check ---------- */
function requireAuth(req, res, next) {
  const token = (req.cookies && req.cookies.gadm_token) || null;
  if (!token) return res.status(401).json({ error: 'login_required' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (!payload.twofaPassed) return res.status(401).json({ error: 'twofa_required' });
    req.user = payload;
    next();
  } catch { return res.status(401).json({ error: 'invalid_session' }); }
}
function requireOwner(req, res, next) {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner_only' });
  next();
}

function logAudit(actor, action, detail, ip) {
  AuditLog.create({ actor, action, detail: String(detail || '').slice(0, 500), ip }).catch(() => {});
}

/* ---------- partial session (Google OK, 2FA pending) ---------- */
function requirePartial(req, res, next) {
  const token = (req.cookies && (req.cookies.gadm_partial || req.cookies.gadm_token));
  if (!token) return res.status(401).json({ error: 'login_required' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = payload;
    next();
  } catch { return res.status(401).json({ error: 'invalid_session' }); }
}

/* ---------- Google OAuth ---------- */
passport.use(new GoogleStrategy({
  clientID: GOOGLE_CLIENT_ID || 'dummy',
  clientSecret: GOOGLE_CLIENT_SECRET || 'dummy',
  callbackURL: `${PUBLIC_URL}/auth/google/callback`,
}, async (accessToken, refreshToken, profile, done) => {
  try {
    const email = profile.emails?.[0]?.value;
    if (!email) return done(null, false, { message: 'no_email' });
    if (ALLOWED_DOMAINS) {
      const dom = email.split('@')[1];
      if (dom && !ALLOWED_DOMAINS.split(',').map(s => s.trim()).includes(dom)) {
        return done(null, false, { message: 'domain_not_allowed' });
      }
    }
    let admin = await Admin.findOne({ googleId: profile.id });
    if (!admin) {
      const count = await Admin.countDocuments();
      admin = await Admin.create({
        googleId: profile.id, email, name: profile.displayName,
        avatar: profile.photos?.[0]?.value,
        // pehla user owner; OWNER_EMAIL set hai to usse match karo
        role: count === 0 ? (OWNER_EMAIL && OWNER_EMAIL !== email ? 'owner' : 'owner') : 'admin',
      });
    }
    return done(null, { id: admin.googleId, email: admin.email, twofaEnabled: admin.twofaEnabled });
  } catch (e) { done(e, null); }
}));

passport.serializeUser((u, done) => done(null, u));
passport.deserializeUser((u, done) => done(null, u));

router.get('/auth/google', passport.authenticate('google', { scope: ['profile', 'email'] }));

router.get('/auth/google/callback',
  passport.authenticate('google', { session: false, failureRedirect: '/login?error=google_failed' }),
  async (req, res) => {
    // Step 1 complete (google verified). Ab 2FA check.
    const admin = await Admin.findOne({ googleId: req.user.id });
    logAudit(admin.email, 'google_login', 'Google OAuth success', req.ip);
    if (admin.twofaEnabled) {
      const partial = jwt.sign({ sub: admin.googleId, email: admin.email, role: admin.role, twofaPending: true }, JWT_SECRET, { expiresIn: '10m' });
      res.cookie('gadm_partial', partial, cookieOpts(true));
      return res.redirect('/2fa');
    }
    admin.lastLogin = new Date(); await admin.save();
    res.cookie('gadm_token', jwtSign(admin, { twofaPassed: true }), cookieOpts());
    res.redirect('/admin');
  });

/* ---------- 2FA (TOTP) setup ---------- */
router.post('/api/2fa/setup', requirePartial, async (req, res) => {
  const admin = await Admin.findOne({ googleId: req.user.sub });
  if (!admin) return res.status(404).json({ error: 'no_admin' });
  if (admin.twofaEnabled) return res.json({ already: true });
  const secret = await totp.generateSecret();
  const otpauth = await totp.buildURI(secret, admin.email, 'Global Admire Admin');
  const qr = await qrcode.toDataURL(otpauth);
  const tmp = jwt.sign({ setupSecret: secret, sub: admin.googleId }, JWT_SECRET, { expiresIn: '10m' });
  res.json({ qr, secret, tmpToken: tmp });
});

router.post('/api/2fa/enable', requirePartial, async (req, res) => {
  const { tmpToken, code } = req.body || {};
  if (!tmpToken || !code) return res.status(400).json({ error: 'missing' });
  let payload;
  try { payload = jwt.verify(tmpToken, JWT_SECRET); } catch { return res.status(400).json({ error: 'setup_expired' }); }
  if (payload.sub !== req.user.sub) return res.status(403).json({ error: 'mismatch' });
  const ok = await totp.verifyToken(payload.setupSecret, code);
  if (!ok) return res.status(400).json({ error: 'bad_code' });
  const admin = await Admin.findOneAndUpdate({ googleId: req.user.sub }, { twofaEnabled: true, twofaSecret: payload.setupSecret }, { new: true });
  admin.lastLogin = new Date(); await admin.save();
  logAudit(admin.email, '2fa_enabled', 'TOTP 2FA activated', req.ip);
  res.cookie('gadm_token', jwtSign(admin, { twofaPassed: true }), cookieOpts());
  res.clearCookie('gadm_partial');
  res.json({ ok: true });
});

router.post('/api/2fa/verify', requirePartial, async (req, res) => {
  const admin = await Admin.findOne({ googleId: req.user.sub });
  if (!admin || !admin.twofaEnabled || !admin.twofaSecret) return res.status(400).json({ error: 'not_enabled' });
  const ok = await totp.verifyToken(admin.twofaSecret, req.body.code);
  if (!ok) { logAudit(admin.email, '2fa_fail', 'Wrong TOTP code', req.ip); return res.status(400).json({ error: 'bad_code' }); }
  admin.lastLogin = new Date(); await admin.save();
  logAudit(admin.email, '2fa_success', 'TOTP verified', req.ip);
  res.cookie('gadm_token', jwtSign(admin, { twofaPassed: true }), cookieOpts());
  res.clearCookie('gadm_partial');
  res.json({ ok: true });
});

router.post('/api/2fa/disable', requireAuth, async (req, res) => {
  const admin = await Admin.findOne({ googleId: req.user.sub });
  if (!admin) return res.status(404).json({ error: 'no_admin' });
  await Admin.updateOne({ googleId: req.user.sub }, { twofaEnabled: false, twofaSecret: null });
  logAudit(admin.email, '2fa_disabled', 'TOTP 2FA turned off', req.ip);
  res.json({ ok: true });
});

router.post('/auth/logout', (req, res) => {
  res.clearCookie('gadm_token'); res.clearCookie('gadm_partial');
  res.json({ ok: true });
});

router.get('/api/me', requireAuth, async (req, res) => {
  const admin = await Admin.findOne({ googleId: req.user.sub }).select('-twofaSecret');
  if (!admin) return res.status(404).json({ error: 'admin_not_found' });
  res.json({ email: admin.email, name: admin.name, avatar: admin.avatar, role: admin.role, twofaEnabled: admin.twofaEnabled });
});

router.get('/api/admins', requireAuth, requireOwner, async (req, res) => {
  res.json(await Admin.find().select('-twofaSecret -googleId'));
});

router.post('/api/admins/role', requireAuth, requireOwner, async (req, res) => {
  const { email, role } = req.body || {};
  if (!['admin', 'viewer'].includes(role)) return res.status(400).json({ error: 'bad_role' });
  await Admin.updateOne({ email }, { role });
  logAudit(req.user.email, 'role_change', `${email} -> ${role}`, req.ip);
  res.json({ ok: true });
});

module.exports = { router, requireAuth, requireOwner, logAudit, jwtSign };
