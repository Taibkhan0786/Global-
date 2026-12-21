// time.js - IST (Asia/Kolkata) helpers. IST fixed UTC+5:30 hai (koi DST nahi),
// isliye UTC arithmetic se exact wall-clock nikaal sakte hain - server timezone par depend nahi karta.
const TZ = 'Asia/Kolkata';
const OFFSET_MS = 5.5 * 60 * 60 * 1000;

// IST wall-clock fields of an instant
function istWall(d = new Date()) {
  const w = new Date(d.getTime() + OFFSET_MS);
  return {
    y: w.getUTCFullYear(), mo: w.getUTCMonth(), da: w.getUTCDate(),
    h: w.getUTCHours(), mi: w.getUTCMinutes(), s: w.getUTCSeconds(), dow: w.getUTCDay(),
  };
}

// aaj ki IST midnight ka instant (daily limit count isi se hota hai)
function istDayStart(d = new Date()) {
  const p = istWall(d);
  return new Date(Date.UTC(p.y, p.mo, p.da) - OFFSET_MS);
}

// IST wall time (year/month/day/hour/minute) ko instant me badlo
function istAt(y, mo, da, h = 0, mi = 0) {
  return new Date(Date.UTC(y, mo, da, h, mi) - OFFSET_MS);
}

// istWall output se instant wapas banana
function istFromWall(p, h = p.h, mi = p.mi) {
  return istAt(p.y, p.mo, p.da, h, mi);
}

// calendar me "tomorrow at HH:MM IST" (month/year rollover Date.UTC khud handle karta hai)
function istNextDayAt(d, h, mi, daysAhead = 1) {
  const p = istWall(d);
  return istAt(p.y, p.mo, p.da + daysAhead, h, mi);
}

// hour boundaries IST me compare karo: start inclusive, end exclusive
function isWithinHours(d, startHour, endHour) {
  const { h } = istWall(d);
  if (startHour <= endHour) return h >= startHour && h < endHour;
  return h >= startHour || h < endHour; // raat ke across window (jaise 20 -> 2)
}

// "YYYY-MM-DD" IST date key (per-day grouping ke liye)
function istDayKey(d = new Date()) {
  const p = istWall(d);
  return `${p.y}-${String(p.mo + 1).padStart(2, '0')}-${String(p.da).padStart(2, '0')}`;
}

// human readable IST string: "21 Dec 2026, 7:30 pm"
function fmtIst(d) {
  if (!d) return '';
  const t = d instanceof Date ? d : new Date(d);
  if (isNaN(t)) return String(d);
  const p = istWall(t);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const ampm = p.h >= 12 ? 'pm' : 'am';
  const h12 = p.h % 12 === 0 ? 12 : p.h % 12;
  return `${p.da} ${months[p.mo]} ${p.y}, ${h12}:${String(p.mi).padStart(2, '0')} ${ampm} IST`;
}

module.exports = { TZ, istWall, istDayStart, istAt, istFromWall, istNextDayAt, isWithinHours, istDayKey, fmtIst };
