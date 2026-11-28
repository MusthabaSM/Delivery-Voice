import type { PoolClient } from 'pg';
import {
  ADDRESS_RESOLUTION_CONFIG,
  type AddressResolutionConfig,
} from '@/lib/address/config';
import { normalizeAddress, type NormalizedAddressComponents } from '@/lib/address/normalizer';

export type ResolutionBand = 'AUTO_MATCH' | 'NEEDS_CONFIRMATION' | 'NEW_ADDRESS';

export interface RejectedCandidate {
  addressId: string;
  displayText: string;
  canonicalHouseNum: string;
  postalCode: string;
  minDistM: number;
  trgmSim: number;
  reason: 'HOUSE_NUMBER_CONFLICT' | 'POSTAL_CODE_CONFLICT';
}

export interface CandidateBreakdown {
  addressId: string;
  displayText: string;
  canonicalHouseNum: string;
  postalCode: string;
  trgmSim: number;
  minDistM: number | null;
  hasSpatialReference: boolean;
  proximityScore: number;
  houseMatch: boolean;
  postalMatch: boolean;
  externalMappingMatch: boolean;
  totalScore: number;
}

export interface AddressResolutionResult {
  band: ResolutionBand;
  resolvedAddressId: string | null;
  resolvedUnitId: string | null;
  score: number;
  marginToSecond: number | null;
  reasons: string[];
  memoryExposureBlocked: boolean;
  parsed: NormalizedAddressComponents;
  matchedFactors: {
    trgmSim: number;
    minDistM: number | null;
    houseMatch: boolean;
    postalMatch: boolean;
    externalMappingMatch: boolean;
  } | null;
  candidates: CandidateBreakdown[];
  rejectedCandidates: RejectedCandidate[];
  configUsed: AddressResolutionConfig;
}

export interface ResolveAddressInput {
  rawAddressText: string;
  unitText?: string | null;
  pinLat: number;
  pinLng: number;
  platformName?: string;
  externalAddressKey?: string | null;
  persistUnitIfMatched?: boolean;
}

interface CandidateRow {
  id: string;
  canonical_house_num: string;
  canonical_building: string | null;
  canonical_street: string;
  canonical_locality: string;
  postal_code: string;
  normalized_text: string;
  trgm_sim: number;
  min_dist_m: number | null;
  has_spatial_ref: boolean;
  ext_map_match: boolean;
}

export async function resolveAddress(
  client: PoolClient,
  input: ResolveAddressInput,
  config: AddressResolutionConfig = ADDRESS_RESOLUTION_CONFIG
): Promise<AddressResolutionResult> {
  const parsed = normalizeAddress(input.rawAddressText, input.unitText);

  const candidatesRes = await client.query<CandidateRow>(
    `WITH pin_pt AS (
       SELECT ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography AS geog
     ),
     ext_map AS (
       SELECT physical_address_id
       FROM external_platform_mappings
       WHERE $5::text IS NOT NULL AND $6::text IS NOT NULL
         AND platform_name = $5 AND external_address_key = $6
     )
     SELECT
       pa.id,
       pa.canonical_house_num,
       pa.canonical_building,
       pa.canonical_street,
       pa.canonical_locality,
       pa.postal_code,
       pa.normalized_text,
       GREATEST(
         similarity(pa.normalized_text, $3),
         COALESCE(
           (SELECT MAX(similarity(aa.normalized_text, $3))
            FROM address_aliases aa WHERE aa.physical_address_id = pa.id),
           0
         )
       )::double precision AS trgm_sim,
       NULLIF(
         LEAST(
           COALESCE(ST_Distance(pa.building_entrance_geog, pin_pt.geog), 999999),
           COALESCE(
             (SELECT MIN(ST_Distance(cmp.pin_geog, pin_pt.geog))
              FROM customer_map_pins cmp WHERE cmp.physical_address_id = pa.id),
             999999
           )
         ),
         999999
       )::double precision AS min_dist_m,
       (
         pa.building_entrance_geog IS NOT NULL
         OR EXISTS (SELECT 1 FROM customer_map_pins cmp WHERE cmp.physical_address_id = pa.id)
       ) AS has_spatial_ref,
       EXISTS (SELECT 1 FROM ext_map em WHERE em.physical_address_id = pa.id) AS ext_map_match
     FROM physical_addresses pa, pin_pt
     WHERE
       (pa.building_entrance_geog IS NOT NULL AND ST_DWithin(pa.building_entrance_geog, pin_pt.geog, $4))
       OR EXISTS (
         SELECT 1 FROM customer_map_pins cmp
         WHERE cmp.physical_address_id = pa.id AND ST_DWithin(cmp.pin_geog, pin_pt.geog, $4)
       )
       OR similarity(pa.normalized_text, $3) >= $7
       OR EXISTS (
         SELECT 1 FROM address_aliases aa
         WHERE aa.physical_address_id = pa.id AND similarity(aa.normalized_text, $3) >= $7
       )
       OR EXISTS (SELECT 1 FROM ext_map em WHERE em.physical_address_id = pa.id)`,
    [
      input.pinLng,
      input.pinLat,
      parsed.normalizedText,
      config.candidateRadiusM,
      input.platformName ?? null,
      input.externalAddressKey ?? null,
      config.minTrigramRetrievalSimilarity,
    ]
  );

  const rejectedCandidates: RejectedCandidate[] = [];
  const surviving: CandidateBreakdown[] = [];

  for (const row of candidatesRes.rows) {
    const displayText = [
      row.canonical_house_num,
      row.canonical_building,
      row.canonical_street,
      row.canonical_locality,
      row.postal_code,
    ]
      .filter(Boolean)
      .join(', ');

    const candidateHouse = row.canonical_house_num.trim().toLowerCase();
    const distM = row.min_dist_m;

    // Hard Gate 1: Conflicting house numbers NEVER merge (12 vs 14, 12/4 vs 12/5, 12-a vs 12-b)
    if (parsed.houseNumber && candidateHouse && parsed.houseNumber !== candidateHouse) {
      rejectedCandidates.push({
        addressId: row.id,
        displayText,
        canonicalHouseNum: row.canonical_house_num,
        postalCode: row.postal_code,
        minDistM: distM ?? 999999,
        trgmSim: row.trgm_sim,
        reason: 'HOUSE_NUMBER_CONFLICT',
      });
      continue;
    }

    // Hard Gate 2: Conflicting 6-digit postal codes NEVER merge
    if (parsed.pincode && row.postal_code && parsed.pincode !== row.postal_code) {
      rejectedCandidates.push({
        addressId: row.id,
        displayText,
        canonicalHouseNum: row.canonical_house_num,
        postalCode: row.postal_code,
        minDistM: distM ?? 999999,
        trgmSim: row.trgm_sim,
        reason: 'POSTAL_CODE_CONFLICT',
      });
      continue;
    }

    // Missing house number is NEVER a positive match
    const houseMatch = Boolean(
      parsed.houseNumber && candidateHouse && parsed.houseNumber === candidateHouse
    );
    const postalMatch = Boolean(parsed.pincode && row.postal_code === parsed.pincode);
    const proximityScore =
      distM !== null ? Math.max(0, 1 - distM / config.candidateRadiusM) : 0;

    let totalScore =
      config.weights.trigram * row.trgm_sim +
      config.weights.proximity * proximityScore +
      config.weights.houseNumber * (houseMatch ? 1 : 0) +
      config.weights.postalCode * (postalMatch ? 1 : 0);

    if (row.ext_map_match && houseMatch) {
      totalScore = Math.min(1, totalScore + 0.1);
    }

    surviving.push({
      addressId: row.id,
      displayText,
      canonicalHouseNum: row.canonical_house_num,
      postalCode: row.postal_code,
      trgmSim: Number(row.trgm_sim.toFixed(4)),
      minDistM: distM !== null ? Number(distM.toFixed(2)) : null,
      hasSpatialReference: row.has_spatial_ref,
      proximityScore: Number(proximityScore.toFixed(4)),
      houseMatch,
      postalMatch,
      externalMappingMatch: row.ext_map_match,
      totalScore: Number(totalScore.toFixed(4)),
    });
  }

  surviving.sort((a, b) => b.totalScore - a.totalScore);

  const top1 = surviving[0] ?? null;
  const top2 = surviving[1] ?? null;
  const marginToSecond =
    top1 && top2 ? Number((top1.totalScore - top2.totalScore).toFixed(4)) : null;

  const reasons: string[] = [];

  if (!parsed.houseNumber) {
    reasons.push('MISSING_HOUSE_NUMBER');
  }
  if (rejectedCandidates.length > 0) {
    reasons.push(`REJECTED_${rejectedCandidates.length}_STRUCTURAL_CONFLICTS`);
  }

  let band: ResolutionBand = 'NEW_ADDRESS';
  let resolvedAddressId: string | null = null;
  let resolvedUnitId: string | null = null;
  let memoryExposureBlocked = false;

  if (top1) {
    const withinMaxDist =
      top1.hasSpatialReference &&
      top1.minDistM !== null &&
      top1.minDistM <= config.autoMatchMaxDistanceM;
    const exactUnpinnedCanonicalMatch =
      !top1.hasSpatialReference &&
      top1.trgmSim >= config.autoMatchExactUnpinnedMinTrigram &&
      top1.houseMatch &&
      top1.postalMatch;
    const sufficientMargin =
      marginToSecond === null || marginToSecond >= config.autoMatchMinMargin;

    if (
      parsed.houseNumber &&
      top1.houseMatch &&
      top1.trgmSim >= config.autoMatchMinTrigram &&
      (withinMaxDist || exactUnpinnedCanonicalMatch) &&
      (top1.totalScore >= config.autoMatchMinScore || exactUnpinnedCanonicalMatch) &&
      sufficientMargin
    ) {
      band = 'AUTO_MATCH';
      resolvedAddressId = top1.addressId;
      reasons.push(
        exactUnpinnedCanonicalMatch
          ? 'EXACT_CANONICAL_UNPINNED_MATCH'
          : 'SPATIAL_AND_STRUCTURAL_AUTO_MATCH'
      );
    } else if (
      top1.totalScore >= config.needsConfirmationMinScore ||
      (!parsed.houseNumber && top1.trgmSim >= 0.4) ||
      (marginToSecond !== null && marginToSecond < config.autoMatchMinMargin && top1.trgmSim >= 0.4)
    ) {
      band = 'NEEDS_CONFIRMATION';
      memoryExposureBlocked = true;
      if (marginToSecond !== null && marginToSecond < config.autoMatchMinMargin) {
        reasons.push('INSUFFICIENT_CANDIDATE_MARGIN');
      }
      if (top1.hasSpatialReference && (top1.minDistM ?? 999999) > config.autoMatchMaxDistanceM) {
        reasons.push('DISTANCE_EXCEEDS_AUTO_MATCH_RADIUS');
      }
      if (reasons.length === 0 || (reasons.length === 1 && reasons[0].startsWith('REJECTED_'))) {
        reasons.push('BELOW_AUTO_MATCH_CONFIDENCE');
      }
    } else {
      band = 'NEW_ADDRESS';
      reasons.push('SCORE_BELOW_CONFIRMATION_THRESHOLD');
    }
  } else {
    reasons.push('NO_SURVIVING_CANDIDATES');
  }

  // Unit isolation: ONLY resolve/create unit when physical building is AUTO_MATCHed
  if (band === 'AUTO_MATCH' && resolvedAddressId && parsed.unitNumber) {
    const existingUnit = await client.query<{ id: string }>(
      `SELECT id FROM address_units
       WHERE physical_address_id = $1 AND normalized_unit = $2`,
      [resolvedAddressId, parsed.unitNumber]
    );
    if (existingUnit.rowCount && existingUnit.rows[0]) {
      resolvedUnitId = existingUnit.rows[0].id;
    } else if (input.persistUnitIfMatched !== false) {
      const insertedUnit = await client.query<{ id: string }>(
        `INSERT INTO address_units (physical_address_id, unit_number, normalized_unit)
         VALUES ($1, $2, $3)
         ON CONFLICT (physical_address_id, normalized_unit)
         DO UPDATE SET unit_number = EXCLUDED.unit_number
         RETURNING id`,
        [resolvedAddressId, input.unitText?.trim() || parsed.unitNumber.toUpperCase(), parsed.unitNumber]
      );
      resolvedUnitId = insertedUnit.rows[0].id;
    }
  }

  return {
    band,
    resolvedAddressId,
    resolvedUnitId,
    score: top1 ? top1.totalScore : 0,
    marginToSecond,
    reasons,
    memoryExposureBlocked,
    parsed,
    matchedFactors: top1
      ? {
          trgmSim: top1.trgmSim,
          minDistM: top1.minDistM,
          houseMatch: top1.houseMatch,
          postalMatch: top1.postalMatch,
          externalMappingMatch: top1.externalMappingMatch,
        }
      : null,
    candidates: surviving,
    rejectedCandidates,
    configUsed: config,
  };
}

/**
 * Records an incoming customer map pin and address alias without EVER modifying
 * physical_addresses.building_entrance_geog (rider-verified entrances remain strictly separate).
 */
export async function persistCustomerPinAndAlias(
  client: PoolClient,
  params: {
    physicalAddressId: string;
    unitId: string | null;
    externalOrderRef: string;
    platformName: string;
    externalAddressKey?: string | null;
    rawAddressText: string;
    normalizedText: string;
    pinLat: number;
    pinLng: number;
    pinAccuracyM?: number | null;
  }
): Promise<void> {
  await client.query(
    `INSERT INTO customer_map_pins (
       physical_address_id, external_order_ref, pin_geog, pin_accuracy_m, displacement_from_entrance_m
     )
     SELECT
       $1,
       $2,
       ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography,
       $5,
       CASE
         WHEN pa.building_entrance_geog IS NOT NULL
         THEN ST_Distance(pa.building_entrance_geog, ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography)
         ELSE NULL
       END
     FROM physical_addresses pa
     WHERE pa.id = $1`,
    [
      params.physicalAddressId,
      params.externalOrderRef,
      params.pinLng,
      params.pinLat,
      params.pinAccuracyM ?? null,
    ]
  );

  await client.query(
    `INSERT INTO address_aliases (physical_address_id, raw_text, normalized_text, source_platform)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (physical_address_id, normalized_text, source_platform) DO NOTHING`,
    [params.physicalAddressId, params.rawAddressText, params.normalizedText, params.platformName]
  );

  if (params.externalAddressKey) {
    await client.query(
      `INSERT INTO external_platform_mappings (platform_name, external_address_key, physical_address_id, unit_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (platform_name, external_address_key) DO NOTHING`,
      [params.platformName, params.externalAddressKey, params.physicalAddressId, params.unitId]
    );
  }
}

export async function createPhysicalAddressForOrder(
  client: PoolClient,
  params: {
    parsed: NormalizedAddressComponents;
    unitText?: string | null;
    platformName: string;
    externalOrderRef: string;
    externalAddressKey?: string | null;
    pinLat: number;
    pinLng: number;
  }
): Promise<{ physicalAddressId: string; unitId: string | null }> {
  const houseNum = params.parsed.houseNumber || `unnumbered-${params.externalOrderRef.toLowerCase()}`;
  const street = params.parsed.streetName || 'Unknown Street';
  const locality = params.parsed.locality || 'Indiranagar';
  const pincode = params.parsed.pincode || '560038';
  const building = params.parsed.buildingName || null;

  const addrRes = await client.query<{ id: string }>(
    `INSERT INTO physical_addresses (
       canonical_house_num, canonical_building, canonical_street,
       canonical_locality, postal_code, normalized_text,
       building_entrance_geog, building_entrance_desc, entrance_confidence, is_demo_fixture
     )
     VALUES ($1, $2, $3, $4, $5, $6, NULL, NULL, 'UNVERIFIED', FALSE)
     ON CONFLICT (lower(canonical_house_num), lower(canonical_street), lower(canonical_locality), postal_code)
     DO UPDATE SET updated_at = now()
     RETURNING id`,
    [houseNum, building, street, locality, pincode, params.parsed.normalizedText]
  );

  const physicalAddressId = addrRes.rows[0].id;
  let unitId: string | null = null;

  if (params.parsed.unitNumber) {
    const unitRes = await client.query<{ id: string }>(
      `INSERT INTO address_units (physical_address_id, unit_number, normalized_unit)
       VALUES ($1, $2, $3)
       ON CONFLICT (physical_address_id, normalized_unit)
       DO UPDATE SET unit_number = EXCLUDED.unit_number
       RETURNING id`,
      [physicalAddressId, params.unitText?.trim() || params.parsed.unitNumber.toUpperCase(), params.parsed.unitNumber]
    );
    unitId = unitRes.rows[0].id;
  }

  await persistCustomerPinAndAlias(client, {
    physicalAddressId,
    unitId,
    externalOrderRef: params.externalOrderRef,
    platformName: params.platformName,
    externalAddressKey: params.externalAddressKey,
    rawAddressText: params.parsed.rawText,
    normalizedText: params.parsed.normalizedText,
    pinLat: params.pinLat,
    pinLng: params.pinLng,
  });

  return { physicalAddressId, unitId };
}
