-- 006_phase4_session_epoch.sql
-- Server-authoritative navigation context epoch for rejecting stale
-- out-of-order telemetry ticks across rider/order/route/reset transitions,
-- and honest client audio outcomes (CANCELLED, TEXT_ONLY, BLOCKED_AUTOPLAY).

ALTER TABLE partner_sessions
  ADD COLUMN IF NOT EXISTS context_epoch BIGINT NOT NULL DEFAULT 1;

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
      'CANCELLED',
      'TEXT_ONLY',
      'BLOCKED_AUTOPLAY',
      'SKIPPED_STALE',
      'SUPPRESSED_CONFLICT',
      'SUPPRESSED_OFF_ROUTE',
      'EXPIRED'
    ));
