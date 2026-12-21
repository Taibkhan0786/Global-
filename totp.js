// totp.js - otplib v13 compatible TOTP helper (async API with plugins)
const otplib = require('otplib');

const crypto = new otplib.NobleCryptoPlugin();
const base32 = new otplib.ScureBase32Plugin();

async function generateSecret() {
  return otplib.generateSecret({ crypto, base32 });
}

async function generateToken(secret) {
  return otplib.generate({ secret, crypto, base32 });
}

// returns { valid }
async function verifyToken(secret, token) {
  const r = await otplib.verify({ token: String(token || ''), secret, crypto, base32 });
  return r && r.valid === true;
}

// otpauth:// URI for Google Authenticator QR
async function buildURI(secret, label, issuer) {
  return otplib.generateURI({ secret, label, issuer, crypto, base32 });
}

module.exports = { generateSecret, generateToken, verifyToken, buildURI };
