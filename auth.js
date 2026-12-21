// auth.js - admin auth (v3): email+password (bcrypt) + TOTP 2FA + JWT httpOnly cookie + roles + closed registration
// Rules: naya admin sirf (a) setup/bootstrap se, (b) owner ke invite se, ya (c) OWNER_EMAIL wala pehla Google login se banta hai.
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const express = require('express');
const QRCode = require('qrcode');
const passport = require('passport');
const { Strategy: GoogleStrategy } = require('passport-google-oauth20');
const { Admin, AuditLog } = require('./models');
const TOTP = require('./totp');

const E = () => process.env;
const COOKIE = 'gadm_token';
const OAUTH_COOKIE = 'gadm_oauth';
const SESSION_HOURS = 12;
const RANK = { viewer: 0, admin: 1, owner: 2 };
const MAX_FAILS = 5;
const LOCK_MINUTES = 15;
const BCRYPT_COST = 10;
const router = require('./middleware-security').asyncRouter();

const isTestMode = () => E().TEST_MODE === 'true';
const has = (v) => !!v && !/CHANGE_ME|your[-_]|^dummy$/i.test(v);
const normEmail = (e) => String(e || '').trim().toLowerCase();
const clientIp = (req) => String((req.headers['x-forwarded-for'] || '').split(',')[0] || req.socket?.remoteAddress || '').trim().slice(0, 64);
const isSecure = (req) => req.secure || req.headers['x-forwarded-proto'] === 'https';
const dummyHash = bcrypt.hashSync('dummy-password-for-timing', BCRYPT_COST);

let jwtSecret = null;
let googleReady = false;

/* ---------------- helpers ---------------- */
function passwordProblem(pw) {
  const s = String(pw || '');
  if (s.length < 10) return 'Password kam se kam 10 characters ka ho';
  if (!/[a-zA-Z]/.test(s) || !/\d/.test(s)) return 'Password me kam se kam ek letter aur ek digit ho';
  if (/^(password|123456|qwerty|globaladmire|admire)/i.test(s)) return 'Bahut aasan password - koi aur chuno';
  return null;
}
function genPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const b = crypto.randomBytes(16);
  let s = '';
  for (let i = 0; i < 16; i++) s += chars[b[i] % chars.length];
  return s + '9a'; // letter + digit policy hamesha poori hoti hai
}
function publicAdmin(a) {
  if (!a) return null;
  return { id: String(a._id || a.id), name: a.name, email: a.email, role: a.role, authProvider: a.authProvider,
    twofaEnabled: !!a.twofaEnabled, mustChangePassword: !!a.mustChangePassword, active: a.active !== false,
    lastLogin: a.lastLogin || null, createdAt: a.createdAt || null, viaKey: !!a.viaKey };
}
async function audit(req, action, detail, type = 'admin') {
  try {
    await AuditLog.create({ actor: req?.admin ? (req.admin.email || req.admin.name || String(req.admin._id)) : 'anon', action,
      detail: String(detail || '').slice(0, 500), ip: clientIp(req), type });
  } catch { /* audit fail hone par request nahi rukni chahiye */ }
}

// JWT secret: production me strong secret zaroori, warna har boot par random (dev/test)
function ensureJwtSecret() {
  const strong = (s) => typeof s === 'string' && s.length >= 32 && !/CHANGE_ME|your[-_]/i.test(s);
  if (strong(E().JWT_SECRET)) { jwtSecret = E().JWT_SECRET; return { ok: true, source: 'env' }; }
  if (E().NODE_ENV === 'production' && E().TEST_MODE_ALLOW_PRODUCTION !== 'true') {
    console.error('[auth] FATAL: production me JWT_SECRET kam se kam 32 chars ka random secret hona chahiye (openssl rand -hex 32). Server band ho raha hai.');
    process.exit(1);
  }
  jwtSecret = crypto.randomBytes(48).toString('hex');
  console.warn('[auth] WARNING: JWT_SECRET set nahi hai - is boot ke liye random secret banaya (restart par sab logout honge).');
  return { ok: false, source: 'random' };
}

function signSession(admin, twofaPassed) {
  return jwt.sign({ sub: String(admin._id || admin.id), tv: admin.tokenVersion || 0, role: admin.role, name: admin.name, twofa: !!twofaPassed }, jwtSecret, { expiresIn: `${SESSION_HOURS}h` });
}
function setSessionCookie(req, res, token) {
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: isSecure(req), maxAge: SESSION_HOURS * 3600 * 1000, path: '/' });
}
function issueSession(req, res, admin) {
  setSessionCookie(req, res, signSession(admin, !admin.twofaEnabled));
}

function apiKeyAdmin(req) {
  const key = E().ADMIN_API_KEY;
  if (!has(key)) return null;
  if (req.headers['x-admin-key'] !== key) return null;
  return { _id: 'apikey', id: 'apikey', name: 'API Key', email: 'api-key', role: 'owner', authProvider: 'api', viaKey: true,
    active: true, twofaEnabled: false, mustChangePassword: false, tokenVersion: 0 };
}

/* ---------------- middleware ---------------- */
// router /api/auth par mount hai -> req.path yahan "/change-password" jaisa hota hai (dono shape allow)
const ALLOW_2FA = /^\/(api\/auth\/)?(me|logout|2fa\/verify)$/;
const ALLOW_PW = /^\/(api\/auth\/)?(me|logout|change-password|2fa\/verify)$/;
async function requireAuth(req, res, next) {
  try {
    const keyAdmin = apiKeyAdmin(req);
    if (keyAdmin) { req.admin = keyAdmin; req.session = { viaKey: true }; return next(); }
    const token = req.cookies?.[COOKIE];
    if (!token) return res.status(401).json({ error: 'unauthenticated', message: 'Login zaroori hai' });
    let payload;
    try { payload = jwt.verify(token, jwtSecret); } catch { return res.status(401).json({ error: 'unauthenticated', message: 'Session khatam - dobara login karo' }); }
    const admin = await Admin.findById(payload.sub);
    if (!admin || !admin.active || admin.tokenVersion !== payload.tv) return res.status(401).json({ error: 'unauthenticated', message: 'Session khatam - dobara login karo' });
    req.admin = admin; req.session = payload;
    if (admin.twofaEnabled && !payload.twofa && !ALLOW_2FA.test(req.path)) return res.status(403).json({ error: 'twofa_required', message: '2FA code enter karo' });
    if (admin.mustChangePassword && !ALLOW_PW.test(req.path)) return res.status(403).json({ error: 'must_change_password', message: 'Pehle apna password badlo' });
    next();
  } catch (e) { next(e); }
}
// requireRole('admin') = admin ya owner; requireRole('owner') = sirf owner
function requireRole(minRole) {
  const min = RANK[minRole];
  return (req, res, next) => {
    if (!req.admin) return res.status(401).json({ error: 'unauthenticated' });
    if ((RANK[req.admin.role] ?? -1) < min) return res.status(403).json({ error: 'forbidden', message: `Iske liye ${minRole} role chahiye` });
    next();
  };
}

/* ---------------- boot: secret + owner bootstrap ---------------- */
let setupLock = false;
async function init() {
  const sec = ensureJwtSecret();
  googleReady = has(E().GOOGLE_CLIENT_ID) && has(E().GOOGLE_CLIENT_SECRET) && !!E().PUBLIC_URL;
  if (googleReady) {
    passport.use(new GoogleStrategy({ clientID: E().GOOGLE_CLIENT_ID, clientSecret: E().GOOGLE_CLIENT_SECRET, callbackURL: `${E().PUBLIC_URL}/api/auth/google/callback` },
      (accessToken, refreshToken, profile, done) => done(null, profile)));
  }
  const count = await Admin.countDocuments({});
  if (count === 0 && E().ADMIN_EMAIL && E().ADMIN_PASSWORD) {
    const problem = passwordProblem(E().ADMIN_PASSWORD);
    if (problem) console.error('[auth] ADMIN_PASSWORD policy fail:', problem, '- owner nahi bana; /api/auth/setup use karo');
    else {
      const email = normEmail(E().ADMIN_EMAIL);
      await Admin.create({ googleId: 'pwd-bootstrap', email, name: E().ADMIN_NAME || 'Owner', role: 'owner', authProvider: 'password',
        passwordHash: await bcrypt.hash(E().ADMIN_PASSWORD, BCRYPT_COST), mustChangePassword: true });
      console.log(`[auth] bootstrap owner bana: ${email} (pehli login par password badalna hoga)`);
    }
  }
  return { jwt: sec, googleReady, needsSetup: (await Admin.countDocuments({})) === 0 };
}

/* ---------------- public: methods + setup ---------------- */
router.get('/methods', async (req, res) => {
  const [total, pw] = await Promise.all([Admin.countDocuments({}), Admin.countDocuments({ passwordHash: { $ne: null } })]);
  res.json({ password: pw > 0, google: googleReady, test: isTestMode(), needsSetup: total === 0 });
});

// pehla owner (sirf jab koi admin nahi hai)
router.post('/setup', async (req, res) => {
  if (setupLock) return res.status(409).json({ error: 'Setup already chal raha hai' });
  setupLock = true;
  try {
    if ((await Admin.countDocuments({})) > 0) return res.status(403).json({ error: 'Setup already ho chuka hai - login karo' });
    const name = String(req.body.name || '').trim().slice(0, 80);
    const email = normEmail(req.body.email);
    const problem = passwordProblem(req.body.password);
    if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Naam aur sahi email chahiye' });
    if (problem) return res.status(400).json({ error: problem });
    const admin = await Admin.create({ googleId: 'pwd-setup', email, name, role: 'owner', authProvider: 'password',
      passwordHash: await bcrypt.hash(req.body.password, BCRYPT_COST), mustChangePassword: false });
    issueSession(req, res, admin);
    await audit(req, 'setup_owner', `owner ${email}`);
    return res.json({ ok: true, admin: publicAdmin(admin) });
  } finally { setupLock = false; }
});

/* ---------------- login / logout ---------------- */
router.post('/login', async (req, res) => {
  const email = normEmail(req.body.email);
  const password = String(req.body.password || '');
  if (!email || !password) return res.status(400).json({ error: 'email aur password dono chahiye' });
  const admin = await Admin.findOne({ email });
  if (!admin || !admin.passwordHash) {
    await bcrypt.compare(password, dummyHash); // timing barabar rakho
    await audit(req, 'login_failed', `unknown/no-password email ${email}`, 'auth');
    return res.status(401).json({ error: 'Email ya password galat hai' });
  }
  if (!admin.active) return res.status(403).json({ error: 'Ye account deactivate hai - owner se contact karo' });
  if (admin.lockUntil && admin.lockUntil > new Date()) {
    const mins = Math.ceil((admin.lockUntil - Date.now()) / 60000);
    return res.status(429).json({ error: `Bahut zyada galat koshish - ${mins} minute baad try karo`, retryAfterMinutes: mins });
  }
  const okPw = await bcrypt.compare(password, admin.passwordHash);
  if (!okPw) {
    admin.failedLogins = (admin.failedLogins || 0) + 1;
    if (admin.failedLogins >= MAX_FAILS) { admin.lockUntil = new Date(Date.now() + LOCK_MINUTES * 60000); admin.failedLogins = 0; }
    await admin.save();
    await audit(req, 'login_failed', `galat password ${email}${admin.lockUntil ? ' (locked 15 min)' : ''}`, 'auth');
    if (admin.lockUntil) return res.status(429).json({ error: `Bahut zyada galat koshish - ${LOCK_MINUTES} minute baad try karo`, retryAfterMinutes: LOCK_MINUTES });
    return res.status(401).json({ error: 'Email ya password galat hai' });
  }
  admin.failedLogins = 0; admin.lockUntil = undefined; admin.lastLogin = new Date();
  await admin.save();
  issueSession(req, res, admin);
  await audit(req, 'login', `${email} (${admin.twofaEnabled ? '2FA pending' : 'ok'})`, 'auth');
  res.json({ ok: true, twofaRequired: admin.twofaEnabled, mustChangePassword: admin.mustChangePassword, admin: publicAdmin(admin) });
});

router.post('/logout', async (req, res) => {
  res.clearCookie(COOKIE, { path: '/' });
  await audit(req, 'logout', 'session band', 'auth');
  res.json({ ok: true });
});

// sab devices se logout (tokenVersion badha do)
router.post('/logout-all', requireAuth, async (req, res) => {
  if (req.session?.viaKey) return res.status(400).json({ error: 'API key sessions ke liye nahi' });
  req.admin.tokenVersion = (req.admin.tokenVersion || 0) + 1;
  await req.admin.save();
  res.clearCookie(COOKIE, { path: '/' });
  await audit(req, 'logout_all', `${req.admin.email} ke saare sessions band`, 'auth');
  res.json({ ok: true });
});

// TEST_MODE demo login (browser test / demo ke liye)
router.post('/test-login', async (req, res) => {
  if (!isTestMode()) return res.status(404).json({ error: 'Not found' });
  const role = ['owner', 'admin', 'viewer'].includes(req.body.role) ? req.body.role : 'admin';
  const email = `${role}@demo.globaladmire.test`;
  let admin = await Admin.findOne({ email });
  if (!admin) admin = await Admin.create({ googleId: `test-${role}`, email, name: `Demo ${role}`, role, authProvider: 'test' });
  admin.lastLogin = new Date();
  await admin.save();
  issueSession(req, res, admin);
  await audit(req, 'test_login', `${email}`, 'auth');
  res.json({ ok: true, admin: publicAdmin(admin) });
});

router.get('/me', requireAuth, async (req, res) => {
  res.json({ admin: publicAdmin(req.admin), session: { twofa: !!req.session?.twofa, viaKey: !!req.session?.viaKey }, testMode: isTestMode() });
});

router.post('/change-password', requireAuth, async (req, res) => {
  if (req.session?.viaKey) return res.status(400).json({ error: 'API key ke saath nahi' });
  const { currentPassword, newPassword } = req.body;
  if (req.admin.passwordHash && !(await bcrypt.compare(String(currentPassword || ''), req.admin.passwordHash))) return res.status(400).json({ error: 'Abhi ka password galat hai' });
  if (String(newPassword || '') === String(currentPassword || '')) return res.status(400).json({ error: 'Naya password purane se alag ho' });
  const problem = passwordProblem(newPassword);
  if (problem) return res.status(400).json({ error: problem });
  req.admin.passwordHash = await bcrypt.hash(String(newPassword), BCRYPT_COST);
  req.admin.mustChangePassword = false;
  req.admin.tokenVersion = (req.admin.tokenVersion || 0) + 1;
  req.admin.authProvider = req.admin.authProvider === 'test' ? 'test' : 'password';
  await req.admin.save();
  reissue(req, res, req.admin, !!req.session?.twofa);
  await audit(req, 'change_password', req.admin.email, 'auth');
  res.json({ ok: true });
});

/* ---------------- 2FA (TOTP) ---------------- */
const reissue = (req, res, admin, twofa) => setSessionCookie(req, res, signSession(admin, twofa));
router.post('/2fa/setup', requireAuth, requireRole('admin'), async (req, res) => {
  if (req.session?.viaKey) return res.status(400).json({ error: 'API key ke saath 2FA setup nahi' });
  if (req.admin.twofaEnabled) return res.status(400).json({ error: '2FA already on hai - pehle disable karo' });
  const secret = await TOTP.generateSecret();
  req.admin.twofaSecret = secret;
  await req.admin.save();
  const uri = await TOTP.buildURI(secret, req.admin.email, 'Global Admire Caller');
  const qr = await QRCode.toDataURL(uri, { margin: 0, width: 200 });
  res.json({ ok: true, secret, uri, qr });
});
router.post('/2fa/enable', requireAuth, requireRole('admin'), async (req, res) => {
  if (!req.admin.twofaSecret) return res.status(400).json({ error: 'Pehle 2FA setup karo' });
  if (!(await TOTP.verifyToken(req.admin.twofaSecret, req.body.code))) {
    await audit(req, '2fa_enable_failed', req.admin.email, 'security');
    return res.status(400).json({ error: 'Code galat hai - authenticator app ka 6-digit code dalo' });
  }
  req.admin.twofaEnabled = true;
  req.admin.tokenVersion = (req.admin.tokenVersion || 0) + 1;
  await req.admin.save();
  reissue(req, res, req.admin, true);
  await audit(req, '2fa_enabled', req.admin.email, 'security');
  res.json({ ok: true });
});
// login ka dusra step (2FA on hai, cookie abhi "pending" hai)
router.post('/2fa/verify', requireAuth, async (req, res) => {
  if (!req.admin.twofaEnabled || req.session?.twofa) return res.json({ ok: true, admin: publicAdmin(req.admin) });
  if (!(await TOTP.verifyToken(req.admin.twofaSecret, req.body.code))) {
    await audit(req, '2fa_verify_failed', req.admin.email, 'security');
    return res.status(400).json({ error: 'Code galat hai' });
  }
  reissue(req, res, req.admin, true);
  await audit(req, 'login_2fa_ok', req.admin.email, 'auth');
  res.json({ ok: true, admin: publicAdmin(req.admin) });
});
router.post('/2fa/disable', requireAuth, requireRole('admin'), async (req, res) => {
  if (!req.admin.twofaEnabled) return res.json({ ok: true });
  if (!(await TOTP.verifyToken(req.admin.twofaSecret, req.body.code))) return res.status(400).json({ error: 'Code galat hai - 2FA band karne ke liye sahi code chahiye' });
  req.admin.twofaEnabled = false; req.admin.twofaSecret = undefined;
  req.admin.tokenVersion = (req.admin.tokenVersion || 0) + 1;
  await req.admin.save();
  reissue(req, res, req.admin, true);
  await audit(req, '2fa_disabled', req.admin.email, 'security');
  res.json({ ok: true });
});

/* ---------------- Google login (closed registration) ---------------- */
router.get('/google', (req, res, next) => {
  if (!googleReady) return res.status(404).json({ error: 'Google login configure nahi hai' });
  const state = crypto.randomBytes(16).toString('hex');
  res.cookie(OAUTH_COOKIE, state, { httpOnly: true, sameSite: 'lax', secure: isSecure(req), maxAge: 10 * 60 * 1000, path: '/api/auth' });
  passport.authenticate('google', { scope: ['profile', 'email'], state, session: false })(req, res, next);
});
router.get('/google/callback', (req, res, next) => {
  const expected = req.cookies?.[OAUTH_COOKIE];
  res.clearCookie(OAUTH_COOKIE, { path: '/api/auth' });
  if (!expected || req.query.state !== expected) return res.redirect('/?login=state_mismatch');
  passport.authenticate('google', { session: false }, async (err, profile) => {
    try {
      if (err || !profile) { await audit(req, 'google_failed', String(err?.message || 'no profile'), 'auth'); return res.redirect('/?login=google_failed'); }
      const email = normEmail(profile.emails?.[0]?.value);
      if (!email) return res.redirect('/?login=no_email');
      const name = profile.displayName || profile.name?.givenName || email;
      let admin = await Admin.findOne({ $or: [{ googleId: profile.id }, { email }] });
      if (!admin) {
        const count = await Admin.countDocuments({});
        if (count === 0 && E().OWNER_EMAIL && email === normEmail(E().OWNER_EMAIL)) {
          admin = await Admin.create({ googleId: profile.id, email, name, role: 'owner', authProvider: 'google' });
          await audit(req, 'google_bootstrap_owner', email, 'auth');
        } else {
          await audit(req, 'google_denied', `${email} admin list me nahi`, 'security');
          return res.redirect('/?login=not_invited');
        }
      }
      if (!admin.active) return res.redirect('/?login=inactive');
      // invited/password admin pehli baar Google se aaya -> account link (Google ne email verify kiya hai)
      if (admin.googleId !== profile.id && /^(pwd|test)-/.test(admin.googleId)) {
        admin.googleId = profile.id; admin.mustChangePassword = false;
      }
      admin.lastLogin = new Date();
      await admin.save();
      issueSession(req, res, admin);
      await audit(req, 'login_google', email, 'auth');
      res.redirect('/');
    } catch (e) { next(e); }
  })(req, res, next);
});

/* ---------------- Team management (owner) ---------------- */
const emailRx = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const activeOwners = () => Admin.countDocuments({ role: 'owner', active: true });
router.get('/admins', requireAuth, requireRole('admin'), async (req, res) => {
  const admins = await Admin.find().sort({ createdAt: 1 });
  res.json({ admins: admins.map(a => ({ ...publicAdmin(a), hasPassword: !!a.passwordHash })), activeOwners: await activeOwners() });
});
router.post('/admins/invite', requireAuth, requireRole('owner'), async (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 80);
  const email = normEmail(req.body.email);
  const role = ['admin', 'viewer'].includes(req.body.role) ? req.body.role : 'admin';
  if (!name || !emailRx.test(email)) return res.status(400).json({ error: 'Naam aur sahi email chahiye' });
  if (await Admin.findOne({ email })) return res.status(409).json({ error: 'Is email ka admin already hai' });
  const tempPassword = genPassword();
  const admin = await Admin.create({ googleId: `pwd-${crypto.randomUUID()}`, email, name, role, authProvider: 'password',
    passwordHash: await bcrypt.hash(tempPassword, BCRYPT_COST), mustChangePassword: true, invitedBy: req.admin.email || 'api-key' });
  await audit(req, 'admin_invite', `${email} as ${role}`, 'admin');
  res.json({ ok: true, admin: publicAdmin(admin), tempPassword }); // temp password sirf ek baar
});
const updateAdmin = async (req, res) => {
  const target = await Admin.findById(req.params.id);
  if (!target) return res.status(404).json({ error: 'Admin nahi mila' });
  const changes = [];
  if (req.body.role !== undefined && req.body.role !== target.role) {
    if (!['owner', 'admin', 'viewer'].includes(req.body.role)) return res.status(400).json({ error: 'Galat role' });
    if (target.role === 'owner' && req.body.role !== 'owner' && (await activeOwners()) <= 1) return res.status(409).json({ error: 'Aakhri active owner ki role nahi badal sakte' });
    changes.push(`role ${target.role}->${req.body.role}`); target.role = req.body.role;
  }
  if (req.body.active !== undefined) {
    const active = req.body.active === true || req.body.active === 'true';
    if (!active) {
      if (String(target._id) === String(req.admin._id)) return res.status(409).json({ error: 'Khud ko deactivate nahi kar sakte' });
      if (target.role === 'owner' && (await activeOwners()) <= 1) return res.status(409).json({ error: 'Aakhri active owner ko deactivate nahi kar sakte' });
      target.tokenVersion = (target.tokenVersion || 0) + 1;
    }
    changes.push(`active ${active}`); target.active = active;
  }
  if (req.body.resetSessions) { target.tokenVersion = (target.tokenVersion || 0) + 1; changes.push('sessions reset'); }
  if (!changes.length) return res.status(400).json({ error: 'Kuch change nahi diya' });
  await target.save();
  await audit(req, 'admin_update', `${target.email}: ${changes.join(', ')}`, 'admin');
  res.json({ ok: true, admin: publicAdmin(target) });
};
router.patch('/admins/:id', requireAuth, requireRole('owner'), updateAdmin);
// DELETE = deactivate (soft) + sessions band
router.delete('/admins/:id', requireAuth, requireRole('owner'), (req, res) => { req.body = { active: false }; return updateAdmin(req, res); });
router.post('/admins/:id/reset-password', requireAuth, requireRole('owner'), async (req, res) => {
  const target = await Admin.findById(req.params.id);
  if (!target) return res.status(404).json({ error: 'Admin nahi mila' });
  if (String(target._id) === String(req.admin._id)) return res.status(400).json({ error: 'Apna password Security page se badlo' });
  const tempPassword = genPassword();
  target.passwordHash = await bcrypt.hash(tempPassword, BCRYPT_COST);
  target.mustChangePassword = true; target.lockUntil = undefined; target.failedLogins = 0;
  target.tokenVersion = (target.tokenVersion || 0) + 1;
  await target.save();
  await audit(req, 'admin_password_reset', target.email, 'admin');
  res.json({ ok: true, tempPassword });
});
router.post('/admins/:id/reset-2fa', requireAuth, requireRole('owner'), async (req, res) => {
  const target = await Admin.findById(req.params.id);
  if (!target) return res.status(404).json({ error: 'Admin nahi mila' });
  target.twofaEnabled = false; target.twofaSecret = undefined;
  target.tokenVersion = (target.tokenVersion || 0) + 1;
  await target.save();
  await audit(req, 'admin_2fa_reset', target.email, 'security');
  res.json({ ok: true });
});

module.exports = { router, init, requireAuth, requireRole, audit, ensureJwtSecret, apiKeyAdmin, isTestMode, publicAdmin, passwordProblem, genPassword, has };
