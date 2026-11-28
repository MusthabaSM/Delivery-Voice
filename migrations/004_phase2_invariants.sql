-- 004_phase2_invariants.sql
-- Additive Phase 2 schema invariants: server-maintained partner session state,
-- building uniqueness, idempotency keys, source tagging, and preloaded stop memory.

CREATE TABLE IF NOT EXISTS partner_sessions (
  partner_id TEXT PRIMARY KEY REFERENCES delivery_partners(id) ON DELETE CASCADE,
  active_order_id UUID REFERENCES delivery_orders(id) ON DELETE SET NULL,
  safety_state TEXT NOT NULL DEFAULT 'MOVING'
    CHECK (safety_state IN ('MOVING', 'STOPPED_IN_TRAFFIC', 'SAFELY_PARKED')),
  speed_kmh DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (speed_kmh >= 0),
  current_geog GEOGRAPHY(Point, 4326),
  current_accuracy_m DOUBLE PRECISION NOT NULL DEFAULT 8.0,
  current_bearing_deg DOUBLE PRECISION NOT NULL DEFAULT 0,
  current_segment_id TEXT REFERENCES road_segments(id),
  route_progress_m DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (route_progress_m >= 0),
  parked_since TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_partner_sessions_active_order
  ON partner_sessions (active_order_id);

-- Prevent duplicate canonical physical building rows
CREATE UNIQUE INDEX IF NOT EXISTS uq_physical_addresses_canonical
  ON physical_addresses (
    lower(canonical_house_num),
    lower(canonical_street),
    lower(canonical_locality),
    postal_code
  );

-- Prevent duplicate address aliases per building + normalized text + platform
CREATE UNIQUE INDEX IF NOT EXISTS uq_address_aliases_norm
  ON address_aliases (physical_address_id, normalized_text, source_platform);

ALTER TABLE delivery_orders
  ADD COLUMN IF NOT EXISTS preloaded_memory_json JSONB;

ALTER TABLE voice_contributions
  ADD COLUMN IF NOT EXISTS source_type TEXT NOT NULL DEFAULT 'SIMULATED_STRUCTURED_FIXTURE'
    CHECK (source_type IN ('SIMULATED_STRUCTURED_FIXTURE', 'WISPR_FLOW_DICTATION', 'WEB_SPEECH_API')),
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_voice_contributions_idempotency
  ON voice_contributions (contributor_partner_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE route_instructions
  ADD COLUMN IF NOT EXISTS traversal_direction TEXT NOT NULL DEFAULT 'forward'
    CHECK (traversal_direction IN ('forward', 'reversed')),
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_route_instructions_idempotency
  ON route_instructions (contributor_partner_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_memory_validations_target
  ON memory_validations (target_type, target_id, created_at DESC);

-- Ensure seeded partners always have a server-side session row
INSERT INTO partner_sessions (partner_id, safety_state)
SELECT id, 'MOVING' FROM delivery_partners
ON CONFLICT (partner_id) DO NOTHING;
