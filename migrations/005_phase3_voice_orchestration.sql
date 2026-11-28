-- 005_phase3_voice_orchestration.sql
-- Phase 3 server-owned voice capture sessions, NLU provenance,
-- unresolved guidance reasons, and playback lifecycle tracking.

CREATE TABLE IF NOT EXISTS voice_capture_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id TEXT NOT NULL REFERENCES delivery_partners(id) ON DELETE CASCADE,
  order_id UUID NOT NULL REFERENCES delivery_orders(id) ON DELETE CASCADE,
  route_signature TEXT NOT NULL,
  capture_geog GEOGRAPHY(Point, 4326) NOT NULL,
  capture_lat DOUBLE PRECISION NOT NULL,
  capture_lng DOUBLE PRECISION NOT NULL,
  capture_accuracy_m DOUBLE PRECISION NOT NULL CHECK (capture_accuracy_m > 0),
  capture_bearing_deg DOUBLE PRECISION NOT NULL,
  matched_segment_id TEXT REFERENCES road_segments(id),
  route_progress_m DOUBLE PRECISION NOT NULL CHECK (route_progress_m >= 0),
  safety_state_at_start TEXT NOT NULL CHECK (safety_state_at_start = 'SAFELY_PARKED'),
  status TEXT NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'COMMITTED', 'INVALIDATED', 'EXPIRED')),
  invalidation_reason TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  committed_contribution_id UUID REFERENCES voice_contributions(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_voice_capture_sessions_partner_status
  ON voice_capture_sessions (partner_id, status, started_at DESC);

ALTER TABLE voice_contributions
  ADD COLUMN IF NOT EXISTS capture_session_id UUID REFERENCES voice_capture_sessions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS nlu_provider TEXT NOT NULL DEFAULT 'structured_fixture'
    CHECK (nlu_provider IN ('deterministic', 'gemini', 'gemini_fallback_deterministic', 'structured_fixture')),
  ADD COLUMN IF NOT EXISTS fallback_used BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS fallback_reason TEXT;

ALTER TABLE landmarks
  ADD COLUMN IF NOT EXISTS unresolved_reason TEXT;

ALTER TABLE route_instructions
  ADD COLUMN IF NOT EXISTS unresolved_reason TEXT;

ALTER TABLE partner_sessions
  ADD COLUMN IF NOT EXISTS last_nav_state TEXT NOT NULL DEFAULT 'ON_ROUTE'
    CHECK (last_nav_state IN ('ON_ROUTE', 'OFF_ROUTE')),
  ADD COLUMN IF NOT EXISTS last_spoken_cue_at TIMESTAMPTZ;

ALTER TABLE session_announced_cues
  DROP CONSTRAINT IF EXISTS session_announced_cues_outcome_check;

ALTER TABLE session_announced_cues
  ADD CONSTRAINT session_announced_cues_outcome_check
    CHECK (outcome IN (
      'ELIGIBLE',
      'QUEUED',
      'PLAYING',
      'SPOKEN',
      'FAILED',
      'SKIPPED_STALE',
      'SUPPRESSED_CONFLICT',
      'SUPPRESSED_OFF_ROUTE',
      'EXPIRED'
    ));

ALTER TABLE session_announced_cues
  ADD COLUMN IF NOT EXISTS cue_source TEXT,
  ADD COLUMN IF NOT EXISTS failure_reason TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
