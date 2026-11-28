# Implementation Plan — DeliveryVoice Shared Geographical Memory Layer

**Team:** Next Gen | **Deadline:** November 30, 2026, 11:59 PM IST (~60 hours from Phase 0)  
**Target:** Production-quality vertical slices prioritized around working voice knowledge contribution & retrieval, zero-key `docker compose up` evaluation, and all official submission artifacts.

---

## 0. Verified Environment & Pre-Phase 1 Status

**Environment Confirmed:** Ubuntu 24.04 on WSL2 (`5.8 GiB RAM`, `2 GiB swap`, `6 logical CPUs`), native Docker Engine `29.10.1`, Docker Compose `v5.8.1`, Docker Buildx `v0.39.1`, pre-pulled `postgis/postgis:16-3.5-alpine`, `node v22.23.4`, `npm 10.9.9`, Git initialized on `main` in `/home/musthafa/Projects/DeliveryVoice`.

**Phase 1 Verification Gates (Verified via Real Runtime Execution):**
- `docker compose up --build -d` (no `.env` file, no host `5432` port exposure) → `db` healthy & `app` serving on `0.0.0.0:3000`.
- `docker compose exec app node scripts/migrate.mjs` and `docker compose exec app node scripts/seed.mjs` run **twice consecutively** inside final runtime container cleanly.
- `POST /api/voice/tts/espeak` produces valid `audio/wav` (`RIFF....WAVE`) for `en`, `ta`, and `hi`.
- Windows browser loads `http://localhost:3000` and tests Wispr Flow dictation + browser `SpeechRecognition` + `speechSynthesis` in the Phase 1 Voice Feasibility Test Panel.

---

## 1. Phased Vertical-Slice Schedule

### Phase 1 — Foundation, Docker/PostGIS Runtime, Migrations & Early Voice Feasibility
**Window:** Nov 28 (Afternoon → Evening)  
**Goal:** Bootable `docker compose up` skeleton with PostGIS 16 + `pg_trgm`, containerized `espeak-ng`, capability detection, idempotent plain-Node migrations (`migrate.mjs`) + Indiranagar baseline seed (`seed.mjs` without Partner A memory), guarded `POST /api/demo/reset`, and a dev-only Voice Feasibility Test Panel.

- **Files to Create:**
  - `package.json`, `package-lock.json` (pinned), `tsconfig.json`, `next.config.ts` (`output: 'standalone'`), `.env.example`, `.gitignore`
  - `Dockerfile`, `docker-compose.yml` (internal-only `db` without `5432` host bind)
  - `migrations/001_extensions.sql`, `migrations/002_core_schema.sql`, `migrations/003_spatial_and_trigram_indexes.sql`
  - `scripts/migrate.mjs`, `scripts/seed.mjs`, `public/geo/indiranagar-roads.geojson`
  - `src/lib/config/capabilities.ts`, `src/lib/db/pool.ts` (`rejectUnauthorized: true` for SSL/Neon), `src/lib/demo/reset-guard.ts`, `src/lib/speech/tts-espeak.ts`
  - `src/app/api/health/route.ts`, `src/app/api/capabilities/route.ts`, `src/app/api/demo/reset/route.ts`, `src/app/api/voice/tts/espeak/route.ts`
  - `src/components/VoiceFeasibilityPanel.tsx`, `src/app/page.tsx`
- **Phase 1 Acceptance Criteria:**
  1. `npm run build` passes with PostgreSQL stopped (`force-dynamic` verified).
  2. `docker compose up --build -d` succeeds cleanly with zero `.env` file; `db` reaches `healthy`, `app` binds `0.0.0.0:3000`, and port `5432` is NOT published to the host.
  3. Double consecutive execution of `node scripts/migrate.mjs` and `node scripts/seed.mjs` inside the `app` container passes with zero errors and identical row counts.
  4. `curl -s http://localhost:3000/api/health` returns `200 OK` with `postgis` + `pg_trgm` active, migration count, eSpeak NG status, and Indiranagar baseline counts (and zero contributed landmarks/destination observations).
  5. `POST /api/demo/reset` succeeds in demo sandbox and rejects (`403`) when `ALLOW_DEMO_RESET` or DB `app_metadata.demo_sandbox` sentinel is missing.
  6. `POST /api/voice/tts/espeak` returns valid `audio/wav` (`RIFF....WAVE`) bytes for `en`, `ta`, and `hi`.
  7. Main screen loads at `http://localhost:3000` with Dev-Only Voice Feasibility Panel ready for Windows/Wispr Flow check.

---

### Phase 2 — Address Resolution, Delivery Lifecycle & Geospatial Memory Core
**Window:** Nov 28 (Night) → Nov 29 (Morning)  
**Goal:** Real PostgreSQL/PostGIS persistence and retrieval for Address Resolution (Scenario 2), Delivery Lifecycle + Multi-Stop Queue, Route Memory (Scenarios 1 & 3), and Destination/Unit Memory + Validations.

- **Files to Create:**
  - `src/lib/platform/adapter.ts`
  - `src/lib/address/normalizer.ts`, `src/lib/address/resolver.ts`
  - `src/lib/routing/provider.ts` (connected graph Dijkstra/BFS over `road_segments`)
  - `src/lib/session/manager.ts`
  - `src/lib/memory/route-memory.ts`, `src/lib/memory/destination-memory.ts`, `src/lib/memory/validation.ts`
  - `src/app/api/orders/route.ts`, `src/app/api/orders/[id]/events/route.ts`
  - `src/app/api/memory/route-observations/route.ts`, `src/app/api/memory/destination-observations/route.ts`, `src/app/api/memory/validations/route.ts`, `src/app/api/memory/inspect/route.ts`
  - `tests/unit/address-resolver.test.ts`, `tests/unit/lifecycle-queue.test.ts`, `tests/integration/geospatial-memory.test.ts`
- **Phase 2 Acceptance Criteria:**
  1. Unit tests verify hard structural gates: `No. 42, Lotus Residency` resolves `No. 42, Lotus Residenzy` (typo + 29m displaced pin) to `AUTO_MATCH` with sufficient top-1/top-2 margin, `No. 44` (`HOUSE_NUMBER_CONFLICT`) returns `NEW_ADDRESS`, `12/4` vs `12/5` never merge, missing house numbers never yield a positive match, and `NEEDS_CONFIRMATION` never leaks destination entrance memory.
  2. `Flat 1A` and `Flat 3B` at `No. 42` share `physical_address_id` while retaining isolated `unit_id` notes.
  3. PostGIS integration test verifies:
     - Customer pin insertion in `customer_map_pins` leaves `physical_addresses.building_entrance_geog` untouched.
     - Single voice utterance (*"This is Ganesh Medical. Turn right after this shop"*) writes reusable `landmarks` + `route_instructions` with distinct `landmark_anchor`, `maneuver_point`, and `announcement_point`/`trigger_offset_m`.
     - Turn instruction on `(SEG_9TH_MAIN_E → SEG_4TH_CROSS_S)` retrieves on House A route and is **excluded** on House B route `(SEG_9TH_MAIN_E → SEG_4TH_CROSS_N)`, while reusable `Ganesh Medical` (`outgoing_segment_id = NULL`) retrieves on both.
     - Opposite-bearing query (`269°` vs `89°`) and parallel unconnected `SEG_11TH_MAIN` / `SEG_3RD_CROSS` observations return `0` matches.
     - Destination entrance memory retrieves at `STOP_ACTIVATED` and triggers during final approach prior to `DESTINATION_ARRIVED`.
  4. Multi-stop queue rejects activating a second stop (`409 Conflict`) while an active stop exists, and appending `ORDER_ASSIGNED` leaves the active stop undisturbed.

---

### Phase 3 — Voice Pipeline, LISR Interpreter, Multilingual TTS & Safety/Context Engine
**Window:** Nov 29 (Afternoon)  
**Goal:** Complete voice-to-LISR-to-memory and memory-to-spoken-guidance pipeline with Safety State Machine, frozen capture context, threshold crossing, and `eSpeak NG` WAV fallback.

- **Files to Create:**
  - `src/lib/motion/safety.ts`
  - `src/lib/orchestrator/decision-engine.ts`
  - `src/lib/speech/types.ts`, `src/lib/speech/interpreter-deterministic.ts`, `src/lib/speech/interpreter-gemini.ts`, `src/lib/speech/phrasing.ts`
  - `src/app/api/navigation/tick/route.ts`
  - `src/app/api/speech/interpret/route.ts`
  - `tests/unit/speech-interpreter.test.ts`, `tests/unit/orchestrator-safety.test.ts`
- **Phase 3 Acceptance Criteria:**
  1. Deterministic LISR unit tests pass across English, Tamil, Hindi, Tanglish, and Hinglish route & entrance phrases, including multi-observation extraction and `PROXIMAL_HERE` vs `REMOTE_RELATIVE` (*"This is Ganesh Medical"* vs *"Ganesh Medical is two streets ahead"*).
  2. Remote observation persists `landmark_anchor = NULL` (`UNRESOLVED_LOCATION`) and does **not** trigger spatially.
  3. Safety unit & API tests re-verify `SAFELY_PARKED` + active delivery context right before commit, reject stale/invalidated snapshots (`403`/`409`), and block commits in `MOVING` and `STOPPED_IN_TRAFFIC`.
  4. Threshold crossing tests verify: normal approach triggers once, second tick at same progress does not repeat, large GPS jump past `expiryM` marks cue `SKIPPED_STALE` without retroactive replay, and off-route (> 30m) enters reassessment cleanly.
  5. Gemini interpreter validates outputs via Zod before persistence (tested with valid & malformed mock payloads).

---

### Phase 4 — MapLibre Rider Cockpit, Wispr Flow UX, Inspector & Full E2E Scenarios
**Window:** Nov 29 (Evening) → Nov 30 (Morning)  
**Goal:** Intuitive, high-contrast mobile-inspired Rider Cockpit + Demo Simulator console delivering Scenarios 1, 2, and 3 end-to-end with zero faked backend logic.

- **Files to Create/Wire:**
  - `src/components/MapViewport.tsx` (MapLibre GL JS + OpenFreeMap + seamless local GeoJSON fallback when offline)
  - `src/components/RiderCockpit.tsx`, `src/components/StopQueuePanel.tsx`, `src/components/SimulatorControls.tsx`
  - `src/components/VoiceCapturePanel.tsx` (focus-managed Wispr Flow input with `VoiceCaptureContext` freeze on capture start, Web Speech button, and explicitly badged `Simulated Demo Utterances`)
  - `src/components/MemoryInspectorDrawer.tsx` (live Postgres tables + Confirmation/Conflict controls + one-click Demo Reset)
  - `src/components/CapabilityBadges.tsx`
  - `tests/integration/e2e-scenarios.test.ts` (automated API-level verification of Delivery 1 → Delivery 2 → Delivery 3)
- **Phase 4 Acceptance Criteria:**
  1. End-to-end Scenario 1 (Partner A in English), Scenario 2 (Partner B in Hindi/Hinglish or Tamil/Tanglish with typo + displaced pin), and Scenario 3 (Partner C shared approach + handoff + new contribution) run end-to-end against live PostGIS and pass automated verification.
  2. Wispr Flow test from Windows Chrome into `http://localhost:3000` captures frozen GPS/segment context on capture start and persists observation cleanly.
  3. Browser `speechSynthesis` voice probe accurately reports available voices and automatically triggers `eSpeak NG` WAV playback when a voice is absent.
  4. Offline map test (blocking external tile requests in browser DevTools) still renders full local GeoJSON street grid, routes, customer pins, and verified entrances.

---

### Phase 5 — Cold-Start Hardening, Submission Assets & Final Check
**Window:** Nov 30 (Afternoon → Evening, complete well before 11:59 PM IST)  
**Goal:** Clean-room judge verification, documentation polish, demo video, and pitch deck.

- **Tasks & Deliverables:**
  1. **Clean-room Docker cold-start verification:**
     ```bash
     docker compose down -v
     docker compose up --build -d
     ```
     Verify main screen opens cleanly with zero `.env` file, run full test suite (`npm test`), verify `Demo Reset`, and verify `>= 300` lines of substantial original TypeScript/SQL (`wc -l`).
  2. **README.md:** Clear setup (`docker compose up`), Full Mode optional `.env` variables, Wispr Flow workflow, and test instructions.
  3. **Demonstration Video (<= 3 minutes, YouTube public/unlisted):** Record live walkthrough showing Scenarios 1 → 2 → 3 (Wispr Flow voice contribution while `SAFELY_PARKED`, displaced-pin + typo resolution + neighbour non-merge, spoken multilingual guidance on approach, shared approach + branch isolation, Memory Inspector, and Demo Reset).
  4. **PDF Pitch Deck & One-Time Submission:** Export concise architectural & impact pitch deck PDF, double-check public GitHub repo visibility, and submit once before **Nov 30, 2026, 11:59 PM IST**.

---

## 2. Testing & Verification Matrix

| Layer | Coverage | Execution Command |
| :--- | :--- | :--- |
| **Unit Tests** (`vitest`) | Address normalization & hard gates (`42` vs `44`, `1A` vs `3B`), LISR parser (`en`/`ta`/`hi`/`tanglish`/`hinglish`, proximal vs remote), bearing alignment (`<= 45°`), threshold crossing & stale-jump discard, lifecycle transitions, safety gates | `npm run test:unit` |
| **PostGIS Integration Tests** | Real SQL migrations, `pg_trgm` + `ST_DWithin` candidate queries, entrance vs customer pin separation, segment connectivity retrieval, conflict preservation (`memory_validations`), single-active-stop constraint, Demo Reset idempotency | `npm run test:integration` |
| **Container & Cold-Start Verification** | Zero-key `docker compose down -v && docker compose up --build`, healthcheck readiness, `espeak-ng` WAV response, `next build` without DB | `docker compose down -v && docker compose up --build -d` + `curl -f http://localhost:3000/api/health` |
| **Manual Windows + WSL2 Verification** | Browser access at `http://localhost:3000`, Wispr Flow dictation capture freeze, Browser TTS / `eSpeak NG` playback, offline GeoJSON fallback | Manual checklist in Phase 4 & 5 |

---

## 3. Phase 1 Manual & Runtime Verification Log (Nov 28, 2026)

### 3.1 Manual Windows Browser & Wispr Flow Results
- **Windows-to-WSL2 Connectivity (`http://localhost:3000`):** PASSED.
- **Wispr Flow English Dictation:** PASSED (clean text capture into focus-managed textarea).
- **Wispr Flow Tamil / Code-Mixed Dictation:** PASSED.
- **Browser Tamil `SpeechRecognition`:** PASSED.
- **Browser English & Hindi TTS (`speechSynthesis`):** Very clear.
- **Browser Tamil TTS (`speechSynthesis`):** No Tamil regional voice pack installed on Windows test browser (confirms why containerized `eSpeak NG` WAV fallback is necessary for Tamil).
- **Initial `eSpeak NG` (`--stdout`) Playback:** Audible across English, Tamil, and Hindi, but exhibited significant stuttering in browser and Windows Media Player.

### 3.2 Root Cause & Resolution of `eSpeak NG` WAV Header Bug
- **Root Cause Verified Inside Container:** Running `espeak-ng --stdout` writes to a non-seekable pipe and therefore leaves streaming placeholder sizes in the WAV header (`RIFF` size `0x7ffff024` = `2,147,479,588`, `data` size `0x7ffff000` = `2,147,479,552`, declaring ~13.5 hours at 22050 Hz / 44,100 B/s) on a `193,452`-byte (~4.39 s) file, causing browser `<audio>` and Windows Media Player buffering/seeking stutter.
- **Fix Implemented:** Switched `synthesizeEspeakWav` to write via `espeak-ng -w <tempWavPath>` inside an isolated `mkdtemp` directory (with guaranteed cleanup in `finally`), plus `finalizeAndInspectWav` to verify/repair `RIFF` (`length - 8`) and `data` (`length - (dataOffset + 8)`) sizes and validate finite duration bounds while retaining all input length, language allowlist, timeout, concurrency, and CLI option-injection guards.
