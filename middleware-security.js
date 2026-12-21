// middleware-security.js - security headers, origin check (CSRF defence), in-memory rate limiter, JSON error handler
const E = () => process.env;

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  // single-file admin panel (inline CSS/JS, koi external resource nahi)
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  if (E().NODE_ENV === 'production') res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (req.path.startsWith('/api/') || req.path.startsWith('/webhook/')) res.setHeader('Cache-Control', 'no-store');
  next();
}

function clientIp(req) {
  return String((req.headers['x-forwarded-for'] || '').split(',')[0] || req.socket?.remoteAddress || '').trim().slice(0, 64);
}

// cookie-auth state-changing requests ka Origin host Host/PUBLIC_URL se match ho (CSRF defence; sameSite=lax ke upar extra layer)
function originCheck(req, res, next) {
  if (SAFE_METHODS.has(req.method)) return next();
  const origin = req.headers.origin;
  if (!origin) return next(); // curl / API clients / same-origin requests without Origin header
  try {
    const allowed = new Set();
    if (req.headers.host) allowed.add(String(req.headers.host).toLowerCase());
    if (E().PUBLIC_URL) allowed.add(new URL(E().PUBLIC_URL).host.toLowerCase());
    if (allowed.has(new URL(origin).host.toLowerCase())) return next();
  } catch { /* bad origin URL */ }
  return res.status(403).json({ error: 'origin_mismatch', message: 'Request unknown origin se aaya' });
}

// fixed-window rate limiter (per key, in-memory). skip(req) true -> count nahi hota
function rateLimit({ windowMs = 60000, max = 60, key = clientIp, skip = () => false, message } = {}) {
  const buckets = new Map();
  return (req, res, next) => {
    if (skip(req)) return next();
    const k = key(req);
    const now = Date.now();
    let b = buckets.get(k);
    if (!b || now - b.start >= windowMs) {
      if (buckets.size > 5000) for (const [bk, bv] of buckets) if (now - bv.start >= windowMs) buckets.delete(bk);
      b = { start: now, count: 0 };
      buckets.set(k, b);
    }
    b.count++;
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - b.count)));
    if (b.count > max) {
      const retryAfterSeconds = Math.ceil((b.start + windowMs - now) / 1000);
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({ error: 'rate_limited', message: message || 'Bahut zyada requests - thodi der baad try karo', retryAfterSeconds });
    }
    next();
  };
}

// Express 4 async handlers: rejected promise -> errorHandler tak jaye (router methods + Router.use dono wrap hote hain)
const _Router = require('express').Router;
const wrapAsync = (h) => (typeof h === 'function' && h.length < 4 ? (req, res, next) => Promise.resolve(h(req, res, next)).catch(next) : h);
function asyncRouter() {
  const r = _Router();
  for (const m of ['get', 'post', 'put', 'patch', 'delete', 'all']) {
    const orig = r[m].bind(r);
    r[m] = (...args) => orig(...args.map(wrapAsync));
  }
  return r;
}
const _use = _Router.prototype.use;
_Router.prototype.use = function (...args) { return _use.apply(this, args.map(wrapAsync)); };

// JSON error handler (production me stack hide)
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  let status = Number(err.status || err.statusCode) || 500;
  let message = err.message || 'Server error';
  if (err.code === 'LIMIT_FILE_SIZE') { status = 413; message = 'File bahut badi hai (max 8 MB)'; }
  else if (err.type === 'entity.too.large' || err.code === 'entity.too.large') { status = 413; message = 'Request body bahut badi hai (max 1 MB)'; }
  else if (err.type === 'entity.parse.failed') { status = 400; message = 'Invalid JSON body'; }
  else if (status >= 500) console.error('[error]', req.method, req.url, err);
  res.status(status).json({ error: message,
    ...(status < 500 && err.extra ? err.extra : {}), ...(E().NODE_ENV === 'production' ? {} : { stack: status >= 500 ? String(err.stack).split('\n').slice(0, 3) : undefined }) });
}

module.exports = { securityHeaders, originCheck, rateLimit, errorHandler, clientIp, asyncRouter };
