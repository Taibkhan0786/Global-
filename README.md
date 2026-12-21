# Global Admire — AI Sales Caller (v3)

Global Admire Digital Marketing (Mancherial, Telangana) ka AI sales caller: leads dhoondta hai (Google Places),
call karta hai (Vapi + OpenAI + ElevenLabs, Hinglish "Priya" persona), 7-stage sales baat-cheet karta hai,
objections handle karta hai, follow-up schedule karta hai — aur sab kuch ek admin panel se control hota hai.

> Company: globaladmire.in · +91 93815 28832 · Node.js 20+ · Express 4 · Mongoose 8 · koi build step nahi

## v3 me naya kya hai (v2 ke against)

| Area | v2 | v3 |
|---|---|---|
| Conversation | Fixed script, stages ka record nahi | 7-stage engine (`greeting → permission → discovery → pitch → objection → close → wrapup`), har round ka intent + stage, QA score |
| Rounds | Transcript only | Round-by-round replay, `roundOk` check, applicable-only QA scoring |
| Customer types | 1 simulated reply | 11 personas (interested, busy, price_shopper, ai_skeptic, think_about_it, not_interested, dnd, angry, hangup, no_answer, voicemail) + Call Studio |
| Scheduler | Basic cron | Retry/backoff (busy 2h, no-answer 24h, fail 15 min), stale-call reaper, IST daily limit, DNC guard, calling window + weekdays, parallel limit, call gap |
| Login | Google OAuth only | Email + password (lockout 5/15 min), TOTP 2FA, roles owner/admin/viewer, owner invite (one-time temp password), logout-all, closed registration |
| Admin panel | 7 pages, desktop only | 11-page single-file SPA, mobile responsive, live SSE refresh, CSV export, DNC import, pipeline health (8 checks), audit log |
| Training | DOCX/TXT/PDF | TXT/MD/HTML/PDF/DOCX (8 MB), knowledge overrides, prompt preview |
| Tests | 22 e2e | 237 unit + 141 e2e + 91 pipeline smoke + 11-persona simulator smoke |

## Quick start

```bash
npm install
cp .env.example .env     # values bharo (ya sirf TEST_MODE=true rakho)
npm start                # http://localhost:3000
```

Pehla kholne par **setup page** aata hai (sirf tab jab koi admin nahi hai) — wahan owner account banao.
Ya `.env` me `ADMIN_EMAIL` + `ADMIN_PASSWORD` + `ADMIN_NAME` do, to boot par owner ban jata hai
(password policy: min 10 chars, letter + digit; pehle login par change karna padta hai).

**Bina kisi API key ke test (TEST_MODE=true):** leads mock aate hain, calls simulated hoti hain,
DB in-memory MongoDB hota hai (restart par reset) aur login page par demo login (owner / admin / viewer) milta hai.

## Admin panel (11 pages)

Dashboard (KPIs, funnel, per-day chart, live SSE) · Leads (find, add, search, filter, CSV export, drawer me persona/notes/status/callback/history) ·
Call Logs (round replay + QA checklist) · Call Studio (kisi bhi lead par persona chun kar simulated call) ·
Train Agent (upload + prompt preview) · Knowledge (services/packages/discovery questions overrides) ·
Config (agent, calling window, limits, AI disclosure) · Team (invite, role, reset password/2FA) ·
Security (2FA setup QR, sessions) · Pipeline (health checks, force tick, follow-ups) · DNC (list, add, import, remove).

## Sales engine

- **Stages:** greeting → permission → discovery → pitch → objection → close → wrapup. Har agent line ek stage hoti hai;
  customer reply ka intent classifier nikalta hai aur planner agla stage decide karta hai.
- **AI disclosure:** config `aiDisclosure` = `upfront` (default — call ke shuru me agent batata hai ki wo AI hai) ya `on_ask`.
- **Objection handling:** price, "AI se baat nahi", "soch ke bataunga", busy, not-interested — sabka alag response.
- **Close:** consultation time / WhatsApp preference lena, callback time parse karna ("kal shaam 4 baje", "aaj dopahar 2").
- **QA score:** sirf applicable checks count hote hain (permission liya? discovery kiya? price bataya? disclosure hua? ...).

## Scheduler (IST)

| Setting | Default | Matlab |
|---|---|---|
| dailyCallLimit | 60 | IST din me max calls (CallLog count se) |
| callStartHour / callEndHour | 10 / 19 | Calling window (IST) |
| callDays | [1–6] | Mon–Sat (0 = Sunday) |
| maxParallel | 2 | Ek saath kitni calls |
| callGapSeconds | 90 | Do call start ke beech gap |
| maxAttempts | 3 | Ek lead par max koshish |
| noAnswerRetryHours | 24 | No-answer ke baad retry |
| retryBackoffMinutes | 15 | Technical fail ke baad retry |
| staleCallMinutes | 10 | Webhook na aaye to call "stale" mark |
| leadSkipWebsite | true | Website wale leads skip |

Sab admin panel → Config se badal sakte hote hain (DB me save hota hai, env se nahi).

## Auth & security

- Email + password (bcrypt cost 10), 5 galat koshish par 15 min lock, password policy (min 10 chars, letter + digit, common words rejected).
- TOTP 2FA (Google Authenticator / Authy) — optional, admin role se upar enable.
- Roles: **owner** (sab kuch: invite, tick, config), **admin** (leads/calls/DNC/training/knowledge), **viewer** (read-only).
- JWT httpOnly cookie (12 h, sameSite=lax), `tokenVersion` se logout-all, `X-Admin-Key` header se API access.
- Origin check, security headers (CSP, X-Frame-Options, nosniff, HSTS in production), in-memory rate limits, audit log.
- Registration closed hai — naya admin sirf owner ke invite se banta hai (one-time temp password, pehle login par change).

## .env keys

| Key | Zaroori | Kaam |
|---|---|---|
| `PORT` | nahi | Default 3000 |
| `NODE_ENV` | nahi | `production` me HSTS on, TEST_MODE par guard |
| `MONGODB_URI` | prod me haan | Nahi hai to in-memory MongoDB (reset on restart) |
| `JWT_SECRET` | haan | Min 32 chars random (`openssl rand -hex 32`) |
| `PUBLIC_URL` | deploy par | Vapi webhook + Google callback base |
| `TEST_MODE` | nahi | `true` = mock leads + simulated calls + demo login |
| `TEST_MODE_ALLOW_PRODUCTION` | nahi | Production me bhi TEST_MODE allow karna ho to `true` |
| `SCHEDULER_INTERVAL_MS` | nahi | Scheduler tick (min 5000, default 60000) |
| `LOGIN_RATE_LIMIT` / `AUTH_RATE_LIMIT` / `API_RATE_LIMIT` | nahi | Per-minute limits (10 / 20–120 / 900) |
| `ADMIN_API_KEY` | nahi | `X-Admin-Key` header (integration ke liye) |
| `ADMIN_EMAIL` `ADMIN_PASSWORD` `ADMIN_NAME` | nahi | Boot par pehla owner banao |
| `OWNER_EMAIL` | nahi | Is email ka pehla Google login owner banega |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | nahi | Google OAuth login (optional) |
| `GOOGLE_PLACES_KEY` | live calls ke liye | Leads (Places API New) |
| `VAPI_API_KEY` `VAPI_PHONE_NUMBER_ID` | live calls ke liye | Voice calls |
| `VAPI_WEBHOOK_SECRET` | recommended | Webhook signature (`X-Vapi-Secret` header) |
| `VAPI_STRUCTURED_OUTPUT_ID` | nahi | Vapi structured output id (optional) |
| `OPENAI_MODEL` | nahi | Default `gpt-4o` |
| `ELEVENLABS_VOICE_ID` | live voice | ElevenLabs voice |
| `TELEGRAM_BOT_TOKEN` `TELEGRAM_CHAT_ID` | nahi | Interested/callback notifications |

## API (session cookie ya `X-Admin-Key`)

```
GET  /health
POST /api/auth/setup | login | logout | logout-all | test-login | change-password
GET  /api/auth/methods | me | admins            POST /api/auth/2fa/setup | enable | verify | disable
POST /api/auth/admins/invite                     PATCH/DELETE /api/auth/admins/:id   POST .../reset-password | reset-2fa
GET  /api/stats    GET /api/leads (status, q, page, limit)    GET /api/leads/export.csv    GET /api/leads/:id
POST /api/leads/find | /api/leads    PATCH /api/leads/:id    DELETE /api/leads/:id    POST /api/leads/:id/call
GET/POST /api/dnc    POST /api/dnc/import    DELETE /api/dnc/:id
GET  /api/calls | /api/calls/:id    DELETE /api/calls/:id
GET  /api/pipeline/health    POST /api/pipeline/tick | followups | notify-test
GET  /api/system/info    GET /api/simulate/personas    POST /api/simulate | simulate/practice
GET  /api/audit    GET /api/events (SSE)
POST /api/train/upload (multipart: file, title)    GET /api/train/docs
POST /webhook/vapi (Vapi server messages; `X-Vapi-Secret` = VAPI_WEBHOOK_SECRET)
```

## Tests

```bash
npm test              # unit 237 + e2e 141 checks
npm run test:pipeline # 91 checks: scheduler, retry, reaper, DNC, webhook shapes
npm run test:sim      # 11 personas ke simulated calls, rounds + QA checks
```

E2E apna server khud spawn karta hai (TEST_MODE, random port) — pehle se kuch chalane ki zaroorat nahi.

## Deploy

- **Render / Railway / VPS:** `npm start`, env vars bharo, `PUBLIC_URL` set karo.
- **Docker:** `docker-compose up -d` (app + Mongo 7).
- Vapi dashboard me server message webhook: `https://<PUBLIC_URL>/webhook/vapi`, secret header `X-Vapi-Secret`.
- Telegram test: Pipeline page par "Notify test" (`POST /api/pipeline/notify-test`).

## Files

```
server.js              Express app, middleware order, scheduler start, webhook mount
routes.js              /api routes (leads, calls, DNC, pipeline, simulate, audit, SSE)
auth.js                Email/password, lockout, 2FA, roles, invite, JWT
pipeline.js            Lead finder, Vapi payload, webhook parsing, scheduler, retries, health
conversation.js        7-stage engine: planner, intent classifier, QA scoring, callback parser
simulator.js           11 customer personas ka simulated conversation
agent-knowledge.js     Company facts, 11 services, 3 packages, discovery questions
train.js               Training docs (TXT/MD/HTML/PDF/DOCX) → knowledge text
models.js              Mongoose models (Lead, Admin, TrainingDoc, AgentConfig, CallLog, AuditLog, Dnc)
time.js                IST helpers (day start, day key, calling hours)
middleware-security.js Headers, rate limit, origin check, error handler
public/index.html      Admin panel SPA (single file, no external libs)
test-unit.js test-e2e.js scripts/smoke-*.js   Tests
```

## Compliance notes

- Sirf Indian mobile numbers (+91) call hote hain; "DND / not interested" bolne par kabhi dobara call nahi.
- Agent AI hai to honestly batata hai (`aiDisclosure`, default `upfront`); guaranteed ranking ka promise nahi.
- Call window 10:00–19:00 IST, Mon–Sat (configurable).
- Live Vapi / Google Places / ElevenLabs abhi mock se test hue hain — real keys ke saath ek test call zaroor karo.
