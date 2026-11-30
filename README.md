# DeliveryVoice

**Voice-first delivery navigation powered by shared geographical knowledge and multilingual assistance.**

DeliveryVoice combines turn-by-turn road routing with rider-contributed landmark, gate, entrance, and unit access knowledge stored in PostgreSQL/PostGIS. Riders interact hands-free using natural voice commands and conversational multi-turn observation capture across English, Tamil, Hindi, Tanglish, and Hinglish.

---

## Key Features

### Working End-to-End Capabilities
- **Voice-First Rider Assistant (`src/lib/voice/use-voice-assistant.ts` & `src/lib/voice/command-intent.ts`):**
  - Single-activation continuous speech recognition (via browser Web Speech API where supported) coordinated with TTS output (`VoicePlaybackController`) to prevent self-echo and duplicate command execution.
  - Supports lifecycle commands (*"Start delivery"*, *"I've reached the pickup location"*, *"I've collected the order"*, *"I've reached the destination"*, *"Complete delivery"*), GPS simulator control (*"Start moving"*, *"Pause navigation"*, *"Resume navigation"*, *"Slow down"*, *"Speed up"*), conversational parking and traffic transitions (*"Park the vehicle"* -> confirmation -> *"Yes, I'm safely parked"*, *"I'm stuck in traffic"*), live route questions (*"Where should I turn?"*, *"What is the next landmark?"*, *"How far is the destination?"*, *"Which side is the entrance?"*, *"Am I on the correct route?"*, *"Repeat that"*), and language switching.
- **Multi-Turn Conversational Landmark & Entrance Capture:**
  - Parked-gated, GPS-anchored server capture sessions (`POST /api/voice/capture/start`, `/api/voice/interpret`, `/api/voice/contribute`).
  - Step-by-step spoken creation, optional turn direction association, verbal corrections before saving, and destination-isolated entrance/unit guidance.
- **Persistent Shared Geographical Memory (PostgreSQL 16 + PostGIS + `pg_trgm`):**
  - Six SQL migrations (`migrations/001`–`006`), deterministic address resolution, Indiranagar connected-road routing (`public/geo/indiranagar-roads.geojson`), segment/bearing relevance filtering, conflict/verification tracking, and epoch-protected navigation tick orchestration (`/api/voice/orchestrate/tick`).
- **Interactive MapLibre Navigation Cockpit:**
  - Dual vector tile (`OpenFreeMap`) + bundled offline GeoJSON fallback renderer (`src/components/map/IndiranagarMap.tsx`), clickable contributed teal landmark and entrance inspection overlays, and dark high-contrast turn HUD.
- **Keyless Operation + Optional Cloud Upgrades:**
  - Deterministic keyless NLU parser across EN/TA/HI/Tanglish/Hinglish (`src/lib/voice/nlu/deterministic-nlu.ts`) with optional Gemini NLU (`GEMINI_API_KEY`).
  - Browser `SpeechSynthesis` + containerized `espeak-ng` WAV fallback (`POST /api/voice/tts`) with optional Sarvam AI neural TTS (`SARVAM_API_KEY`).
  - Full Wispr Flow OS dictation and manual text command fallback alongside Web Speech recognition.

### Simulated / Sandbox Capabilities
- **Simulated GPS Vehicle Movement (`src/lib/sim/gps-simulator.ts`):** Voice movement and speed commands (`0.5x`–`4x`, play/pause, scrubbing, accuracy/jitter/off-route toggles, `+110m` jump) drive the route simulator rather than physical vehicle telemetry.
- **Simulated Customer Relay Call:** Initiating/ending customer calls operates as a parked-gated simulated UI relay indicator rather than live PSTN/VoIP telephony.
- **Indiranagar Demonstration Scenarios:** Pre-seeded Scenarios **A (Teach)**, **B (Hindi Reuse)**, and **C (Selective Landmark Reuse)** plus a guarded `/api/demo/reset` endpoint (`APP_ENV=demo` and `ALLOW_DEMO_RESET=true`).
- **Browser STT Locale Dependence:** Continuous microphone capture relies on browser `SpeechRecognition` / `webkitSpeechRecognition` support and permissions. Code-mixed Tanglish/Hinglish speech-to-text quality depends on browser ASR; typed input and Wispr Flow OS dictation route through the exact same processing pipeline.

---

## Technology Stack

- **Frontend:** Next.js 16 (App Router, Turbopack standalone build), React 19, TypeScript, Tailwind CSS 4, MapLibre GL JS, Lucide Icons, local Inter Variable font.
- **Backend & Database:** Next.js API Route Handlers, Zod validation, `pg` parameterized SQL, PostgreSQL 16 + PostGIS + `pg_trgm`.
- **Voice & Speech:** Web Speech API (`SpeechRecognition` / `SpeechSynthesis`), containerized `espeak-ng` WAV synthesizer, deterministic multilingual NLU & command parser, optional Gemini NLU & Sarvam AI TTS.
- **Infrastructure & Testing:** Docker & Docker Compose, Vitest unit and PostgreSQL/PostGIS integration suites.

---

## Quick Start (Keyless Docker Mode)

Docker Compose starts a private internal PostGIS database and the Next.js application, automatically applying migrations (`001`–`006`) and seeding baseline demonstration data:

```bash
docker compose up --build -d
```

Open [http://localhost:3000](http://localhost:3000) in Chromium/Chrome (use `/diagnostics` for system health and capability inspection).

To stop services cleanly:

```bash
docker compose down
```

---

## Optional API Configuration

Copy `.env.example` to `.env` only if you want to customize database connections or enable optional external AI/TTS providers. Leaving keys empty runs DeliveryVoice in **Keyless Evaluation Mode**.

| Variable | Purpose | Default / Keyless Behavior |
|---|---|---|
| `DATABASE_URL` | External PostgreSQL/PostGIS URL | Uses internal Docker PostGIS (`db:5432`) |
| `PGSSLMODE` | PostgreSQL TLS mode (`require` / `disable`) | `disable` on internal Docker bridge |
| `GEMINI_API_KEY` | Optional Gemini voice contribution NLU | Falls back to deterministic NLU |
| `SARVAM_API_KEY` | Optional Sarvam AI neural TTS | Uses browser TTS + containerized `espeak-ng` |
| `MAPLIBRE_STYLE_URL` | MapLibre vector style URL | `https://tiles.openfreemap.org/styles/liberty` + local GeoJSON fallback |

---

## Local Development & Tests

```bash
npm ci
npm run test:unit
npm run build
```

Integration tests run against an isolated `deliveryvoice_test` database inside the running Docker PostGIS container (`npm run test:integration`).

---

## Third-Party Attributions

See [docs/THIRD_PARTY_NOTICES.md](docs/THIRD_PARTY_NOTICES.md) for package licenses and map data attribution (`© OpenStreetMap contributors`).
