# Optional Live Deployment: Vercel + Neon PostgreSQL/PostGIS

DeliveryVoice supports **both**:
1. **Mandatory Keyless Local Docker Evaluation** (`docker compose up --build -d` with zero `.env` or secret keys).
2. **Optional Public Hosted Deployment** on **Vercel** + **Neon PostgreSQL (PostGIS + `pg_trgm`)**.

## 1. Speech Provider Availability (Local Docker vs Hosted Vercel)

| Capability | Local Docker (`docker compose up`) | Hosted Vercel (Keyless) | Hosted Vercel (`SARVAM_API_KEY` set) |
| :--- | :--- | :--- | :--- |
| **Speech Input** | Browser Web Speech API + Wispr Flow dictation | Browser Web Speech API + Wispr Flow dictation | Browser Web Speech API + Wispr Flow dictation |
| **English TTS** | Browser `speechSynthesis` + `eSpeak NG` fallback | Browser `speechSynthesis` (graceful text fallback if OS has no voice) | Browser `speechSynthesis` + Sarvam AI fallback |
| **Hindi TTS** | Browser `speechSynthesis` + `eSpeak NG` fallback | Browser `speechSynthesis` (requires OS/browser Hindi voice; otherwise on-screen text) | Browser `speechSynthesis` + Sarvam AI fallback |
| **Tamil TTS** | Browser `speechSynthesis` + `eSpeak NG` fallback | Browser `speechSynthesis` (requires OS/browser Tamil voice; otherwise on-screen text) | Browser `speechSynthesis` + Sarvam AI fallback |

> Note: `espeak-ng` is a system binary installed in the Docker image (`Dockerfile`), not in Vercel serverless functions. When `espeak-ng` is absent on Vercel and `SARVAM_API_KEY` is unset, `/api/voice/tts` returns `503` and the client degrades cleanly to `TEXT_ONLY` without stalling playback or breaking voice commands.

## 2. Hosted Demo Safety Protections & Shared-State Note

- **Full Destructive Reset (`POST /api/demo/reset`)**: Strictly **disabled (`403 Forbidden`)** on any external TLS / Neon target (`isExternalTls === true`), regardless of `ALLOW_DEMO_RESET`.
- **Non-Destructive Per-Order Replay**: `POST /api/demo/restart-delivery` and `POST /api/demo/replay-final-approach` remain enabled when `APP_ENV=demo` and `ALLOW_DEMO_REPLAY=true` (or `HOSTED_DEMO_MODE=true`), resetting only the targeted order's progress/cues while preserving all shared landmarks and destination memory.
- **Concurrent Public Visitors (Shared-State Limitation)**: The hosted demo uses a single shared Neon database for all visitors (`partner-a`, `partner-b`, `partner-c` and their demo orders). Concurrent visitors share the same active order states, GPS progress, and contributed landmarks. This is intentional to demonstrate cross-partner shared geographical memory without requiring user authentication or multi-tenant schema rewrites.

## 3. Manual Setup Steps

### A. Neon PostgreSQL/PostGIS
1. Create a Neon project in **AWS Asia Pacific (Singapore) (`ap-southeast-1`)** to match `vercel.json` (`regions: ["sin1"]`).
2. Copy both connection strings from the Neon Console:
   - **Pooled connection string** (`-pooler.` host, `?sslmode=require`) → `DATABASE_URL`
   - **Direct connection string** (non-pooler host, `?sslmode=require`) → `DIRECT_DATABASE_URL`
3. Initialize the schema and seed the fictional Indiranagar baseline data (idempotent, never wipes existing data):
   ```bash
   DIRECT_DATABASE_URL="postgresql://<USER>:<PASSWORD>@<HOST>.ap-southeast-1.aws.neon.tech/<DB>?sslmode=require" npm run db:init:cloud
   ```

### B. Vercel Deployment
1. Import the repository in Vercel (Framework Preset: **Next.js**, Build Command: `npm run build`, Install Command: `npm install`).
2. Configure **Environment Variables** in Vercel Project Settings:
   - `DATABASE_URL` = `<Neon Pooled Connection String>`
   - `DIRECT_DATABASE_URL` = `<Neon Direct Connection String>`
   - `PGSSLMODE` = `require`
   - `APP_ENV` = `demo`
   - `ALLOW_DEMO_RESET` = `false`
   - `ALLOW_DEMO_REPLAY` = `true`
   - `HOSTED_DEMO_MODE` = `true`
   - *(Optional)* `GEMINI_API_KEY`, `SARVAM_API_KEY`, `MAPLIBRE_STYLE_URL`
3. Deploy and verify `GET /api/health` returns `200 OK` with `"mode": "neon-tls"`, `"tlsVerified": true`, `postgis`, `pg_trgm`, and seeded counts.
