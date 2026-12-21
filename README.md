# Global Admire — AI Sales Caller Agent

**Global Admire Digital Marketing** (Mancherial, Telangana) ka autonomous AI sales agent:
khud leads dhoondta hai (Google Places), khud call karta hai (Vapi + ElevenLabs),
follow-up leta hai, services/packages ki pitch deta hai — sab **Hinglish** mein.

> Company: [globaladmire.in](https://globaladmire.in) · Globaladmire1@gmail.com · +91 93815 28832

## Features

### Sales pipeline (automatic)
- **Lead finder** — Google Places (New) API se local businesses (bina website wale) nikalta hai
- **AI caller** — Vapi + GPT-4o + ElevenLabs voice (Hinglish, "Priya" persona) calls par jaata hai
- **Sales brain** — 11 Global Admire services, 3 packages, call-flow, objection handling, follow-up rules
- **Follow-ups** — callback time par dobara call, 24h interested-lead follow-up, DND list
- **Notifications** — interested/callback leads Telegram par
- **Cron** — Mon–Sat 10:00–19:00 IST, har 2 min ek call, daily limit + parallel limit

### Security
- **Google OAuth 2.0 login** (password kahin store nahi hota)
- **2FA (TOTP)** — Google Authenticator / Authy, QR setup ke saath
- **JWT httpOnly session** (2h) + role-based access (owner / admin / viewer)
- **Rate limiting** — 120 req/min; 2FA par 5 attempts / 5 min
- **Security headers** — CSP, X-Frame-Options, HSTS, nosniff
- **Audit log** — har admin action ka record (owner visibility)

### Admin panel (`/admin`)
- 📊 Dashboard — stats, agent ON/OFF, hot leads
- 📞 Leads — Google Places search, manual call, status change, DNC
- 🎧 Call logs — transcripts + outcomes
- 🎓 **Train Agent** — DOCX / TXT / MD / PDF upload karo, agent usko har call mein use karega
- ⚙️ Agent Config — name, persona, call hours, limits, extra instructions
- 🛡️ Audit log · 🔐 Security status

## Quick start

```bash
npm install
cp .env.example .env   # keys bharo (ya TEST_MODE=true karke bina keys test karo)
npm start             # http://localhost:4000
```

**TEST_MODE=true** (default in `.env.example`) ke saath bina kisi API keys ke
poora pipeline test ho sakta hai (mock leads, simulated calls, test admin seeded).
`gh`/browser se `/admin` kholo ya `node test-e2e.js` chalao (22 automated tests).

## .env keys

| Key | Kahan se | Kaam |
|---|---|---|
| `GOOGLE_CLIENT_ID/SECRET` | Google Cloud Console → OAuth client | Admin panel login |
| `GOOGLE_PLACES_KEY` | Google Cloud → "Places API (New)" | Lead finding |
| `VAPI_API_KEY`, `VAPI_PHONE_NUMBER_ID` | vapi.ai (Indian number import) | AI voice calls |
| `ELEVENLABS_VOICE_ID` | elevenlabs.io (Hindi-friendly female voice) | Voice |
| `TELEGRAM_BOT_TOKEN/CHAT_ID` | @BotFather | Lead notifications |
| `MONGO_URI` | Atlas ya local | Database |
| `PUBLIC_URL` | deploy URL | OAuth callback + Vapi webhook |
| `OWNER_EMAIL` | aapki email | Pehla login owner banta hai |
| `JWT_SECRET` | random long string | Session signing |
| `ADMIN_KEY` | random string | Legacy API-key integration |

**Deploy ke baad pehla Google login ~ owner role milta hai** (us email se karo jo `OWNER_EMAIL` mein hai).

## API (session ya `x-admin-key` header)

```
POST /api/find-leads        {category, city, maxPages}
GET  /api/leads?status=interested
POST /api/call-now/:id
POST /api/lead/status       {id, status}
POST /api/dnc               {phone}
GET  /api/stats · /api/calls · /api/audit (owner)
POST /api/train/upload      (multipart: file, title)
GET  /api/train/docs · /api/agent/config · /api/me
POST /webhook/vapi          (Vapi webhook - public)
GET  /health
```

## Files

```
server.js              Express app, routes, crons, TEST_MODE hooks
pipeline.js            Lead finder + AI caller + webhook processing
agent-knowledge.js     Global Admire company facts, services, packages, scripts
auth.js                Google OAuth + TOTP 2FA + JWT sessions
totp.js                otplib v13 TOTP helper
train.js               Train Agent (DOCX/TXT/PDF upload → knowledge)
models.js              Mongoose models (Lead, Admin, TrainingDoc, AgentConfig, CallLog, AuditLog)
middleware-security.js Headers + rate limiting
public/index.html     Admin panel SPA
test-e2e.js            22 automated tests
Dockerfile / docker-compose.yml   Docker deploy
```

## Deploy

- **Render/Railway**: repo connect karo, `npm start`, env vars bharo, `PUBLIC_URL` set karo
- **Docker**: `docker-compose up` (Mongo included)
- Vapi dashboard mein webhook `https://<PUBLIC_URL>/webhook/vapi` confirm karo

## Test

```bash
npm start &
node test-e2e.js   # 22/22 pass hona chahiye
```

## Compliance notes

- Sirf Indian mobile numbers (+91) call hote hain; Sunday calls nahi
- "Not interested / DND" bolne par kabhi dobara call nahi
- Agent AI ho toh honestly batata hai; guaranteed ranking ka promise nahi karta
- Call window 10:00–19:00 IST (configurable) — kisi ke inconvenient time par call nahi
