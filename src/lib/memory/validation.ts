import type { PoolClient } from 'pg';

export type ValidationTargetType =
  | 'LANDMARK'
  | 'ROUTE_INSTRUCTION'
  | 'DESTINATION_OBSERVATION'
  | 'ENTRANCE';

export type ValidationVerdict = 'CONFIRM' | 'CONFLICT' | 'MARK_OUTDATED';

export class MemoryValidationError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
  }
}

export async function validateMemoryObservation(
  client: PoolClient,
  input: {
    targetType: ValidationTargetType;
    targetId: string;
    validatorPartnerId: string;
    verdict: ValidationVerdict;
    notes?: string | null;
    competingNote?: string | null;
  }
): Promise<{
  validationId: string;
  newState: string;
  competingObservationId: string | null;
  deduplicated?: boolean;
  reason?: string;
}> {
  // Verify target exists and inspect contributor ownership + current verification state
  let existingRowCount = 0;
  let contributorPartnerId: string | null = null;
  let currentState = 'UNVERIFIED';
  let destinationRow:
    | {
        physical_address_id: string;
        unit_id: string | null;
        observation_scope: string;
        contributor_language: string;
      }
    | undefined;

  if (input.targetType === 'LANDMARK') {
    const res = await client.query<{
      id: string;
      current_state: string;
      contributor_partner_id: string | null;
    }>(
      `SELECT l.id, l.status AS current_state, vc.contributor_partner_id
       FROM landmarks l
       JOIN voice_contributions vc ON vc.id = l.source_contribution_id
       WHERE l.id = $1
       FOR UPDATE OF l`,
      [input.targetId]
    );
    existingRowCount = res.rowCount ?? 0;
    currentState = res.rows[0]?.current_state ?? 'UNVERIFIED';
    contributorPartnerId = res.rows[0]?.contributor_partner_id ?? null;
  } else if (input.targetType === 'ROUTE_INSTRUCTION') {
    const res = await client.query<{
      id: string;
      current_state: string;
      contributor_partner_id: string | null;
    }>(
      `SELECT id, reliability_state AS current_state, contributor_partner_id
       FROM route_instructions
       WHERE id = $1
       FOR UPDATE`,
      [input.targetId]
    );
    existingRowCount = res.rowCount ?? 0;
    currentState = res.rows[0]?.current_state ?? 'UNVERIFIED';
    contributorPartnerId = res.rows[0]?.contributor_partner_id ?? null;
  } else if (input.targetType === 'DESTINATION_OBSERVATION' || input.targetType === 'ENTRANCE') {
    const res = await client.query<{
      physical_address_id: string;
      unit_id: string | null;
      observation_scope: string;
      contributor_language: string;
      current_state: string;
      contributor_partner_id: string | null;
    }>(
      `SELECT physical_address_id, unit_id, observation_scope, contributor_language,
              reliability_state AS current_state, contributor_partner_id
       FROM destination_observations WHERE id = $1 FOR UPDATE`,
      [input.targetId]
    );
    existingRowCount = res.rowCount ?? 0;
    destinationRow = res.rows[0];
    currentState = res.rows[0]?.current_state ?? 'UNVERIFIED';
    contributorPartnerId = res.rows[0]?.contributor_partner_id ?? null;
  }

  if (existingRowCount === 0) {
    throw new MemoryValidationError(
      `Target ${input.targetType} (${input.targetId}) not found.`,
      404
    );
  }

  // Prevent same-partner self-confirmation or repeat CONFIRM from inflating verification_count
  // or promoting single-rider observations to independent CONFIRMED status during replays.
  if (input.verdict === 'CONFIRM') {
    if (contributorPartnerId && contributorPartnerId === input.validatorPartnerId) {
      return {
        validationId: 'self-confirmation-blocked',
        newState: currentState,
        competingObservationId: null,
        deduplicated: true,
        reason: 'Original contributor cannot independently confirm their own observation.',
      };
    }

    const priorConfirmRes = await client.query<{ id: string }>(
      `SELECT id
       FROM memory_validations
       WHERE target_id = $1
         AND validator_partner_id = $2
         AND verdict = 'CONFIRM'
         AND (
           target_type = $3
           OR (target_type IN ('DESTINATION_OBSERVATION', 'ENTRANCE') AND $3 IN ('DESTINATION_OBSERVATION', 'ENTRANCE'))
         )
       ORDER BY created_at ASC
       LIMIT 1`,
      [input.targetId, input.validatorPartnerId, input.targetType]
    );

    if ((priorConfirmRes.rowCount ?? 0) > 0) {
      return {
        validationId: priorConfirmRes.rows[0].id,
        newState: currentState,
        competingObservationId: null,
        deduplicated: true,
        reason: 'Partner already confirmed this observation.',
      };
    }
  }

  // Append provenance validation event (never silently delete or overwrite original)
  const valRes = await client.query<{ id: string }>(
    `INSERT INTO memory_validations (target_type, target_id, validator_partner_id, verdict, notes)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [
      input.targetType,
      input.targetId,
      input.validatorPartnerId,
      input.verdict,
      input.notes ?? input.competingNote ?? null,
    ]
  );

  const newState =
    input.verdict === 'CONFIRM'
      ? 'CONFIRMED'
      : input.verdict === 'CONFLICT'
        ? 'CONFLICTING'
        : 'OUTDATED';

  if (input.targetType === 'LANDMARK') {
    await client.query(
      `UPDATE landmarks
       SET status = CASE WHEN status = 'UNRESOLVED_LOCATION' AND $2 <> 'OUTDATED' THEN status ELSE $2 END,
           verification_count = CASE WHEN $3 = 'CONFIRM' THEN verification_count + 1 ELSE verification_count END,
           updated_at = now()
       WHERE id = $1`,
      [input.targetId, newState, input.verdict]
    );
  } else if (input.targetType === 'ROUTE_INSTRUCTION') {
    await client.query(
      `UPDATE route_instructions SET reliability_state = $2 WHERE id = $1`,
      [input.targetId, newState]
    );
  } else {
    await client.query(
      `UPDATE destination_observations SET reliability_state = $2 WHERE id = $1`,
      [input.targetId, newState]
    );
    if (destinationRow?.observation_scope === 'ENTRANCE') {
      await client.query(
        `UPDATE physical_addresses
         SET entrance_confidence = $2, updated_at = now()
         WHERE id = $1`,
        [
          destinationRow.physical_address_id,
          input.verdict === 'CONFLICT'
            ? 'CONFLICTING'
            : input.verdict === 'CONFIRM'
              ? 'CONFIRMED'
              : 'UNVERIFIED',
        ]
      );
    }
  }

  // If CONFLICT includes a competing observation text for destination, store it alongside original
  let competingObservationId: string | null = null;
  if (
    input.verdict === 'CONFLICT' &&
    input.competingNote &&
    destinationRow
  ) {
    const compRes = await client.query<{ id: string }>(
      `INSERT INTO destination_observations (
         physical_address_id, unit_id, contributor_partner_id,
         observation_scope, semantic_payload, raw_transcript,
         contributor_language, captured_at, reliability_state
       )
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'en', now(), 'CONFLICTING')
       RETURNING id`,
      [
        destinationRow.physical_address_id,
        destinationRow.unit_id,
        input.validatorPartnerId,
        destinationRow.observation_scope,
        JSON.stringify({ accessNote: input.competingNote, supersedesObservationId: input.targetId }),
        input.competingNote,
      ]
    );
    competingObservationId = compRes.rows[0].id;
  }

  return {
    validationId: valRes.rows[0].id,
    newState,
    competingObservationId,
  };
}
