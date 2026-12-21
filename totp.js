// totp.js - otplib v13 compatible TOTP helper (v3: generateSecret sync hai, generate/verify async)
const otplib = require('otplib');

async function generateSecret() {
  return otplib.generateSecret();
}

async function generateToken(secret) {
  return otplib.generate({ secret });
}

// returns true/false
async function verifyToken(secret, token) {
  try {
    const r = await otplib.verify({ token: String(token || '').replace(/\s+/g, ''), secret });
    return !!(r && r.valid === true);
  } catch { return false; }
}

// otpauth:// URI for Google Authenticator QR
async function buildURI(secret, label, issuer) {
  try {
    return otplib.generateURI({ secret, label, issuer });
  } catch {
    // fallback: standard otpauth URI khud banao
    return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(label)}?secret=${encodeURIComponent(secret)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
  }
}

module.exports = { generateSecret, generateToken, verifyToken, buildURI };
