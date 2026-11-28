# Architecture Blueprint — DeliveryVoice Shared Geographical Memory Layer

**Team:** Next Gen | **Hackathon:** Scaler × Wispr Flow "India Runs on Voice" (Small Business)  
**Deadline:** November 30, 2026, 11:59 PM IST  
**Phase Status:** Phase 1 Foundation & Corrected Architecture Specification

---

## 0. Verified Environment Constraints & Platform Decisions

| Dimension | Verified State (Nov 28, 2026) | Architectural Impact |
| :--- | :--- | :--- |
| **Dev Host** | Ubuntu 24.04.1 LTS on WSL2 (`6.18.58.1-microsoft-standard-WSL2`, `x86_64`, **6 logical CPUs**), workspace `/home/musthafa/Projects/DeliveryVoice` on ext4 (`942G` free) | Use native Linux toolchain inside Ubuntu WSL2; keep app OS-agnostic so judges can run on any Docker host. |
| **Memory Budget** | **5.8 GiB RAM** + **2 GiB swap** in WSL2 | **Defer local Whisper** to preserve fast cold-starts and low RAM overhead alongside PostGIS + Next.js. |
| **Node / Package Mgr** | Native Linux `node v22.23.4`, `npm 10.9.9` (`/usr/local/bin`); `pnpm`/`yarn` in `$PATH` resolve to Windows binaries | Standardize on native Linux `npm` (`npm ci`) with committed `package-lock.json` and pinned dependencies. |
| **Container Stack** | Native **Docker Engine `29.10.1`**, **Docker Compose `v5.8.1`**, **Docker Buildx `v0.39.1`** in WSL2 | Containerized runtime verified natively via `docker compose up --build`; PostgreSQL stays private on internal bridge network. |
| **PostGIS Image** | `postgis/postgis:16-3.5-alpine` (`linux/amd64`) pre-pulled locally | Verify `postgis` + `pg_trgm` extensions and migrations inside final app container in Phase 1. |
| **Wispr Flow** | Native Windows app verified at `/mnt/c/Users/lenovo/AppData/Local/WisprFlow` | OS-level text insertion into a focus-managed browser input (`localhost:3000`); capabilities report OS-dictation support separately from runtime verification. |
| **Map Tiles & Data** | `https://tiles.openfreemap.org/styles/liberty` reachable + bundled OSM road geometry (`© OpenStreetMap contributors`, ODbL) | Default keyless vector basemap + bundled local GeoJSON road/building/marker layers with OpenStreetMap attribution. |
| **Offline Multilingual TTS** | `espeak-ng` (`1.51+dfsg`, ~11.9 MB Alpine / ~16–22 MB Debian) natively includes `en`, `ta`, `hi` formant voices | Primary: Browser `speechSynthesis` (`en-IN`/`ta-IN`/`hi-IN`); Automatic keyless fallback: containerized `espeak-ng` WAV API with strict input/timeout/concurrency guards. |

---

## 1. Application Architecture & Module Boundaries

The system is a **Next.js (App Router) + TypeScript + Tailwind CSS modular monolith** backed by **PostgreSQL 16 + PostGIS + `pg_trgm`** via raw `pg` parameterized SQL. Both **Full Experience Mode** and **Keyless Evaluation Mode** run on the exact same codebase using independently configurable capability providers.

### 1.1 Repository & Source Layout

```text
DeliveryVoice/
├── migrations/
│   ├── 001_extensions.sql
│   ├── 002_core_schema.sql
│   └── 003_spatial_and_trigram_indexes.sql
├── docs/
│   ├── ARCHITECTURE.md
│   └── IMPLEMENTATION_PLAN.md
├── public/
│   └── geo/
│       └── indiranagar-roads.geojson
├── scripts/
│   ├── migrate.mjs
│   └── seed.mjs
├── src/
│   ├── app/
│   │   ├── api/
│   │   │   ├── health/route.ts
│   │   │   ├── capabilities/route.ts
│   │   │   ├── orders/route.ts
│   │   │   ├── orders/[id]/events/route.ts
│   │   │   ├── navigation/tick/route.ts
│   │   │   ├── memory/route-observations/route.ts
│   │   │   ├── memory/destination-observations/route.ts
│   │   │   ├── memory/validations/route.ts
│   │   │   ├── memory/inspect/route.ts
│   │   │   ├── speech/interpret/route.ts
│   │   │   ├── voice/tts/espeak/route.ts
│   │   │   └── demo/reset/route.ts
│   │   ├── layout.tsx
│   │   └── page.tsx
│   ├── components/
│   │   ├── RiderCockpit.tsx
│   │   ├── MapViewport.tsx
│   │   ├── VoiceCapturePanel.tsx
│   │   ├── StopQueuePanel.tsx
│   │   ├── SimulatorControls.tsx
│   │   ├── MemoryInspectorDrawer.tsx
│   │   └── CapabilityBadges.tsx
│   └── lib/
│       ├── config/capabilities.ts
│       ├── db/pool.ts
│       ├── platform/adapter.ts
│       ├── session/manager.ts
│       ├── address/normalizer.ts
│       ├── address/resolver.ts
│       ├── routing/provider.ts
│       ├── motion/safety.ts
│       ├── memory/route-memory.ts
│       ├── memory/destination-memory.ts
│       ├── memory/validation.ts
│       ├── orchestrator/decision-engine.ts
│       ├── speech/types.ts
│       ├── speech/interpreter-deterministic.ts
│       ├── speech/interpreter-gemini.ts
│       ├── speech/phrasing.ts
│       ├── speech/tts-espeak.ts
│       └── demo/geography.ts
├── tests/
│   ├── unit/
│   └── integration/
├── .env.example
├── Dockerfile
├── docker-compose.yml
└── package.json
```

### 1.2 Core Module Contracts (TypeScript)

```typescript
// src/lib/config/capabilities.ts
export type ProviderMode = 'enhanced' | 'keyless';

export interface SystemCapabilities {
  database: { mode: 'neon' | 'local-postgres'; connected: boolean };
  nlu: { mode: ProviderMode; provider: 'gemini' | 'deterministic' };
  phrasing: { mode: ProviderMode; provider: 'gemini' | 'template' };
  mapTiles: { mode: 'openfreemap' | 'custom-style' | 'local-geojson-only'; styleUrl: string | null };
  speechInput: {
    wisprFlow: { integrationMethod: 'os-level-focus-dictation'; verifiedAtRuntime: false };
    webSpeechApiSupportedOnClient: boolean;
    localWhisperConfigured: boolean;
    simulatedFixturesEnabled: boolean;
  };
  speechOutput: {
    cloudTtsConfigured: boolean;
    espeakFallbackAvailable: boolean;
  };
}

// src/lib/platform/adapter.ts
export type ExternalOrderPayload = {
  platformName: string;
  externalOrderId: string;
  partnerId: string;
  pickup: { name: string; lat: number; lng: number };
  dropoff: { rawAddressText: string; unitText?: string; pinLat: number; pinLng: number };
};

export interface PlatformAdapter {
  readonly platformName: string;
  toInternalOrderAssigned(payload: ExternalOrderPayload): InternalLifecycleCommand;
}

// src/lib/routing/provider.ts
export interface RouteSegmentStep {
  segmentId: string;
  roadName: string;
  fromNodeId: string;
  toNodeId: string;
  bearingDeg: number;
  lengthM: number;
  startProgressM: number;
  endProgressM: number;
  coordinates: [number, number][]; // [lng, lat]
}

export interface ComputedRoute {
  routeId: string;
  totalLengthM: number;
  steps: RouteSegmentStep[];
  polyline: [number, number][];
}

export interface RoutingProvider {
  computeRoute(origin: { lat: number; lng: number }, destination: { lat: number; lng: number }): Promise<ComputedRoute>;
}

// src/lib/motion/safety.ts
export type SafetyState = 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED';

export interface VoiceCaptureContext {
  capturedAt: string; // ISO UTC frozen when capture starts (NOT after transcription)
  gpsLat: number;
  gpsLng: number;
  accuracyM: number;
  bearingDeg: number;
  safetyState: SafetyState;
  activeOrderId: string | null;
  incomingSegmentId: string | null;
  outgoingSegmentId: string | null;
  routeProgressM: number | null;
}

export interface MotionAndSafetyController {
  deriveState(speedKmh: number, parkedConfirmed: boolean): SafetyState;
  assertSafeForVoiceContribution(state: SafetyState): void; // throws 403 error unless SAFELY_PARKED
}

// src/lib/session/manager.ts
export interface SessionManager {
  applyEvent(orderId: string, event: DeliveryLifecycleEventType, payload?: Record<string, unknown>): Promise<DeliveryOrder>;
  getActiveStop(partnerId: string): Promise<DeliveryOrder | null>;
}

// src/lib/address/resolver.ts
export interface AddressResolver {
  resolve(input: { rawAddressText: string; unitText?: string; pinLat: number; pinLng: number; platformName: string }): Promise<AddressResolutionResult>;
}

// src/lib/memory/route-memory.ts & destination-memory.ts & validation.ts
export interface RouteMemoryService {
  recordObservation(ctx: VoiceCaptureContext, lisr: LanguageIndependentSemanticRecord, partnerId: string): Promise<{ observationId: string; landmarkId: string; status: string }>;
  retrieveForRoute(steps: RouteSegmentStep[]): Promise<RouteCueCandidate[]>;
}

export interface DestinationMemoryService {
  recordObservation(ctx: VoiceCaptureContext, addressId: string, unitId: string | null, lisr: LanguageIndependentSemanticRecord, partnerId: string): Promise<{ observationId: string }>;
  retrieveForDestination(addressId: string, unitId: string | null): Promise<DestinationCue[]>;
}

export interface MemoryValidationService {
  submitValidation(input: { targetType: 'ROUTE_OBSERVATION' | 'DESTINATION_OBSERVATION' | 'ENTRANCE'; targetId: string; validatorPartnerId: string; verdict: 'CONFIRM' | 'CONFLICT' | 'MARK_OUTDATED'; notes?: string }): Promise<void>;
}

// src/lib/orchestrator/decision-engine.ts
export interface ContextDecisionEngine {
  evaluateTick(input: { orderId: string; lat: number; lng: number; speedKmh: number; parkedConfirmed: boolean; targetLang: SupportedLanguage }): Promise<NavigationTickResult>;
}

// src/lib/demo/geography.ts
export interface DemoSimulationService {
  resetToBaseline(): Promise<{ resetAt: string; seededCounts: Record<string, number> }>;
  getSimulatorScenarios(): DemoScenarioPreset[];
}
```

### 1.3 Module Ownership Matrix

| Module | Single Responsibility | Must NOT Do |
| :--- | :--- | :--- |
| `platform/adapter.ts` | Translate external order/event payloads into internal lifecycle commands | Mutate address/memory tables directly |
| `session/manager.ts` | Enforce lifecycle transitions & single-active-stop queue invariant | Bypass state transition checks |
| `address/resolver.ts` | Normalize strings, run hard structural gates, score PostGIS+`pg_trgm` candidates | Overwrite verified rider entrances with customer pins |
| `routing/provider.ts` | Compute connected road-segment paths & bearings (`RoutingProvider`) | Store memory or bypass road connectivity |
| `motion/safety.ts` | Track `MOVING` / `STOPPED_IN_TRAFFIC` / `SAFELY_PARKED` & gate interactive capture | Treat `speed === 0` alone as `SAFELY_PARKED` |
| `memory/route-memory.ts` | Persist & retrieve road-segment + bearing-aligned observations | Trigger across walls/unconnected parallel lanes or remote unbound markers |
| `memory/destination-memory.ts` | Persist & retrieve address-scoped entrances & unit-scoped notes | Leak unit A notes to unit B or merge conflicting numbers |
| `memory/validation.ts` | Record `CONFIRM` / `CONFLICT` / `MARK_OUTDATED` preserving provenance | Silently overwrite conflicting memory |
| `orchestrator/decision-engine.ts` | Route-progress threshold crossing, stale-jump discard, off-route reset, anti-spam | Replay expired cues after GPS jumps or spam repeated cues |
| `speech/*` | Focus-managed input, LISR extraction (deterministic / Gemini), phrasing, TTS fallback | Invent undocumented Wispr Flow APIs or disguise simulated fixtures as ASR |
| `demo/geography.ts` | Seed baseline Indiranagar graph, scenario presets, and transactional Demo Reset | Bypass domain validation or hardcode fake spatial/resolution outcomes |

---

## 2. Database Schema & Geospatial Model

- **Engine:** PostgreSQL 16 + PostGIS (`>= 3.4`, target `3.5`) + `pg_trgm`, SRID **`4326`**.
- **Spatial Type Strategy:** Store `GEOGRAPHY(Point, 4326)` and `GEOGRAPHY(LineString, 4326)` for accurate spherical meter-distance calculations (`ST_DWithin`, `ST_Distance`), indexed with `GIST`. Cast explicitly to `::geometry` only when computing fractional progress (`ST_LineLocatePoint`) or azimuth (`ST_Azimuth`).
- **Driver:** Raw `pg` (`Pool`) with parameterized `$1, $2...` queries and transactional `BEGIN/COMMIT`.
- **Neon Parity:** `src/lib/db/pool.ts` inspects `DATABASE_URL` / `PGSSLMODE`; when connecting to Neon or SSL-enabled external PostgreSQL, it enforces **certificate-verified TLS (`ssl: { rejectUnauthorized: true }`, never `false`)** and uses standard SQL without superuser-only hooks. Local Docker Compose DB runs on the private Docker bridge without SSL.

```sql
-- 001_extensions.sql
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 002_core_schema.sql
-- Sandbox sentinel metadata (ordinary migrations NEVER insert demo_sandbox='true';
-- only explicit demo sandbox provisioning sets it).
CREATE TABLE app_metadata (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE road_nodes (
  id TEXT PRIMARY KEY,
  osm_node_id BIGINT UNIQUE,
  location GEOGRAPHY(Point, 4326) NOT NULL
);

CREATE TABLE road_segments (
  id TEXT PRIMARY KEY,
  osm_way_id BIGINT,
  road_name TEXT NOT NULL,
  highway_type TEXT NOT NULL,
  from_node_id TEXT NOT NULL REFERENCES road_nodes(id),
  to_node_id TEXT NOT NULL REFERENCES road_nodes(id),
  is_oneway BOOLEAN NOT NULL DEFAULT FALSE,
  forward_bearing_deg DOUBLE PRECISION NOT NULL,
  reverse_bearing_deg DOUBLE PRECISION NOT NULL,
  length_m DOUBLE PRECISION NOT NULL,
  geom GEOGRAPHY(LineString, 4326) NOT NULL
);

CREATE TABLE physical_addresses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  canonical_house_num TEXT NOT NULL, -- preserves meaningful separators e.g. 42, 12/4, 12-a
  canonical_building TEXT,
  canonical_street TEXT NOT NULL,
  canonical_locality TEXT NOT NULL,
  postal_code TEXT NOT NULL,
  normalized_text TEXT NOT NULL,
  building_entrance_geog GEOGRAPHY(Point, 4326), -- ONLY set/updated by verified rider entrance observations
  building_entrance_desc TEXT,
  entrance_confidence TEXT NOT NULL DEFAULT 'UNVERIFIED'
    CHECK (entrance_confidence IN ('UNVERIFIED', 'SINGLE_OBSERVATION', 'CONFIRMED', 'CONFLICTING')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE address_units (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  physical_address_id UUID NOT NULL REFERENCES physical_addresses(id) ON DELETE CASCADE,
  unit_number TEXT NOT NULL,
  normalized_unit TEXT NOT NULL,
  unit_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (physical_address_id, normalized_unit)
);

CREATE TABLE address_aliases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  physical_address_id UUID NOT NULL REFERENCES physical_addresses(id) ON DELETE CASCADE,
  raw_text TEXT NOT NULL,
  normalized_text TEXT NOT NULL,
  source_platform TEXT NOT NULL,
  confirmed_by_partner_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Customer map pins NEVER overwrite physical_addresses.building_entrance_geog
CREATE TABLE customer_map_pins (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  physical_address_id UUID NOT NULL REFERENCES physical_addresses(id) ON DELETE CASCADE,
  external_order_ref TEXT NOT NULL,
  pin_geog GEOGRAPHY(Point, 4326) NOT NULL,
  pin_accuracy_m DOUBLE PRECISION,
  displacement_from_entrance_m DOUBLE PRECISION,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE external_platform_mappings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_name TEXT NOT NULL,
  external_address_key TEXT NOT NULL,
  physical_address_id UUID NOT NULL REFERENCES physical_addresses(id) ON DELETE CASCADE,
  unit_id UUID REFERENCES address_units(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (platform_name, external_address_key)
);

CREATE TABLE delivery_partners (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  preferred_language TEXT NOT NULL CHECK (preferred_language IN ('en', 'ta', 'hi', 'tanglish', 'hinglish')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE delivery_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_name TEXT NOT NULL,
  external_order_id TEXT NOT NULL,
  partner_id TEXT NOT NULL REFERENCES delivery_partners(id),
  queue_position INT NOT NULL DEFAULT 1,
  status TEXT NOT NULL CHECK (status IN (
    'ASSIGNED', 'PICKUP_STARTED', 'PICKUP_ARRIVED', 'ITEM_COLLECTED',
    'STOP_ACTIVATED', 'DESTINATION_ARRIVED', 'DELIVERY_COMPLETED',
    'DELIVERY_FAILED', 'ORDER_CANCELLED'
  )),
  pickup_name TEXT NOT NULL,
  pickup_geog GEOGRAPHY(Point, 4326) NOT NULL,
  raw_address_text TEXT NOT NULL,
  raw_unit_text TEXT,
  customer_pin_geog GEOGRAPHY(Point, 4326) NOT NULL,
  resolved_address_id UUID REFERENCES physical_addresses(id),
  resolved_unit_id UUID REFERENCES address_units(id),
  resolution_confidence DOUBLE PRECISION,
  resolution_band TEXT CHECK (resolution_band IN ('AUTO_MATCH', 'NEEDS_CONFIRMATION', 'NEW_ADDRESS')),
  resolution_explanation JSONB,
  route_json JSONB,
  last_progress_m DOUBLE PRECISION NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (platform_name, external_order_id)
);

-- Invariant: strictly ONE active navigation stop per partner at any instant
CREATE UNIQUE INDEX uq_one_active_stop_per_partner
  ON delivery_orders (partner_id)
  WHERE status IN ('STOP_ACTIVATED', 'DESTINATION_ARRIVED');

CREATE TABLE delivery_lifecycle_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES delivery_orders(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  previous_status TEXT,
  new_status TEXT NOT NULL,
  payload_json JSONB,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Multi-observation source utterance with immutable capture-start GPS + safety snapshot
CREATE TABLE voice_contributions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contributor_partner_id TEXT NOT NULL REFERENCES delivery_partners(id),
  source_order_id UUID REFERENCES delivery_orders(id) ON DELETE SET NULL,
  raw_transcript TEXT NOT NULL,
  contributor_language TEXT NOT NULL CHECK (contributor_language IN ('en', 'ta', 'hi', 'tanglish', 'hinglish')),
  capture_geog GEOGRAPHY(Point, 4326) NOT NULL,
  capture_accuracy_m DOUBLE PRECISION NOT NULL,
  capture_bearing_deg DOUBLE PRECISION NOT NULL,
  safety_state_at_capture TEXT NOT NULL CHECK (safety_state_at_capture = 'SAFELY_PARKED'),
  safety_verified_at_commit BOOLEAN NOT NULL DEFAULT TRUE,
  captured_at TIMESTAMPTZ NOT NULL, -- frozen when capture starts (NOT post-transcription)
  incoming_segment_id TEXT REFERENCES road_segments(id),
  outgoing_segment_id TEXT REFERENCES road_segments(id),
  lisr_payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Reusable geographical landmark entity (separated from route-specific instructions)
CREATE TABLE landmarks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_contribution_id UUID REFERENCES voice_contributions(id) ON DELETE SET NULL,
  canonical_name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  landmark_category TEXT NOT NULL CHECK (landmark_category IN ('MEDICAL', 'SHOP', 'TEMPLE', 'JUNCTION', 'GATE', 'HAZARD', 'OTHER')),
  landmark_anchor GEOGRAPHY(Point, 4326), -- NULL when REMOTE_UNBOUND until pinned by proximal observation
  status TEXT NOT NULL DEFAULT 'UNVERIFIED'
    CHECK (status IN ('UNRESOLVED_LOCATION', 'UNVERIFIED', 'CONFIRMED', 'CONFLICTING', 'OUTDATED')),
  verification_count INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Route-specific directional instruction linked to optional reusable landmark,
-- storing landmark_anchor, maneuver_point, and announcement_point / trigger_offset_m separately.
CREATE TABLE route_instructions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  voice_contribution_id UUID REFERENCES voice_contributions(id) ON DELETE CASCADE,
  landmark_id UUID REFERENCES landmarks(id) ON DELETE CASCADE,
  contributor_partner_id TEXT NOT NULL REFERENCES delivery_partners(id),
  source_order_id UUID REFERENCES delivery_orders(id) ON DELETE SET NULL,
  incoming_segment_id TEXT REFERENCES road_segments(id),
  outgoing_segment_id TEXT REFERENCES road_segments(id), -- NULL = applies along incoming_segment regardless of next turn
  travel_bearing_deg DOUBLE PRECISION NOT NULL,
  proximal_binding TEXT NOT NULL CHECK (proximal_binding IN ('PROXIMAL', 'REMOTE_UNBOUND')),
  action_type TEXT NOT NULL CHECK (action_type IN ('LANDMARK_PASS', 'TURN_LEFT', 'TURN_RIGHT', 'GO_STRAIGHT', 'WATCH_HAZARD', 'LANDMARK_NOTE')),
  relative_side TEXT CHECK (relative_side IN ('LEFT', 'RIGHT', 'OPPOSITE', 'CENTER')),
  maneuver_point GEOGRAPHY(Point, 4326), -- actual turn/hazard location
  announcement_point GEOGRAPHY(Point, 4326), -- spatial point where cue starts announcing
  trigger_offset_m DOUBLE PRECISION NOT NULL DEFAULT 45.0, -- lead distance before maneuver_point
  semantic_payload JSONB NOT NULL, -- Language-Independent Semantic Record (LISR)
  reliability_state TEXT NOT NULL DEFAULT 'UNVERIFIED'
    CHECK (reliability_state IN ('UNVERIFIED', 'CONFIRMED', 'CONFLICTING', 'OUTDATED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE destination_observations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  voice_contribution_id UUID REFERENCES voice_contributions(id) ON DELETE SET NULL,
  physical_address_id UUID NOT NULL REFERENCES physical_addresses(id) ON DELETE CASCADE,
  unit_id UUID REFERENCES address_units(id) ON DELETE CASCADE,
  contributor_partner_id TEXT NOT NULL REFERENCES delivery_partners(id),
  source_order_id UUID REFERENCES delivery_orders(id) ON DELETE SET NULL,
  observation_scope TEXT NOT NULL CHECK (observation_scope IN ('ENTRANCE', 'UNIT', 'ACCESS_CONSTRAINT')),
  observed_entrance_geog GEOGRAPHY(Point, 4326),
  semantic_payload JSONB NOT NULL,
  raw_transcript TEXT NOT NULL,
  contributor_language TEXT NOT NULL,
  capture_accuracy_m DOUBLE PRECISION,
  captured_at TIMESTAMPTZ NOT NULL,
  reliability_state TEXT NOT NULL DEFAULT 'UNVERIFIED'
    CHECK (reliability_state IN ('UNVERIFIED', 'CONFIRMED', 'CONFLICTING', 'OUTDATED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE memory_validations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  target_type TEXT NOT NULL CHECK (target_type IN ('LANDMARK', 'ROUTE_INSTRUCTION', 'DESTINATION_OBSERVATION', 'ENTRANCE')),
  target_id UUID NOT NULL,
  validator_partner_id TEXT NOT NULL REFERENCES delivery_partners(id),
  verdict TEXT NOT NULL CHECK (verdict IN ('CONFIRM', 'CONFLICT', 'MARK_OUTDATED')),
  supersedes_id UUID,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE session_announced_cues (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES delivery_orders(id) ON DELETE CASCADE,
  cue_key TEXT NOT NULL, -- e.g. 'route_instr:<uuid>' or 'dest_obs:<uuid>' or 'skipped_stale:<uuid>'
  outcome TEXT NOT NULL CHECK (outcome IN ('SPOKEN', 'SKIPPED_STALE', 'SUPPRESSED_CONFLICT')),
  progress_m DOUBLE PRECISION NOT NULL,
  spoken_text TEXT,
  language_used TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (order_id, cue_key)
);

-- 003_spatial_and_trigram_indexes.sql
CREATE INDEX idx_road_segments_geom_gist ON road_segments USING GIST (geom);
CREATE INDEX idx_physical_addresses_entrance_gist ON physical_addresses USING GIST (building_entrance_geog);
CREATE INDEX idx_customer_map_pins_geog_gist ON customer_map_pins USING GIST (pin_geog);
CREATE INDEX idx_landmarks_anchor_gist ON landmarks USING GIST (landmark_anchor);
CREATE INDEX idx_route_instr_maneuver_gist ON route_instructions USING GIST (maneuver_point);
CREATE INDEX idx_route_instr_announce_gist ON route_instructions USING GIST (announcement_point);
CREATE INDEX idx_route_instr_segment_idx ON route_instructions (incoming_segment_id, outgoing_segment_id, reliability_state);
CREATE INDEX idx_dest_obs_address_unit_idx ON destination_observations (physical_address_id, unit_id, reliability_state);
CREATE INDEX idx_address_aliases_trgm_gin ON address_aliases USING GIN (normalized_text gin_trgm_ops);
CREATE INDEX idx_physical_addresses_trgm_gin ON physical_addresses USING GIN (normalized_text gin_trgm_ops);
CREATE INDEX idx_landmarks_name_trgm_gin ON landmarks USING GIN (normalized_name gin_trgm_ops);
```

---

## 3. Delivery Lifecycle State Machine & Multi-Stop Queue

### 3.1 Valid Transitions (All 9 Standard Events)

| Current Status | Event | Next Status | Side Effects & Guards |
| :--- | :--- | :--- | :--- |
| *(none)* | `ORDER_ASSIGNED` | `ASSIGNED` | Runs `AddressResolver`; inserts into `delivery_orders` (`queue_position = max + 1`). **Never modifies any active stop.** |
| `ASSIGNED` | `PICKUP_STARTED` | `PICKUP_STARTED` | Rider heading to pickup; destination guidance remains dormant. |
| `PICKUP_STARTED` | `PICKUP_ARRIVED` | `PICKUP_ARRIVED` | Marks arrival at pickup point. |
| `PICKUP_ARRIVED` | `ITEM_COLLECTED` | `ITEM_COLLECTED` | Item in bag; order sits ready in partner's multi-stop queue. |
| `ITEM_COLLECTED` *(or `ASSIGNED` in fast-demo)* | `STOP_ACTIVATED` | `STOP_ACTIVATED` | Enforces `uq_one_active_stop_per_partner`; computes route via `RoutingProvider`; **retrieves destination entrance & unit memory immediately** (`resolved_address_id` when band = `AUTO_MATCH`/confirmed) so final-approach guidance plays *before* arrival. Fails with `409 Conflict` if another order is currently `STOP_ACTIVATED` or `DESTINATION_ARRIVED`. |
| `STOP_ACTIVATED` | `DESTINATION_ARRIVED` | `DESTINATION_ARRIVED` | Marks arrival; destination entrance cue has already been announced during final approach; unlocks entrance contribution/confirmation (gated on `SAFELY_PARKED`). |
| `DESTINATION_ARRIVED` | `DELIVERY_COMPLETED` | `DELIVERY_COMPLETED` | Terminal state; clears active-stop lock so next queued `ITEM_COLLECTED` order can run `STOP_ACTIVATED`. |
| `STOP_ACTIVATED` / `DESTINATION_ARRIVED` | `DELIVERY_FAILED` | `DELIVERY_FAILED` | Terminal state; clears active-stop lock, records reason. |
| `ASSIGNED`..`DESTINATION_ARRIVED` | `ORDER_CANCELLED` | `ORDER_CANCELLED` | Terminal state; clears active-stop lock if it held it. |

### 3.2 Multi-Stop Queue Invariant
A partner may hold multiple orders (`ASSIGNED`, `PICKUP_STARTED`, `PICKUP_ARRIVED`, `ITEM_COLLECTED`) concurrently—e.g. picking up two orders together—while strictly **at most one** order is in `('STOP_ACTIVATED', 'DESTINATION_ARRIVED')`. Incoming `ORDER_ASSIGNED` events append to the queue without altering the active navigation route or `session_announced_cues`.

---

## 4. Address Resolution Engine

Address matching accuracy is treated as a **testable engineering objective**, not a guaranteed outcome. Every match returns explainable evidence.

### 4.1 Deterministic Normalization & Token Extraction
1. Lowercase, Unicode NFKC normalize, collapse outer punctuation (`,.#`) to spaces while **preserving meaningful house-number separators (`/`, `-`)** inside alphanumeric tokens (e.g., `12/4` remains `12/4`, `12-A` normalizes to `12-a`, distinct from `12` or `12/5`).
2. Expand Indian address abbreviations via lookup table: `no`→``, `rd`→`road`, `st`→`street`, `mn`→`main`, `crs`→`cross`, `blk`→`block`, `apt`→`apartment`, `flt`→`flat`, `flr`→`floor`, `blr`/`bengaluru`/`bangalore`→`bengaluru`, `indira nagar`→`indiranagar`.
3. Extract structured slots via regex before scoring:
   - `unitNumber`: matches `(?:flat|apt|unit|door|flr)\s*([a-z0-9/-]+)` → e.g., `3b`, `1a`.
   - `houseNumber`: matches `(?:^|\s)(?:no\.?\s*|#)?(\d+(?:[/-][a-z0-9]+)*[a-z]?)(?=\s|,|$)` (excluding 6-digit PINs) → e.g., `42`, `12/4`, `12-a`.
   - `postalCode`: 6-digit Indian PIN `\b[1-9]\d{5}\b` → e.g., `560038`.
   - `streetAndBuildingText`: remaining normalized tokens.

### 4.2 Hard Structural Gates & Ambiguity Protection
Before computing any fuzzy score, each spatial/trigram candidate is checked against hard rejection rules:
1. **Missing House Number Guard:** A missing `houseNumber` on the incoming order or candidate is **never** treated as a positive match and cannot achieve `AUTO_MATCH` (forces `NEEDS_CONFIRMATION` or `NEW_ADDRESS` with `missing_house_number`).
2. **House/Plot Number Gate:** If both incoming address and candidate `physical_addresses` have a non-empty `canonical_house_num` and `incoming.houseNumber !== candidate.houseNumber` → **HARD REJECT** (`reason: 'HOUSE_NUMBER_CONFLICT'`). Example: `No. 44, Lotus Residency` 19m away NEVER merges with `No. 42, Lotus Residency`, and `12/4` never merges with `12/5`.
3. **Postal Code Gate:** If both carry a 6-digit PIN and they differ → **HARD REJECT** (`reason: 'POSTAL_CODE_CONFLICT'`).
4. **Top-1 vs. Top-2 Margin & Identity Gate:** Even if a surviving candidate scores highly, `AUTO_MATCH` requires sufficient structural identity evidence (`houseMatch === true` and `trgmSim >= 0.45`) AND a minimum margin `top1.score - top2.score >= 0.12` (when `>= 2` surviving candidates exist).
5. **Ambiguity Memory Lock:** While an order remains `NEEDS_CONFIRMATION`, destination entrance/unit memory MUST **NOT** be retrieved or spoken (preventing leaking potentially unrelated house guidance).
6. **Unit Isolation Rule:** If `houseNumber` matches (e.g., `No. 42`), differing `unitNumber` values (`Flat 3B` vs `Flat 1A`) **DO NOT** reject the `physical_address_id` (they share the building entrance!), and instead resolve or create distinct `address_units.id` rows so unit-specific instructions remain isolated.

### 4.3 Candidate Query & Weighted Scoring Formula

```sql
-- Candidate retrieval within 250m of customer pin OR trigram similarity > 0.28
WITH pin_pt AS (SELECT ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography AS geog)
SELECT
  pa.id,
  pa.canonical_house_num,
  pa.canonical_building,
  pa.canonical_street,
  pa.postal_code,
  pa.normalized_text,
  GREATEST(
    similarity(pa.normalized_text, $3),
    COALESCE((SELECT MAX(similarity(aa.normalized_text, $3)) FROM address_aliases aa WHERE aa.physical_address_id = pa.id), 0)
  ) AS trgm_sim,
  LEAST(
    COALESCE(ST_Distance(pa.building_entrance_geog, pin_pt.geog), 9999),
    COALESCE((SELECT MIN(ST_Distance(cmp.pin_geog, pin_pt.geog)) FROM customer_map_pins cmp WHERE cmp.physical_address_id = pa.id), 9999)
  ) AS min_dist_m
FROM physical_addresses pa, pin_pt
WHERE
  ST_DWithin(pa.building_entrance_geog, pin_pt.geog, 250)
  OR EXISTS (SELECT 1 FROM customer_map_pins cmp WHERE cmp.physical_address_id = pa.id AND ST_DWithin(cmp.pin_geog, pin_pt.geog, 250))
  OR similarity(pa.normalized_text, $3) >= 0.28
  OR EXISTS (SELECT 1 FROM address_aliases aa WHERE aa.physical_address_id = pa.id AND similarity(aa.normalized_text, $3) >= 0.28);
```

- `proximity_score = max(0, 1 - min_dist_m / 250)`
- `house_match_bonus = (incoming.houseNumber && candidate.canonical_house_num && incoming.houseNumber === candidate.canonical_house_num) ? 1.0 : 0.0` (missing house number scores `0.0`, never positive!)
- `postal_match_bonus = (incoming.postalCode && incoming.postalCode === candidate.postal_code) ? 1.0 : 0.0`
- **Weighted Score:**  
  `score = 0.45 * trgm_sim + 0.25 * proximity_score + 0.20 * house_match_bonus + 0.10 * postal_match_bonus`

### 4.4 Initial Testable Confidence Bands & Explainable Output
*(Explicitly treated as initial assumptions to calibrate against Phase 2/3 test fixtures:)*
- **`AUTO_MATCH`**: `score >= 0.72` AND `houseMatch === true` AND `trgmSim >= 0.45` AND zero hard gate conflicts AND `min_dist_m <= 120` AND (`top1.score - top2.score >= 0.12` when multiple surviving candidates exist).
- **`NEEDS_CONFIRMATION`**: `0.48 <= score < 0.72`, OR insufficient top-1/top-2 margin (`< 0.12`), OR missing house number on textually similar street (`120 < min_dist_m <= 250`). **Never exposes destination entrance memory until confirmed.**
- **`NEW_ADDRESS`**: `score < 0.48` or all candidates failed hard structural gates.

```typescript
export interface AddressResolutionResult {
  band: 'AUTO_MATCH' | 'NEEDS_CONFIRMATION' | 'NEW_ADDRESS';
  resolvedAddressId: string | null;
  resolvedUnitId: string | null;
  score: number;
  normalizedInput: string;
  extractedTokens: { houseNumber: string | null; unitNumber: string | null; postalCode: string | null };
  matchedFactors: { trgmSim: number; minDistM: number; houseMatch: boolean; postalMatch: boolean };
  rejectedCandidates: Array<{ addressId: string; displayText: string; reason: 'HOUSE_NUMBER_CONFLICT' | 'POSTAL_CODE_CONFLICT' }>;
}
```

---

## 5. Route & Destination Memory Retrieval

### 5.1 Road-Segment, Connectivity & Direction-Aware Route Retrieval
Given an ordered active route `[(seg_1, bearing_1), (seg_2, bearing_2), ...]` (built as JSON array `route_steps` of `{ incomingSegmentId, nextSegmentId, bearingDeg, startProgressM, endProgressM }`):

```sql
WITH active_steps AS (
  SELECT * FROM jsonb_to_recordset($1::jsonb)
    AS s(incoming_segment_id TEXT, next_segment_id TEXT, bearing_deg DOUBLE PRECISION, start_progress_m DOUBLE PRECISION, end_progress_m DOUBLE PRECISION)
)
SELECT
  ri.id AS instruction_id,
  ri.landmark_id,
  l.canonical_name,
  l.landmark_category,
  l.status AS landmark_status,
  ri.incoming_segment_id,
  ri.outgoing_segment_id,
  ri.action_type,
  ri.relative_side,
  ri.trigger_offset_m,
  ri.semantic_payload,
  ri.reliability_state,
  -- Compute maneuver progress and announcement progress independently using distinct points
  s.start_progress_m + (ST_LineLocatePoint(rs.geom::geometry, COALESCE(ri.maneuver_point, l.landmark_anchor)::geometry) * rs.length_m) AS maneuver_progress_m,
  CASE
    WHEN ri.announcement_point IS NOT NULL THEN
      s.start_progress_m + (ST_LineLocatePoint(rs.geom::geometry, ri.announcement_point::geometry) * rs.length_m)
    ELSE
      GREATEST(0, s.start_progress_m + (ST_LineLocatePoint(rs.geom::geometry, COALESCE(ri.maneuver_point, l.landmark_anchor)::geometry) * rs.length_m) - ri.trigger_offset_m)
  END AS trigger_start_progress_m
FROM route_instructions ri
LEFT JOIN landmarks l ON l.id = ri.landmark_id
JOIN road_segments rs ON rs.id = ri.incoming_segment_id
JOIN active_steps s ON s.incoming_segment_id = ri.incoming_segment_id
WHERE
  -- 1. Exclude unbound remote observations and explicitly outdated entries
  ri.proximal_binding = 'PROXIMAL'
  AND (ri.maneuver_point IS NOT NULL OR l.landmark_anchor IS NOT NULL)
  AND (l.id IS NULL OR l.status <> 'OUTDATED')
  AND ri.reliability_state <> 'OUTDATED'
  -- 2. Road connectivity & turn-intent match:
  --    Either instruction/landmark-pass applies along incoming_segment_id (outgoing IS NULL),
  --    OR rider's actual next segment matches outgoing_segment_id.
  AND (ri.outgoing_segment_id IS NULL OR ri.outgoing_segment_id = s.next_segment_id)
  -- 3. Travel direction alignment (circular angular delta <= 45 degrees):
  AND ABS(DEGREES(ATAN2(
    SIN(RADIANS(ri.travel_bearing_deg - s.bearing_deg)),
    COS(RADIANS(ri.travel_bearing_deg - s.bearing_deg))
  ))) <= 45.0
ORDER BY trigger_start_progress_m ASC;
```

**Why this guarantees Scenario 3 & Multi-Observation Reusability:**
- A single utterance *"This is Ganesh Medical. Turn right after this shop"* creates **one** `voice_contributions` row, **one** reusable `landmarks` row (`Ganesh Medical`, `landmark_anchor`), and **two** linked `route_instructions` rows: (1) a reusable `LANDMARK_PASS` (`outgoing_segment_id = NULL`) and (2) a route-specific `TURN_RIGHT` (`outgoing_segment_id = SEG_4TH_CROSS_S`, `maneuver_point` at `4th Cross` junction, `announcement_point` / `trigger_offset_m` ahead of the turn).
- On Delivery 3 (`9th Main E → 4th Cross North`), the `TURN_RIGHT` instruction toward `4th Cross South` is excluded, while the reusable `Ganesh Medical` `LANDMARK_PASS` still triggers along `9th Main E` before handing off to conventional navigation!
- Landmarks on parallel unconnected roads (`11th Main Rd` or `3rd Cross Rd`) or opposite bearings (`~269°` vs `~89°`) never retrieve.

### 5.2 Scoped Destination Memory Retrieval & Conflict Preservation

```sql
SELECT
  do_obs.id,
  do_obs.observation_scope,
  do_obs.unit_id,
  do_obs.semantic_payload,
  do_obs.reliability_state,
  do_obs.captured_at,
  COALESCE(json_agg(
    json_build_object('verdict', mv.verdict, 'notes', mv.notes, 'validator', mv.validator_partner_id, 'createdAt', mv.created_at)
  ) FILTER (WHERE mv.id IS NOT NULL), '[]') AS validations
FROM destination_observations do_obs
LEFT JOIN memory_validations mv ON mv.target_type IN ('DESTINATION_OBSERVATION', 'ENTRANCE') AND mv.target_id = do_obs.id
WHERE
  do_obs.physical_address_id = $1
  AND (do_obs.unit_id IS NULL OR do_obs.unit_id = $2)
  AND do_obs.reliability_state <> 'OUTDATED'
GROUP BY do_obs.id
ORDER BY
  CASE do_obs.reliability_state WHEN 'CONFIRMED' THEN 1 WHEN 'SINGLE_OBSERVATION' THEN 2 WHEN 'CONFLICTING' THEN 3 ELSE 4 END,
  do_obs.captured_at DESC;
```

Conflicting observations are preserved via `memory_validations` (`verdict = 'CONFLICT'`) and surfaced explicitly (e.g., *"Note: another rider reported the blue gate is now repainted grey"*) rather than overwritten.

---

## 6. Context-Aware Voice Orchestration & Safety Controller

### 6.1 Safety State Machine (`MOVING` / `STOPPED_IN_TRAFFIC` / `SAFELY_PARKED`)

| State | Entry Condition | Allowed Actions | Forbidden Actions |
| :--- | :--- | :--- | :--- |
| `MOVING` | `speedKmh > 2` (or default when simulating route) | Automatic concise route cues + audio guidance | Voice landmark contribution, entrance editing, conflict resolution dialogs |
| `STOPPED_IN_TRAFFIC` | `speedKmh <= 2` AND `!parkedConfirmed` | Automatic route cues only | Voice contributions & manual interactions (`speed = 0` alone is NOT safe!) |
| `SAFELY_PARKED` | Explicit rider action (`parkedConfirmed = true`) AND `speedKmh <= 2` | Full voice capture (route + destination entrance), confirmation/conflict voting | Auto-transitions immediately back to `MOVING` if `speedKmh > 5` |

### 6.2 Capture Context Snapshot & Commit-Time Safety Integrity (Non-Negotiable)
When the rider is in `SAFELY_PARKED` and activates voice capture (`onCaptureStart` — clicking `"Start Voice Note"` or focusing the Wispr Flow capture input), the frontend immediately freezes an immutable `VoiceCaptureContext` snapshot (`capturedAt`, `gpsLat`, `gpsLng`, `accuracyM`, `bearingDeg`, `activeOrderId`, `incomingSegmentId`, `outgoingSegmentId`, `routeProgressM`). When Wispr Flow finishes dictating seconds later, submission sends this **immutable start-of-capture snapshot** alongside live current state; the server **re-verifies `safetyState === 'SAFELY_PARKED'`, validates active delivery order ownership, and rejects stale (`> 120s` old) or invalidated captures (`409`/`403`)** rather than silently accepting them.

### 6.3 Route-Progress Threshold Crossing & Final-Approach Destination Guidance

Destination entrance memory is fetched immediately upon `STOP_ACTIVATED` (only when address resolution is `AUTO_MATCH` or explicitly confirmed — never when `NEEDS_CONFIRMATION`!) and scheduled at `finalApproachStartM = Math.max(0, route.totalLengthM - 60)` so it announces **during final approach before `DESTINATION_ARRIVED`**.

For every route cue $c$ with distinct `landmark_anchor`, `maneuver_point`, and `announcement_point` / `trigger_offset_m`:
- `triggerStartM = c.triggerStartProgressM` (`announcement_point` projection if present, else `Math.max(0, maneuverProgressM - triggerOffsetM)`).
- `expiryM = c.maneuverProgressM + 15`.

On every GPS tick `(lat, lng, speedKmh)` for active order `orderId`:
1. **Off-Route Check:** Compute perpendicular distance from `(lat, lng)` to active route polyline.
   - If `distToRouteM > 30`: set `navMode = 'OFF_ROUTE'`, emit single `"Off route — recalculating"` status, skip threshold checks until snapped back onto route (or `RoutingProvider` recalculates a connected path from current node, preserving `session_announced_cues`).
2. **Snap Progress:** Project `(lat, lng)` onto active route polyline → `currProgressM`.
3. **Evaluate Unannounced Cues (`cueKey ∉ announcedCueKeys`):**
   - If `currProgressM > c.expiryM` (e.g., rider jumped from `50m` to `260m`):
     - **Discard as expired!** Insert `cueKey` into `session_announced_cues` with `outcome = 'SKIPPED_STALE'` so it is **never replayed retroactively**.
   - Else if `currProgressM >= c.triggerStartM && currProgressM <= c.expiryM`:
     - Collect into `triggeredNow`.
4. **Prioritize & Anti-Spam Cap:**
   - Sort `triggeredNow` by priority (`DESTINATION_APPROACH_ENTRANCE > TURN_LEFT/RIGHT > WATCH_HAZARD > LANDMARK_PASS`), then nearest upcoming `maneuverProgressM`.
   - Speak **at most 1 highest-priority cue** per tick (`outcome = 'SPOKEN'`), record `cueKey` in `session_announced_cues`, and allow a second imminent cue only if ≥ 4s cooldown has elapsed and still before `expiryM`.

### 6.4 Proximal vs. Remote Landmark Disambiguation
- **Proximal** (*"This is Ganesh Medical"*, *"I'm at Ganesh Medical"*, *"Yahan Ganesh Medical hai"*, *"Idhu Ganesh Medical"*): `spatialBinding = 'PROXIMAL_HERE'` → sets `landmarks.landmark_anchor` from frozen `VoiceCaptureContext` (`capture_geog`), `proximal_binding = 'PROXIMAL'`, `status = 'UNVERIFIED'`, and creates linked `route_instructions` (reusable `LANDMARK_PASS` + optional turn instruction with `maneuver_point` and `trigger_offset_m`).
- **Remote** (*"Ganesh Medical is two streets ahead"*, *"Agle mod pe Ganesh Medical hai"*, *"Rendu theru thaandi irukku"*): `spatialBinding = 'REMOTE_RELATIVE'` → creates `landmarks` with `landmark_anchor = NULL`, `status = 'UNRESOLVED_LOCATION'`, `proximal_binding = 'REMOTE_UNBOUND'`, and prompts rider while `SAFELY_PARKED`: *"Saved landmark name without GPS pin because it is ahead—pin it when you reach it."*

---

## 7. Speech Interfaces, Wispr Flow & Multilingual Output

### 7.1 Provider Interfaces & LISR Contract

```typescript
// src/lib/speech/types.ts
export type SupportedLanguage = 'en' | 'ta' | 'hi' | 'tanglish' | 'hinglish';

export interface LanguageIndependentSemanticRecord {
  intent: 'ADD_ROUTE_OBSERVATION' | 'ADD_DESTINATION_ENTRANCE' | 'CONFIRM_OBSERVATION' | 'REPORT_CONFLICT';
  landmarkName?: string;
  category?: 'MEDICAL' | 'SHOP' | 'TEMPLE' | 'JUNCTION' | 'GATE' | 'HAZARD' | 'OTHER';
  spatialBinding: 'PROXIMAL_HERE' | 'REMOTE_RELATIVE';
  remoteOffsetHint?: string;
  navigationAction?: 'TURN_LEFT' | 'TURN_RIGHT' | 'GO_STRAIGHT' | 'WATCH_HAZARD' | 'LANDMARK_PASS';
  relativeSide?: 'LEFT' | 'RIGHT' | 'OPPOSITE' | 'CENTER';
  buildingVisual?: {
    houseColour?: string;
    gateColour?: string;
    floorHint?: string;
    accessNote?: string;
  };
  confidence: number;
  interpreterMode: 'deterministic' | 'gemini';
  sourceLanguage: SupportedLanguage;
  rawTranscript: string;
}

export interface SpeechInputProvider {
  readonly id: 'wispr_flow_focus' | 'web_speech_api' | 'simulated_fixture';
  isAvailable(): boolean;
}

export interface SpeechInterpreter {
  readonly mode: 'deterministic' | 'gemini';
  interpret(input: { transcript: string; languageHint: SupportedLanguage; contextMode: 'ROUTE' | 'DESTINATION' }): Promise<LanguageIndependentSemanticRecord>;
}

export interface SpeechOutputProvider {
  readonly id: 'browser_tts' | 'espeak_ng_wav' | 'cloud_tts';
  speak(text: string, lang: SupportedLanguage): Promise<{ played: boolean; provider: string; fallbackReason?: string }>;
}
```

### 7.2 Deterministic Parser vs. Gemini API Interpreter
- **Keyless Mode (`interpreter-deterministic.ts`):** Lexicon + bilingual pattern grammar covering English, Tamil (Unicode + Tanglish), and Hindi (Devanagari + Hinglish) across landmark types (`medical/pharmacy/marundhu/dawai`, `bakery`, `temple/kovil/mandir`), proximal markers (`this is / here / idhu / inge / yahan / yeh ... hai`), remote markers (`ahead / two streets / munnadi / thaandi / aage / baad`), turns (`left / idadhu / baayein`, `right / valadhu / daayein`), colours (`white/vellai/safed`, `blue/neelam/neela`, `green/pachai/hara`), and structures (`gate/vaasal/darwaza`, `house/veedu/ghar`). Returns explicit `unrecognized: true` fallback prompt if transcript falls outside deterministic patterns.
- **Full Experience Mode (`interpreter-gemini.ts`, when `GEMINI_API_KEY` set server-side):** Calls Gemini structured JSON generation and validates every returned payload against a strict **Zod schema** (`LisrSchema.parse(...)`) prior to persistence, falling back seamlessly to deterministic parsing if network/quota/schema validation fails.

### 7.3 Wispr Flow & Voice Capture Workflow
1. Rider activates `SAFELY_PARKED`.
2. Rider taps **"Arm Capture & Focus for Wispr Flow"** (locks `VoiceCaptureContext` immediately and focuses the dedicated `<textarea>`).
3. On Windows, user triggers their Wispr Flow hotkey; Wispr Flow types directly into the focused browser `<textarea>` on `http://localhost:3000`.
4. Rider presses `Enter` / taps **"Save Observation"**; LISR extracts language-independent semantics (`voice_contributions` + linked `landmarks` / `route_instructions` / `destination_observations`) and stores them in PostgreSQL.
5. Secondary providers in the same panel: **Web Speech API** button (Chromium mic) and explicitly labelled **`Simulated Demo Utterances (Test Fixture)`** pill list (never masked as live ASR).

### 7.4 Multilingual Output & `eSpeak NG` Fallback
- **Template Generator (`phrasing.ts`):** Converts LISR JSON into target partner's `preferred_language` (`en`, `ta` Tamil script, `hi` Devanagari, `tanglish` romanized, `hinglish` romanized). In Full Mode (`GEMINI_API_KEY`), optionally polishes phrasing naturally while preserving exact turn/colour facts.
- **Audio Delivery Chain:**
  1. Probe `window.speechSynthesis.getVoices()` on client mount; check presence of `ta-IN`, `hi-IN`, `en-IN` voices and render a transparent voice availability badge (e.g., `ta-IN browser voice missing → using eSpeak NG WAV fallback`).
  2. If matching browser voice exists and speech succeeds, play via `speechSynthesis`.
  3. Otherwise automatically invoke `POST /api/voice/tts/espeak` which executes `execFile('espeak-ng', ['-v', voice, '-s', '150', '-w', tempWavPath, '--', text])` inside a per-request temp directory (avoiding `--stdout` streaming placeholder sizes `0x7ffff000` that declare ~13.5h duration and cause playback stutter), repairs/validates RIFF & `data` chunk byte sizes, enforces strict `en|ta|hi` allowlist, max text length `300`, `5s` timeout, concurrency cap, and anti-option-injection validation, and plays the returned `audio/wav` via `<audio>`.

---

## 8. Full Experience vs. Keyless Evaluation Mode Matrix

*Full Experience and Keyless Evaluation are descriptive capability configurations of the same unified codebase, where DB, NLU, phrasing, speech input, speech output, and map providers are independently configurable. All secret API keys remain strictly server-side (never `NEXT_PUBLIC_*`).*

| Capability | Keyless Evaluation Mode (`docker compose up`, 0 keys) | Full Experience Mode (Optional Keys Configured) | UI Status Badge |
| :--- | :--- | :--- | :--- |
| **PostgreSQL + PostGIS** | Local internal `db` container (`postgis/postgis:16-3.5-alpine`) | Neon PostgreSQL (`DATABASE_URL` + TLS `rejectUnauthorized: true`) or local container | `DB: Local PostGIS` / `DB: Neon Cloud` |
| **Voice Input** | OS-dictation supported (`Wispr Flow`, unverified until run) + Web Speech API + Simulated Fixtures | Same + optional `LOCAL_WHISPER_URL` if configured | `ASR: OS Dictation / Web Speech / Fixture` |
| **NLU / LISR Extraction** | Deterministic multilingual lexicon/grammar parser | Gemini API structured JSON + Zod validation (`GEMINI_API_KEY`) | `NLU: Deterministic (Keyless)` / `Gemini` |
| **Multilingual Phrasing** | Structured LISR templates (`en`, `ta`, `hi`, `tanglish`, `hinglish`) | Gemini natural code-mixed phrasing (`GEMINI_API_KEY`) | `Phrasing: Template` / `Gemini AI` |
| **Spoken Audio (TTS)** | Browser `speechSynthesis` → auto fallback to container `eSpeak NG` WAV | Cloud TTS (optional) → Browser `speechSynthesis` → `eSpeak NG` | `TTS: Browser / eSpeak NG Fallback` |
| **Map & Basemap** | OpenFreeMap keyless vector style → auto fallback to bundled GeoJSON (`© OpenStreetMap contributors`) | Custom `MAP_STYLE_URL` (server-passed) or OpenFreeMap | `Map: OpenFreeMap` / `Offline GeoJSON` |

### `.env.example` Specification (Phase 1)

```dotenv
# Optional: Leave unset for Keyless Evaluation Mode via `docker compose up`
# DATABASE_URL=postgres://deliveryvoice:deliveryvoice@db:5432/deliveryvoice
# PGSSLMODE=disable
# APP_ENV=demo
# ALLOW_DEMO_RESET=true
# GEMINI_API_KEY=
# GEMINI_MODEL=gemini-2.5-flash
# MAPLIBRE_STYLE_URL=https://tiles.openfreemap.org/styles/liberty
# LOCAL_WHISPER_URL=
# CLOUD_TTS_API_KEY=
```

---

## 9. GPS Simulation, Map & Demo Environment Architecture

### 9.1 Verified Real-Street Demonstration Topology (Indiranagar, Bengaluru `560038`)
Using real connected OpenStreetMap nodes/ways verified in Phase 0 (`© OpenStreetMap contributors`, ODbL), seeded initially **without** Partner A's contributed landmark or destination entrance knowledge so Scenario 1 runs genuinely from clean baseline orders:

- **Pickup Hub:** `100 Feet Rd × 9th Main Rd` (Node `448306395`, `12.972019, 77.641239`).
- **Shared Approach (`9th Main Rd` Eastbound, bearing `~89°`):**
  - `SEG_9TH_MAIN_W`: `(12.972019, 77.641239)` → `2nd Cross` `(12.972047, 77.642349)` (~121 m)
  - `SEG_9TH_MAIN_E`: `(12.972047, 77.642349)` → `3rd Cross` `(12.972058, 77.642774)` → `4th Cross` `(12.972070, 77.643222)` (~95 m)
  - **Fictional Landmark (`Ganesh Medical` — contributed live in Scenario 1):** near `(12.972058, 77.642774)` on `SEG_9TH_MAIN_E`.
- **Route Branch A (Delivery 1 & 2 → Fictional House A):**
  - Turn South at `4th Cross` (`SEG_4TH_CROSS_S`, bearing `~178°`): `(12.972070, 77.643222)` → `(12.971646, 77.643236)` (~47 m)
  - Turn East onto `10th Main Rd` (`SEG_10TH_MAIN`, bearing `~89°`): `(12.971646, 77.643236)` → `(12.971666, 77.644089)` (~93 m)
  - **Fictional House A (`No. 42, Lotus Residency, 10th Main Rd, Indiranagar 560038`):**
    - Actual entrance (contributed live in Scenario 1): `(12.971664, 77.644020)` (*"White house with a blue gate"*).
    - Displaced customer map pin (Delivery 2): `(12.971410, 77.644150)` (~29 m off onto rear compound!).
    - Neighbour conflict test (`No. 44, Lotus Residency`): `(12.971668, 77.644200)` (~19 m away — must NEVER merge!).
    - Apartment scoping test: `Flat 1A` vs `Flat 3B` inside `No. 42, Lotus Residency`.
- **Route Branch B (Delivery 3 → Fictional House B):**
  - Shares `SEG_9TH_MAIN_W → SEG_9TH_MAIN_E` past `Ganesh Medical`, then turns **North** onto `4th Cross` (`SEG_4TH_CROSS_N`, bearing `~358°`): `(12.972070, 77.643222)` → `(12.972590, 77.643204)` (~58 m), then East onto `8th Main Rd` (`SEG_8TH_MAIN`): → `(12.972637, 77.644437)`.
  - **Fictional House B (`No. 18, Banyan Courtyard, 8th Main Rd, Indiranagar 560038`):** `(12.972628, 77.644250)`.
- **Negative Spatial Isolation Roads (Parallel / Compound-Separated):**
  - `11th Main Rd` (`SEG_11TH_MAIN`, ~88 m south of `10th Main Rd`) and `3rd Cross Rd` (`SEG_3RD_CROSS`, ~48 m west of `4th Cross Rd`) are seeded in the road topology for automated negative retrieval tests (using synthetic test fixtures).

### 9.2 Simulator, Inspector & Secure Demo Reset
- **GPS Simulator:** Play/Pause, speed (`0 km/h`, `18 km/h`, `35 km/h`), Route-Progress slider (including Jump buttons to test stale-cue skipping), Off-Route Detour button (shifts GPS 45 m south onto parallel lane), and explicit `SAFELY_PARKED` toggle.
- **Shared DB Memory Inspector Drawer:** Live read-only tabs querying PostgreSQL (`Physical Addresses & Pins`, `Landmarks & Route Instructions`, `Destination & Unit Notes`, `Validations & Conflicts`, `Announced Cues Log`).
- **One-Click Demo Reset (`POST /api/demo/reset`):** Guarded by **two independent checks** (returns `403 Forbidden` if either fails):
  1. Runtime configuration explicitly sets `ALLOW_DEMO_RESET=true` and `APP_ENV=demo`.
  2. Database `app_metadata` contains `demo_sandbox = 'true'` (established **only** during explicit demo sandbox provisioning, never by ordinary migrations).

---

## 10. Docker Startup & Migration Strategy

- **Multi-stage `Dockerfile`:**
  1. `deps`: `node:22-alpine`, `npm ci` (pinned `package-lock.json`).
  2. `builder`: copies source, sets `NEXT_TELEMETRY_DISABLED=1`, runs `npm run build` (`output: 'standalone'`). All DB routes/pages declare `export const dynamic = 'force-dynamic'` so `next build` requires **zero** live PostgreSQL connection.
  3. `runner`: installs `espeak-ng` (or uses Debian slim `node:22-bookworm-slim` / Alpine `espeak-ng` verified for `en`, `ta`, `hi` WAV generation inside container), copies `.next/standalone`, `.next/static`, `public/`, `migrations/`, `scripts/migrate.mjs`, `scripts/seed.mjs`, and **explicitly ensures `pg` (node-postgres) is present in `node_modules` inside the runtime container** so plain Node.js `.mjs` scripts run with zero dev dependencies (`tsx`/`ts-node`). Binds `HOSTNAME=0.0.0.0`, `PORT=3000`.
- **`docker-compose.yml`:**
  - `db`: `postgis/postgis:16-3.5-alpine`, healthcheck `pg_isready -U deliveryvoice -d deliveryvoice`, **NO public host port `5432` mapping** (isolated strictly on internal Docker bridge network), named volume `pgdata`.
  - `app`: `depends_on: db: condition: service_healthy`, exposes `3000:3000`, defaults cleanly to internal `DATABASE_URL` + `APP_ENV=demo` + `ALLOW_DEMO_RESET=true` + `DEMO_SANDBOX_PROVISION=true` with zero `.env` required, running `sh -c "node scripts/migrate.mjs && node scripts/seed.mjs && node server.js"`.
- **Idempotency:** `scripts/migrate.mjs` tracks applied SQL files in `schema_migrations (filename PK, applied_at)` inside transactions without setting `demo_sandbox='true'`. `scripts/seed.mjs` uses `ON CONFLICT DO NOTHING` and provisions `app_metadata(demo_sandbox='true')` strictly when `DEMO_SANDBOX_PROVISION=true` on the demo database.
