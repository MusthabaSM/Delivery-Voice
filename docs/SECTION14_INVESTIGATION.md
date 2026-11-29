# Section 14 — Stale Instruction Banner Investigation

## Reported Behaviour

At ~89m route progress on Order 1 (Partner A), an instruction `"In 45m, turn left onto 10th Main Road"` appeared in the banner when a right turn onto 4th Cross Road (`215.22m`) should have been ahead.

## Route & Decision Engine Verification

Order 1 route steps (from `/api/map/context`):

| Step | Segment | Road | Bearing | Start | End |
|------|---------|------|---------|-------|-----|
| 0 | `SEG_9TH_MAIN_W` | 9th Main Road | 88.56° | 0m | 120.47m |
| 1 | `SEG_9TH_MAIN_E` | 9th Main Road | 88.49° | 120.47m | 215.22m |
| 2 | `SEG_4TH_CROSS_S` | 4th Cross Road | 178.11° | 215.22m | 262.16m |
| 3 | `SEG_10TH_MAIN` | 10th Main Road | 88.66° | 262.16m | 347.25m |

Turn junctions computed by `signedTurnAngleDeg()` in [decision-engine.ts](file:///home/musthafa/Projects/DeliveryVoice/src/lib/voice/orchestrator/decision-engine.ts):
- Step 0 → 1: angle ≈ −0.07° → `GO_STRAIGHT` (no cue generated)
- Step 1 → 2: angle ≈ +89.62° → `TURN_RIGHT` onto 4th Cross Road (`triggerStartM = 170.22m`, `expiresAtProgressM = 230.22m`)
- Step 2 → 3: angle ≈ −89.45° → `TURN_LEFT` onto 10th Main Road (`triggerStartM = 217.16m`, `expiresAtProgressM = 277.16m`)

Because `evaluateNavigationTick()` strictly enforces `proj.progressM >= cue.triggerStartM && proj.progressM <= cue.expiresAtProgressM` (line 532), the `"In 45m, turn left onto 10th Main Road"` cue **cannot** trigger at `89m`. At `89m`, `interpolatePositionAtProgress()` in [gps-simulator.ts](file:///home/musthafa/Projects/DeliveryVoice/src/lib/sim/gps-simulator.ts) also returns `upcomingTurn = TURN_RIGHT onto 4th Cross Road` (`distanceToManeuverM = 126.2m`).

## Root Cause: Stale `latestSpoken` UI State

The navigation HUD correctly showed the upcoming right turn, while the spoken instruction banner directly beneath it displayed React state `latestSpoken`. Two state-sync gaps caused `latestSpoken` to go stale:

1. `cancelContextAndResetLocalAudio()` in [DeliveryVoiceApp.tsx](file:///home/musthafa/Projects/DeliveryVoice/src/components/DeliveryVoiceApp.tsx) cleared `lastTick` and `activeCapture` on stop activation / context switch, **but did not clear `latestSpoken`**.
2. `handleSelectScenario()` switched orders and reset `simProgressM` to `0`, **without clearing `latestSpoken`**, `spokenHistory`, or `voiceTrace`.
3. Backward scrubbing (`onScrubProgress`) or stepping backward (`onStepProgress(-25)`) from past `217m` back to `~89m` hit an interval where `eligibleCues` was empty (`[]`), leaving the prior `"In 45m, turn left onto 10th Main Road"` entry in `latestSpoken` while the HUD updated to the right turn ahead.

## Fix Applied (Phase 4.1)

In [DeliveryVoiceApp.tsx](file:///home/musthafa/Projects/DeliveryVoice/src/components/DeliveryVoiceApp.tsx):
- `cancelContextAndResetLocalAudio()` now calls `setLatestSpoken(null)`.
- `handleSelectScenario()` resets `latestSpoken`, `spokenHistory`, `voiceSubmitResult`, and `voiceTrace`.
- `onScrubProgress()` and `onStepProgress()` clear `latestSpoken` if the user moves backward ahead of the cue's spoken progress (`nextM + 15 < latestSpoken.progressM`).

## Conclusion

The routing graph, turn-angle calculation, and backend cue trigger thresholds are accurate. The observed mismatch was a frontend `latestSpoken` banner state-synchronization bug, now fixed cleanly at the state boundaries without altering backend routing or decision logic.
