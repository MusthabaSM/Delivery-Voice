import type { PoolClient } from 'pg';

export type TraversalDirection = 'forward' | 'reversed';

export interface RouteSegmentStep {
  segmentId: string;
  roadName: string;
  fromNodeId: string;
  toNodeId: string;
  traversalDirection: TraversalDirection;
  bearingDeg: number;
  lengthM: number;
  startProgressM: number;
  endProgressM: number;
  coordinates: [number, number][]; // ordered along traversal direction [lng, lat]
}

export interface ComputedRoute {
  providerName: string;
  isDemoProvider: true;
  originNodeId: string;
  destinationSegmentId: string;
  destinationNodeId: string;
  originSnapDistanceM: number;
  destinationSnapDistanceM: number;
  totalLengthM: number;
  steps: RouteSegmentStep[];
  polyline: [number, number][];
}

export interface RoutingProvider {
  readonly providerName: string;
  readonly isDemoProvider: boolean;
  computeRoute(
    client: PoolClient,
    origin: { lat: number; lng: number },
    destination: { lat: number; lng: number }
  ): Promise<ComputedRoute>;
}

export class RouteNotConnectedError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 422) {
    super(message);
    this.statusCode = statusCode;
  }
}

interface NodeRow {
  id: string;
  lng: number;
  lat: number;
}

interface SegmentRow {
  id: string;
  road_name: string;
  from_node_id: string;
  to_node_id: string;
  is_oneway: boolean;
  forward_bearing_deg: number;
  reverse_bearing_deg: number;
  length_m: number;
  geojson: string;
}

interface DirectedEdge {
  segmentId: string;
  roadName: string;
  fromNodeId: string;
  toNodeId: string;
  traversalDirection: TraversalDirection;
  bearingDeg: number;
  lengthM: number;
  coordinates: [number, number][];
}

const MAX_NETWORK_SNAP_M = 180;

export function haversineDistanceM(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

export function angularDeltaDeg(a: number, b: number): number {
  const diff = ((a - b + 540) % 360) - 180;
  return Math.abs(diff);
}

/**
 * Signed turn angle from incomingBearing -> outgoingBearing in [-180, 180].
 * Positive = clockwise (right turn), Negative = counter-clockwise (left turn).
 */
export function signedTurnAngleDeg(incomingBearing: number, outgoingBearing: number): number {
  return ((outgoingBearing - incomingBearing + 540) % 360) - 180;
}

function projectOntoCoordinates(
  coords: [number, number][],
  pt: { lat: number; lng: number }
): { fraction: number; distanceM: number; projectedCoord: [number, number] } {
  const originLat = coords[0][1];
  const mPerDegLat = 111320;
  const mPerDegLng = 111320 * Math.cos((originLat * Math.PI) / 180);

  const px = (pt.lng - coords[0][0]) * mPerDegLng;
  const py = (pt.lat - coords[0][1]) * mPerDegLat;

  const subLengths: number[] = [];
  let totalGeomM = 0;
  for (let i = 0; i < coords.length - 1; i += 1) {
    const dx = (coords[i + 1][0] - coords[i][0]) * mPerDegLng;
    const dy = (coords[i + 1][1] - coords[i][1]) * mPerDegLat;
    const len = Math.hypot(dx, dy);
    subLengths.push(len);
    totalGeomM += len;
  }

  let bestDist = Infinity;
  let bestFraction = 0;
  let bestCoord: [number, number] = coords[0];
  let cumM = 0;

  for (let i = 0; i < coords.length - 1; i += 1) {
    const ax = (coords[i][0] - coords[0][0]) * mPerDegLng;
    const ay = (coords[i][1] - coords[0][1]) * mPerDegLat;
    const bx = (coords[i + 1][0] - coords[0][0]) * mPerDegLng;
    const by = (coords[i + 1][1] - coords[0][1]) * mPerDegLat;
    const vx = bx - ax;
    const vy = by - ay;
    const vLenSq = vx * vx + vy * vy;
    const t = vLenSq > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / vLenSq)) : 0;

    const projX = ax + t * vx;
    const projY = ay + t * vy;
    const dist = Math.hypot(px - projX, py - projY);

    if (dist < bestDist) {
      bestDist = dist;
      bestFraction = totalGeomM > 0 ? (cumM + t * subLengths[i]) / totalGeomM : 0;
      bestCoord = [
        Number((coords[i][0] + t * (coords[i + 1][0] - coords[i][0])).toFixed(6)),
        Number((coords[i][1] + t * (coords[i + 1][1] - coords[i][1])).toFixed(6)),
      ];
    }
    cumM += subLengths[i];
  }

  return { fraction: bestFraction, distanceM: bestDist, projectedCoord: bestCoord };
}

function truncateCoordinatesAtFraction(
  coords: [number, number][],
  fraction: number
): [number, number][] {
  if (fraction >= 0.995) return coords;
  if (fraction <= 0.005) return [coords[0], coords[0]];

  const originLat = coords[0][1];
  const mPerDegLat = 111320;
  const mPerDegLng = 111320 * Math.cos((originLat * Math.PI) / 180);

  const subLengths: number[] = [];
  let totalGeomM = 0;
  for (let i = 0; i < coords.length - 1; i += 1) {
    const dx = (coords[i + 1][0] - coords[i][0]) * mPerDegLng;
    const dy = (coords[i + 1][1] - coords[i][1]) * mPerDegLat;
    const len = Math.hypot(dx, dy);
    subLengths.push(len);
    totalGeomM += len;
  }

  const targetM = fraction * totalGeomM;
  const result: [number, number][] = [coords[0]];
  let cumM = 0;

  for (let i = 0; i < coords.length - 1; i += 1) {
    const len = subLengths[i];
    if (cumM + len >= targetM) {
      const localT = len > 0 ? (targetM - cumM) / len : 0;
      result.push([
        Number((coords[i][0] + localT * (coords[i + 1][0] - coords[i][0])).toFixed(6)),
        Number((coords[i][1] + localT * (coords[i + 1][1] - coords[i][1])).toFixed(6)),
      ]);
      break;
    }
    result.push(coords[i + 1]);
    cumM += len;
  }

  return result;
}

/**
 * Projects a point onto a route oriented in traversal direction and returns
 * cumulative progress along the route in metres + perpendicular snap distance.
 */
export function projectPointOntoRoute(
  route: ComputedRoute,
  pt: { lat: number; lng: number }
): { progressM: number; distanceToRouteM: number; activeStep: RouteSegmentStep | null } {
  let bestDistM = Infinity;
  let bestProgressM = 0;
  let bestStep: RouteSegmentStep | null = null;

  for (const step of route.steps) {
    if (step.coordinates.length < 2) continue;
    const proj = projectOntoCoordinates(step.coordinates, pt);
    if (proj.distanceM < bestDistM) {
      bestDistM = proj.distanceM;
      bestProgressM = step.startProgressM + proj.fraction * step.lengthM;
      bestStep = step;
    }
  }

  return {
    progressM: Number(bestProgressM.toFixed(2)),
    distanceToRouteM: Number(bestDistM.toFixed(2)),
    activeStep: bestStep,
  };
}

/**
 * Demonstration-only connected road network router operating strictly over
 * seeded Indiranagar road_nodes and road_segments in PostgreSQL + PostGIS.
 * Not a production map-matching or commercial routing engine.
 */
export class DemoRoadNetworkRoutingProvider implements RoutingProvider {
  readonly providerName = 'DemoRoadNetworkRoutingProvider (Indiranagar OSM Fixture)';
  readonly isDemoProvider = true as const;

  async computeRoute(
    client: PoolClient,
    origin: { lat: number; lng: number },
    destination: { lat: number; lng: number }
  ): Promise<ComputedRoute> {
    const nodesRes = await client.query<NodeRow>(
      `SELECT id, ST_X(location::geometry) AS lng, ST_Y(location::geometry) AS lat FROM road_nodes`
    );
    const segsRes = await client.query<SegmentRow>(
      `SELECT id, road_name, from_node_id, to_node_id, is_oneway,
              forward_bearing_deg, reverse_bearing_deg, length_m,
              ST_AsGeoJSON(geom::geometry) AS geojson
       FROM road_segments`
    );

    if (nodesRes.rowCount === 0 || segsRes.rowCount === 0) {
      throw new RouteNotConnectedError('Demonstration road network is empty.');
    }

    const adj = new Map<string, DirectedEdge[]>();
    const parsedSegs: Array<SegmentRow & { coords: [number, number][] }> = [];

    const pushEdge = (edge: DirectedEdge) => {
      const list = adj.get(edge.fromNodeId) ?? [];
      list.push(edge);
      adj.set(edge.fromNodeId, list);
    };

    for (const seg of segsRes.rows) {
      const parsed = JSON.parse(seg.geojson) as { coordinates: [number, number][] };
      parsedSegs.push({ ...seg, coords: parsed.coordinates });
      pushEdge({
        segmentId: seg.id,
        roadName: seg.road_name,
        fromNodeId: seg.from_node_id,
        toNodeId: seg.to_node_id,
        traversalDirection: 'forward',
        bearingDeg: seg.forward_bearing_deg,
        lengthM: seg.length_m,
        coordinates: parsed.coordinates,
      });

      if (!seg.is_oneway) {
        pushEdge({
          segmentId: seg.id,
          roadName: seg.road_name,
          fromNodeId: seg.to_node_id,
          toNodeId: seg.from_node_id,
          traversalDirection: 'reversed',
          bearingDeg: seg.reverse_bearing_deg,
          lengthM: seg.length_m,
          coordinates: [...parsed.coordinates].reverse(),
        });
      }
    }

    // Snap origin to nearest connected graph endpoint node (appears in adj)
    let originSnap: { id: string; distM: number } | null = null;
    for (const n of nodesRes.rows) {
      if (!adj.has(n.id)) continue;
      const d = haversineDistanceM(origin, { lat: n.lat, lng: n.lng });
      if (!originSnap || d < originSnap.distM) {
        originSnap = { id: n.id, distM: d };
      }
    }

    // Snap destination to nearest connected road segment
    let destSegSnap: {
      seg: SegmentRow & { coords: [number, number][] };
      fraction: number;
      distanceM: number;
    } | null = null;

    for (const seg of parsedSegs) {
      const proj = projectOntoCoordinates(seg.coords, destination);
      if (!destSegSnap || proj.distanceM < destSegSnap.distanceM) {
        destSegSnap = { seg, fraction: proj.fraction, distanceM: proj.distanceM };
      }
    }

    if (
      !originSnap ||
      !destSegSnap ||
      originSnap.distM > MAX_NETWORK_SNAP_M ||
      destSegSnap.distanceM > MAX_NETWORK_SNAP_M
    ) {
      throw new RouteNotConnectedError(
        `Coordinates lie outside the connected demonstration road network (originSnap=${originSnap?.distM.toFixed(1)}m, destSnap=${destSegSnap?.distanceM.toFixed(1)}m).`
      );
    }

    // Run Dijkstra from originSnap.id across all connected nodes
    const dist = new Map<string, number>();
    const prev = new Map<string, { nodeId: string; edge: DirectedEdge }>();
    const visited = new Set<string>();

    for (const n of nodesRes.rows) {
      dist.set(n.id, Infinity);
    }
    dist.set(originSnap.id, 0);

    while (true) {
      let u: string | null = null;
      let minD = Infinity;
      for (const [nodeId, d] of dist.entries()) {
        if (!visited.has(nodeId) && d < minD) {
          minD = d;
          u = nodeId;
        }
      }
      if (!u || minD === Infinity) break;
      visited.add(u);

      for (const edge of adj.get(u) ?? []) {
        if (visited.has(edge.toNodeId)) continue;
        const alt = minD + edge.lengthM;
        if (alt < (dist.get(edge.toNodeId) ?? Infinity)) {
          dist.set(edge.toNodeId, alt);
          prev.set(edge.toNodeId, { nodeId: u, edge });
        }
      }
    }

    const { seg: targetSeg, fraction: targetFraction } = destSegSnap;

    // Evaluate entering targetSeg forward (from from_node_id) vs reversed (from to_node_id)
    const forwardEntryDist = dist.get(targetSeg.from_node_id) ?? Infinity;
    const forwardTotal = forwardEntryDist + targetFraction * targetSeg.length_m;

    const reverseAllowed = !targetSeg.is_oneway;
    const reverseEntryDist = reverseAllowed ? (dist.get(targetSeg.to_node_id) ?? Infinity) : Infinity;
    const reverseTotal = reverseEntryDist + (1 - targetFraction) * targetSeg.length_m;

    let chosenDirection: TraversalDirection;
    let entryNodeId: string;

    if (forwardTotal === Infinity && reverseTotal === Infinity) {
      throw new RouteNotConnectedError(
        `No connected road path exists from ${originSnap.id} to segment ${targetSeg.id}.`
      );
    }

    if (forwardTotal <= reverseTotal) {
      chosenDirection = 'forward';
      entryNodeId = targetSeg.from_node_id;
    } else {
      chosenDirection = 'reversed';
      entryNodeId = targetSeg.to_node_id;
    }

    // Reconstruct path up to entryNodeId
    const pathEdges: DirectedEdge[] = [];
    let cur = entryNodeId;
    while (cur !== originSnap.id) {
      const link = prev.get(cur);
      if (!link) break;
      pathEdges.push(link.edge);
      cur = link.nodeId;
    }
    pathEdges.reverse();

    // Append final segment traversal up to destination projection (unless fraction == 0 right at entryNodeId)
    const finalSegFrac = chosenDirection === 'forward' ? targetFraction : 1 - targetFraction;
    if (finalSegFrac > 0.02 || pathEdges.length === 0) {
      const rawCoords =
        chosenDirection === 'forward' ? targetSeg.coords : [...targetSeg.coords].reverse();
      const truncatedCoords = truncateCoordinatesAtFraction(rawCoords, Math.max(0.05, finalSegFrac));
      pathEdges.push({
        segmentId: targetSeg.id,
        roadName: targetSeg.road_name,
        fromNodeId: chosenDirection === 'forward' ? targetSeg.from_node_id : targetSeg.to_node_id,
        toNodeId: chosenDirection === 'forward' ? targetSeg.to_node_id : targetSeg.from_node_id,
        traversalDirection: chosenDirection,
        bearingDeg:
          chosenDirection === 'forward'
            ? targetSeg.forward_bearing_deg
            : targetSeg.reverse_bearing_deg,
        lengthM: Number(Math.max(1, finalSegFrac * targetSeg.length_m).toFixed(2)),
        coordinates: truncatedCoords,
      });
    }

    let cumM = 0;
    const steps: RouteSegmentStep[] = [];
    const polyline: [number, number][] = [];

    for (const e of pathEdges) {
      const startProgressM = Number(cumM.toFixed(2));
      cumM += e.lengthM;
      const endProgressM = Number(cumM.toFixed(2));
      steps.push({
        segmentId: e.segmentId,
        roadName: e.roadName,
        fromNodeId: e.fromNodeId,
        toNodeId: e.toNodeId,
        traversalDirection: e.traversalDirection,
        bearingDeg: Number(e.bearingDeg.toFixed(2)),
        lengthM: Number(e.lengthM.toFixed(2)),
        startProgressM,
        endProgressM,
        coordinates: e.coordinates,
      });
      for (const c of e.coordinates) {
        const last = polyline[polyline.length - 1];
        if (!last || last[0] !== c[0] || last[1] !== c[1]) {
          polyline.push(c);
        }
      }
    }

    return {
      providerName: this.providerName,
      isDemoProvider: true,
      originNodeId: originSnap.id,
      destinationSegmentId: targetSeg.id,
      destinationNodeId: entryNodeId,
      originSnapDistanceM: Number(originSnap.distM.toFixed(2)),
      destinationSnapDistanceM: Number(destSegSnap.distanceM.toFixed(2)),
      totalLengthM: Number(cumM.toFixed(2)),
      steps,
      polyline,
    };
  }
}
