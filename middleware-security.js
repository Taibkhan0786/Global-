// middleware-security.js - security headers, rate limit, brute-force protection
const RATE = {}; // simple in-memory rate limiter

function helmetish(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('X-Powered-By', '');
  if (String(process.env.PUBLIC_URL || '').startsWith('https')) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com data:; script-src 'self' 'unsafe-inline'; connect-src 'self' https://api.vapi.ai https://api.telegram.org;");
  next();
}

// rate limit: 120 req/min per IP, 2FA verify par 5/5min (brute force se bachne ke liye)
function rateLimiter(max = 120, windowMs = 60000) {
  return (req, res, next) => {
    const ip = req.ip || 'unknown';
    const now = Date.now();
    const verifyKey = `v${ip}`;
    // login/2fa endpoints par extra strict (5 attempts per 5 minutes)
    if (req.path === '/api/2fa/verify' || req.path === '/api/2fa/enable') {
      RATE[verifyKey] = (RATE[verifyKey] || []).filter(t => now - t < 300000);
      if (RATE[verifyKey].length >= 5) return res.status(429).json({ error: 'too_many_attempts' });
      RATE[verifyKey].push(now);
    }
    RATE[ip] = (RATE[ip] || []).filter(t => now - t < windowMs);
    if (RATE[ip].length >= max) return res.status(429).json({ error: 'rate_limited' });
    RATE[ip].push(now);
    next();
  };
}

module.exports = helmetish;
module.exports.rateLimiter = rateLimiter;
