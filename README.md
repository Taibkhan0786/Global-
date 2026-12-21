# Global Admire — AI Sales Caller (v4)

Global Admire Digital Marketing (Mancherial, Telangana) ka AI sales caller: leads dhoondta hai (Google Places),
call karta hai (Vapi + OpenAI + ElevenLabs, Hinglish "Priya" persona), 7-stage sales baat-cheet karta hai,
objections handle karta hai, follow-up schedule karta hai — aur sab kuch ek admin panel se control hota hai.

> Company: globaladmire.in · +91 93815 28832 · Node.js 20+ · Express 4 · PostgreSQL (Neon) · koi build step nahi

## v4 me naya kya hai (v3 ke against)

| Area | v3 | v4 |
|---|---|---|
| Database | MongoDB (Mongoose 8) + in-memory fallback | **PostgreSQL / Neon** (`pg` pool, JSONB documents + typed columns, unique indexes, timestamps) |
| Data safety | Restart par data udta tha (in-memory) | Neon par data permanent — restart/redeploy par safe |
| Hosting target | Generic | **Render Blueprint** (`render.yaml`) + Neon free tier |
| Migrations | Schema init on boot | `CREATE TABLE IF NOT EXISTS` har boot par (idempotent) |
| Tests | Mongo memory server | Real embedded PostgreSQL (devDependency `embedded-postgres`) |

v3 ka saara feature-set (7-stage engine, 11 personas, QA scoring, scheduler, auth, admin panel) waisa hi hai —
sirf storage PostgreSQL ho gaya hai. `models.js` wahi Mongoose-jaisi API deta hai (`findOne/find/create/save/aggregate`),
peeche `db.js` (pg pool) chalta hai.

## Quick start

```bash
npm install
cp .env.example .env     # DATABASE_URL (Neon) + JWT_SECRET bharo
npm start                # http://localhost:3000
```

**`DATABASE_URL` zaroori hai** — Neon PostgreSQL connection string (neon.tech free project → connection string copy → `.env` me paste).
Schema (7 tables + indexes) first boot par khud ban jata hai.

Pehla kholne par **setup page** aata hai (sirf tab jab koi admin nahi hai) — wahan owner account banao.
Ya `.env` me `ADMIN_EMAIL` + `ADMIN_PASSWORD` + `ADMIN_NAME` do, to boot par owner ban jata hai
(password policy: min 10 chars, letter + digit; pehle login par change karna padta hai).

**Bina kisi API key ke test (TEST_MODE=true):** leads mock aate hain, calls simulated hoti hain aur login page par
demo login (owner / admin / viewer) milta hai — DB phir bhi `DATABASE_URL` (Neon/local Postgres) chahiye.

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
| `PORT` | nahi | Default 3000 (Render khud set karta hai) |
| `NODE_ENV` | nahi | `production` me HSTS on, TEST_MODE par guard |
| `DATABASE_URL` | **haan** | PostgreSQL connection string — Neon: `postgresql://...neon.tech/...?sslmode=require` |
| `JWT_SECRET` | haan | Min 32 chars random (`openssl rand -hex 32`) — Render par `generateValue: true` |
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
npm test              # unit 237 + e2e 141 checks (real embedded PostgreSQL par)
npm run test:pipeline # 91 checks: scheduler, retry, reaper, DNC, webhook shapes
npm run test:sim      # 11 personas ke simulated calls, rounds + QA checks
```

E2E apna server khud spawn karta hai (TEST_MODE, random port) aur khud ek embedded PostgreSQL boot karta hai
(`embedded-postgres` devDependency, koi Mongo nahi) — pehle se kuch chalane ki zaroorat nahi.

## Deploy — Render + Neon (free)

1. **Neon DB:** [neon.tech](https://neon.tech) → sign up → **New project** → copy **connection string**
   (`postgresql://user:pass@ep-xxxx...neon.tech/neondb?sslmode=require`).
2. **Render:** [Deploy to Render button](https://render.com/deploy?repo=https%3A%2F%2Fgithub.com%2FTaibkhan0786%2FGlobal-) →
   repo connect karo → jab `DATABASE_URL` maange, Neon ka connection string paste karo → **Apply**.
   (Ya manual: Render → New → Blueprint; ya New → Web Service, build `npm ci --omit=dev`, start `npm start`, health `/health`.)
3. Render deploy hone ke baad app ka URL kholo (`https://global-admire-caller-xxxx.onrender.com`) → setup page par owner banao.
4. **Vapi dashboard** me server message webhook: `https://<PUBLIC_URL>/webhook/vapi`, secret header `X-Vapi-Secret`
   (`VAPI_WEBHOOK_SECRET` env) aur `PUBLIC_URL` env = app ka URL.
5. Telegram test: Pipeline page par "Notify test" (`POST /api/pipeline/notify-test`).

Notes: Render free instance 15 min idle ke baad so jata hai (pehli request par ~30s cold start);
scheduler sirf jab instance jag raha ho. Neon free tier ka compute bhi idle par suspend hota hai (pehli query par thoda slow).

### Docker (local/self-host)

`docker-compose up -d` — app + PostgreSQL 16 (db ka `DATABASE_URL` compose khud deta hai).

## Files

```
server.js              Express app, middleware order, scheduler start, webhook mount
db.js                  PostgreSQL pool (Neon ssl), schema init (7 tables, idempotent)
routes.js              /api routes (leads, calls, DNC, pipeline, simulate, audit, SSE)
auth.js                Email/password, lockout, 2FA, roles, invite, JWT
pipeline.js            Lead finder, Vapi payload, webhook parsing, scheduler, retries, health
conversation.js        7-stage engine: planner, intent classifier, QA scoring, callback parser
simulator.js           11 customer personas ka simulated conversation
agent-knowledge.js     Company facts, 11 services, 3 packages, discovery questions
train.js               Training docs (TXT/MD/HTML/PDF/DOCX) → knowledge text
models.js              PostgreSQL data layer (Mongoose-compatible API: findOne/find/create/save/aggregate)
time.js                IST helpers (day start, day key, calling hours)
middleware-security.js Headers, rate limit, origin check, error handler
render.yaml            Render Blueprint (DATABASE_URL sync:false, JWT_SECRET generate)
public/index.html      Admin panel SPA (single file, no external libs)
test-unit.js test-e2e.js scripts/*.js   Tests (embedded PostgreSQL par)
```

## Compliance notes

- Sirf Indian mobile numbers (+91) call hote hain; "DND / not interested" bolne par kabhi dobara call nahi.
- Agent AI hai to honestly batata hai (`aiDisclosure`, default `upfront`); guaranteed ranking ka promise nahi.
- Call window 10:00–19:00 IST, Mon–Sat (configurable).
- Live Vapi / Google Places / ElevenLabs abhi mock se test hue hain — real keys ke saath ek test call zaroor karo.
