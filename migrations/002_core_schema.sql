-- 002_core_schema.sql
-- Core geography, address resolution, delivery lifecycle, and multi-observation shared voice memory.
-- NOTE: Ordinary migrations must NEVER set demo_sandbox = 'true' in app_metadata.

CREATE TABLE IF NOT EXISTS app_metadata (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS road_nodes (
  id TEXT PRIMARY KEY,
  osm_node_id BIGINT UNIQUE,
  intersection_label TEXT,
  location GEOGRAPHY(Point, 4326) NOT NULL
);

CREATE TABLE IF NOT EXISTS road_segments (
  id TEXT PRIMARY KEY,
  osm_way_id BIGINT,
  road_name TEXT NOT NULL,
  highway_type TEXT NOT NULL,
  from_node_id TEXT NOT NULL REFERENCES road_nodes(id),
  to_node_id TEXT NOT NULL REFERENCES road_nodes(id),
  is_oneway BOOLEAN NOT NULL DEFAULT FALSE,
  forward_bearing_deg DOUBLE PRECISION NOT NULL,
  reverse_bearing_deg DOUBLE PRECISION NOT NULL,
  length_m DOUBLE PRECISION NOT NULL CHECK (length_m > 0),
  geom GEOGRAPHY(LineString, 4326) NOT NULL
);

CREATE TABLE IF NOT EXISTS physical_addresses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  canonical_house_num TEXT NOT NULL,
  canonical_building TEXT,
  canonical_street TEXT NOT NULL,
  canonical_locality TEXT NOT NULL,
  postal_code TEXT NOT NULL,
  normalized_text TEXT NOT NULL,
  -- ONLY set/updated by verified rider entrance observations; NEVER overwritten by customer pins
  building_entrance_geog GEOGRAPHY(Point, 4326),
  building_entrance_desc TEXT,
  entrance_confidence TEXT NOT NULL DEFAULT 'UNVERIFIED'
    CHECK (entrance_confidence IN ('UNVERIFIED', 'SINGLE_OBSERVATION', 'CONFIRMED', 'CONFLICTING')),
  is_demo_fixture BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS address_units (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  physical_address_id UUID NOT NULL REFERENCES physical_addresses(id) ON DELETE CASCADE,
  unit_number TEXT NOT NULL,
  normalized_unit TEXT NOT NULL,
  unit_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (physical_address_id, normalized_unit)
);

CREATE TABLE IF NOT EXISTS address_aliases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  physical_address_id UUID NOT NULL REFERENCES physical_addresses(id) ON DELETE CASCADE,
  raw_text TEXT NOT NULL,
  normalized_text TEXT NOT NULL,
  source_platform TEXT NOT NULL,
  confirmed_by_partner_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS customer_map_pins (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  physical_address_id UUID NOT NULL REFERENCES physical_addresses(id) ON DELETE CASCADE,
  external_order_ref TEXT NOT NULL,
  pin_geog GEOGRAPHY(Point, 4326) NOT NULL,
  pin_accuracy_m DOUBLE PRECISION,
  displacement_from_entrance_m DOUBLE PRECISION,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS external_platform_mappings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_name TEXT NOT NULL,
  external_address_key TEXT NOT NULL,
  physical_address_id UUID NOT NULL REFERENCES physical_addresses(id) ON DELETE CASCADE,
  unit_id UUID REFERENCES address_units(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (platform_name, external_address_key)
);

CREATE TABLE IF NOT EXISTS delivery_partners (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  preferred_language TEXT NOT NULL CHECK (preferred_language IN ('en', 'ta', 'hi', 'tanglish', 'hinglish')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS delivery_orders (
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
CREATE UNIQUE INDEX IF NOT EXISTS uq_one_active_stop_per_partner
  ON delivery_orders (partner_id)
  WHERE status IN ('STOP_ACTIVATED', 'DESTINATION_ARRIVED');

CREATE TABLE IF NOT EXISTS delivery_lifecycle_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES delivery_orders(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  previous_status TEXT,
  new_status TEXT NOT NULL,
  payload_json JSONB,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Immutable capture-start GPS & safety snapshot per voice utterance
CREATE TABLE IF NOT EXISTS voice_contributions (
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
  captured_at TIMESTAMPTZ NOT NULL,
  incoming_segment_id TEXT REFERENCES road_segments(id),
  outgoing_segment_id TEXT REFERENCES road_segments(id),
  lisr_payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Reusable geographical landmark entity (separated from route-specific instructions)
CREATE TABLE IF NOT EXISTS landmarks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_contribution_id UUID REFERENCES voice_contributions(id) ON DELETE SET NULL,
  canonical_name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  landmark_category TEXT NOT NULL CHECK (landmark_category IN ('MEDICAL', 'SHOP', 'TEMPLE', 'JUNCTION', 'GATE', 'HAZARD', 'OTHER')),
  landmark_anchor GEOGRAPHY(Point, 4326),
  status TEXT NOT NULL DEFAULT 'UNVERIFIED'
    CHECK (status IN ('UNRESOLVED_LOCATION', 'UNVERIFIED', 'CONFIRMED', 'CONFLICTING', 'OUTDATED')),
  verification_count INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Route-specific directional instruction with distinct landmark_anchor, maneuver_point, and announcement_point/trigger_offset_m
CREATE TABLE IF NOT EXISTS route_instructions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  voice_contribution_id UUID REFERENCES voice_contributions(id) ON DELETE CASCADE,
  landmark_id UUID REFERENCES landmarks(id) ON DELETE CASCADE,
  contributor_partner_id TEXT NOT NULL REFERENCES delivery_partners(id),
  source_order_id UUID REFERENCES delivery_orders(id) ON DELETE SET NULL,
  incoming_segment_id TEXT REFERENCES road_segments(id),
  outgoing_segment_id TEXT REFERENCES road_segments(id),
  travel_bearing_deg DOUBLE PRECISION NOT NULL,
  proximal_binding TEXT NOT NULL CHECK (proximal_binding IN ('PROXIMAL', 'REMOTE_UNBOUND')),
  action_type TEXT NOT NULL CHECK (action_type IN ('LANDMARK_PASS', 'TURN_LEFT', 'TURN_RIGHT', 'GO_STRAIGHT', 'WATCH_HAZARD', 'LANDMARK_NOTE')),
  relative_side TEXT CHECK (relative_side IN ('LEFT', 'RIGHT', 'OPPOSITE', 'CENTER')),
  maneuver_point GEOGRAPHY(Point, 4326),
  announcement_point GEOGRAPHY(Point, 4326),
  trigger_offset_m DOUBLE PRECISION NOT NULL DEFAULT 45.0 CHECK (trigger_offset_m >= 0),
  semantic_payload JSONB NOT NULL,
  reliability_state TEXT NOT NULL DEFAULT 'UNVERIFIED'
    CHECK (reliability_state IN ('UNVERIFIED', 'CONFIRMED', 'CONFLICTING', 'OUTDATED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS destination_observations (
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

CREATE TABLE IF NOT EXISTS memory_validations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  target_type TEXT NOT NULL CHECK (target_type IN ('LANDMARK', 'ROUTE_INSTRUCTION', 'DESTINATION_OBSERVATION', 'ENTRANCE')),
  target_id UUID NOT NULL,
  validator_partner_id TEXT NOT NULL REFERENCES delivery_partners(id),
  verdict TEXT NOT NULL CHECK (verdict IN ('CONFIRM', 'CONFLICT', 'MARK_OUTDATED')),
  supersedes_id UUID,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS session_announced_cues (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES delivery_orders(id) ON DELETE CASCADE,
  cue_key TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('SPOKEN', 'SKIPPED_STALE', 'SUPPRESSED_CONFLICT')),
  progress_m DOUBLE PRECISION NOT NULL,
  spoken_text TEXT,
  language_used TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (order_id, cue_key)
);
