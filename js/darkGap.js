import { DEFAULTS } from "./config.js";
import { toIsoZ, windowsOverlap } from "./time.js";
import { yieldToUI } from "./utils.js";

const EPSILON = 1e-12;
export const KNOTS_TO_MPS = 1852 / 3600;

export function knotsToMps(knots) {
    return knots * KNOTS_TO_MPS;
}

export function metersToDegreesLat(meters) {
    return meters / 111320;
}

export function metersToDegreesLon(meters, latDegrees) {
    const cosLat = Math.cos((latDegrees * Math.PI) / 180);
    const safeCos = Math.max(Math.abs(cosLat), 0.01);
    return meters / (111320 * safeCos);
}

export function buildPointFeature(lon, lat) {
    return {
        type: "Feature",
        properties: {},
        geometry: {
            type: "Point",
            coordinates: [lon, lat]
        }
    };
}

export function buildPointBufferPolygon(lon, lat, meters, steps = 36) {
    const dLat = metersToDegreesLat(meters);
    const dLon = metersToDegreesLon(meters, lat);

    const ring = [];
    for (let i = 0; i <= steps; i += 1) {
        const theta = (i / steps) * Math.PI * 2;
        ring.push([lon + dLon * Math.cos(theta), lat + dLat * Math.sin(theta)]);
    }

    return {
        type: "Feature",
        properties: {},
        geometry: {
            type: "Polygon",
            coordinates: [ring]
        }
    };
}

export function interpolatePosition(startPoint, endPoint, alpha) {
    return {
        lon: startPoint.lon + (endPoint.lon - startPoint.lon) * alpha,
        lat: startPoint.lat + (endPoint.lat - startPoint.lat) * alpha
    };
}

export function computeDarkGapUncertaintyMeters({
    targetTimeMs,
    startMs,
    endMs,
    spatialBufferMeters = 0,
    darkGapMaxSpeedKnots = DEFAULTS.darkGapMaxSpeedKnots,
    darkGapMaxBufferMeters = DEFAULTS.darkGapMaxBufferMeters
}) {
    const nearestFixMs = Math.min(targetTimeMs - startMs, endMs - targetTimeMs);
    const maxDriftMeters = Math.round((nearestFixMs / 1000) * knotsToMps(darkGapMaxSpeedKnots));
    return spatialBufferMeters + Math.min(darkGapMaxBufferMeters, maxDriftMeters);
}

function unwrapGeometry(geomOrFeature) {
    if (!geomOrFeature || typeof geomOrFeature !== "object") {
        return null;
    }
    if (geomOrFeature.type === "Feature") {
        return geomOrFeature.geometry || null;
    }
    return geomOrFeature;
}

function geometryBbox(geom) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    const visit = (coord) => {
        if (coord[0] < minX) minX = coord[0];
        if (coord[0] > maxX) maxX = coord[0];
        if (coord[1] < minY) minY = coord[1];
        if (coord[1] > maxY) maxY = coord[1];
    };

    const scan = (g) => {
        if (!g) return;
        const { type, coordinates } = g;
        if (type === "Point") {
            visit(coordinates);
        } else if (type === "MultiPoint" || type === "LineString") {
            coordinates.forEach(visit);
        } else if (type === "MultiLineString" || type === "Polygon") {
            coordinates.forEach((ring) => ring.forEach(visit));
        } else if (type === "MultiPolygon") {
            coordinates.forEach((poly) => poly.forEach((ring) => ring.forEach(visit)));
        } else if (type === "GeometryCollection" && Array.isArray(g.geometries)) {
            g.geometries.forEach(scan);
        }
    };

    scan(geom);
    if (!Number.isFinite(minX)) {
        return null;
    }
    return [minX, minY, maxX, maxY];
}

function bboxesOverlap(a, b) {
    return !(a[2] < b[0] - EPSILON || b[2] < a[0] - EPSILON || a[3] < b[1] - EPSILON || b[3] < a[1] - EPSILON);
}

function pointOnSegment(pt, a, b) {
    const cross = (pt[1] - a[1]) * (b[0] - a[0]) - (pt[0] - a[0]) * (b[1] - a[1]);
    if (Math.abs(cross) > EPSILON) {
        return false;
    }
    const minX = Math.min(a[0], b[0]) - EPSILON;
    const maxX = Math.max(a[0], b[0]) + EPSILON;
    const minY = Math.min(a[1], b[1]) - EPSILON;
    const maxY = Math.max(a[1], b[1]) + EPSILON;
    return pt[0] >= minX && pt[0] <= maxX && pt[1] >= minY && pt[1] <= maxY;
}

function orientation(a, b, c) {
    const val = (b[1] - a[1]) * (c[0] - b[0]) - (b[0] - a[0]) * (c[1] - b[1]);
    if (Math.abs(val) <= EPSILON) {
        return 0;
    }
    return val > 0 ? 1 : 2;
}

function segmentsIntersect(a1, a2, b1, b2) {
    const o1 = orientation(a1, a2, b1);
    const o2 = orientation(a1, a2, b2);
    const o3 = orientation(b1, b2, a1);
    const o4 = orientation(b1, b2, a2);

    if (o1 !== o2 && o3 !== o4) {
        return true;
    }
    if (o1 === 0 && pointOnSegment(b1, a1, a2)) return true;
    if (o2 === 0 && pointOnSegment(b2, a1, a2)) return true;
    if (o3 === 0 && pointOnSegment(a1, b1, b2)) return true;
    if (o4 === 0 && pointOnSegment(a2, b1, b2)) return true;
    return false;
}

function pointOnRingBoundary(pt, ring) {
    for (let i = 0; i < ring.length - 1; i += 1) {
        if (pointOnSegment(pt, ring[i], ring[i + 1])) {
            return true;
        }
    }
    return false;
}

function pointInRing(pt, ring) {
    if (!ring || ring.length < 3) {
        return false;
    }
    if (pointOnRingBoundary(pt, ring)) {
        return true;
    }

    const [px, py] = pt;
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
        const xi = ring[i][0];
        const yi = ring[i][1];
        const xj = ring[j][0];
        const yj = ring[j][1];
        const crosses = ((yi > py) !== (yj > py))
            && (px < ((xj - xi) * (py - yi)) / (yj - yi) + xi);
        if (crosses) {
            inside = !inside;
        }
    }
    return inside;
}

function pointInPolygon(pt, polygonCoords) {
    if (!polygonCoords || polygonCoords.length === 0) {
        return false;
    }
    if (!pointInRing(pt, polygonCoords[0])) {
        return false;
    }
    for (let h = 1; h < polygonCoords.length; h += 1) {
        const hole = polygonCoords[h];
        if (pointInRing(pt, hole) && !pointOnRingBoundary(pt, hole)) {
            return false;
        }
    }
    return true;
}

function lineIntersectsLine(coordsA, coordsB) {
    for (let i = 0; i < coordsA.length - 1; i += 1) {
        for (let j = 0; j < coordsB.length - 1; j += 1) {
            if (segmentsIntersect(coordsA[i], coordsA[i + 1], coordsB[j], coordsB[j + 1])) {
                return true;
            }
        }
    }
    return false;
}

function lineIntersectsPolygon(lineCoords, polygonCoords) {
    for (const pt of lineCoords) {
        if (pointInPolygon(pt, polygonCoords)) {
            return true;
        }
    }
    for (const ring of polygonCoords) {
        if (lineIntersectsLine(lineCoords, ring)) {
            return true;
        }
    }
    return false;
}

function polygonIntersectsPolygon(polyA, polyB) {
    for (const pt of polyA[0]) {
        if (pointInPolygon(pt, polyB)) {
            return true;
        }
    }
    for (const pt of polyB[0]) {
        if (pointInPolygon(pt, polyA)) {
            return true;
        }
    }
    for (const ringA of polyA) {
        for (const ringB of polyB) {
            if (lineIntersectsLine(ringA, ringB)) {
                return true;
            }
        }
    }
    return false;
}

function decomposePrimitives(geom) {
    if (!geom) return [];
    const { type, coordinates } = geom;
    if (type === "Point" || type === "LineString" || type === "Polygon") {
        return [geom];
    }
    if (type === "MultiPoint") {
        return coordinates.map((c) => ({ type: "Point", coordinates: c }));
    }
    if (type === "MultiLineString") {
        return coordinates.map((c) => ({ type: "LineString", coordinates: c }));
    }
    if (type === "MultiPolygon") {
        return coordinates.map((c) => ({ type: "Polygon", coordinates: c }));
    }
    if (type === "GeometryCollection" && Array.isArray(geom.geometries)) {
        return geom.geometries.flatMap(decomposePrimitives);
    }
    return [];
}

function primitivesIntersect(a, b) {
    if (a.type === "Point" && b.type === "Point") {
        return Math.abs(a.coordinates[0] - b.coordinates[0]) <= EPSILON
            && Math.abs(a.coordinates[1] - b.coordinates[1]) <= EPSILON;
    }
    if (a.type === "Point" && b.type === "LineString") {
        return pointOnRingBoundary(a.coordinates, b.coordinates);
    }
    if (a.type === "LineString" && b.type === "Point") {
        return pointOnRingBoundary(b.coordinates, a.coordinates);
    }
    if (a.type === "Point" && b.type === "Polygon") {
        return pointInPolygon(a.coordinates, b.coordinates);
    }
    if (a.type === "Polygon" && b.type === "Point") {
        return pointInPolygon(b.coordinates, a.coordinates);
    }
    if (a.type === "LineString" && b.type === "LineString") {
        return lineIntersectsLine(a.coordinates, b.coordinates);
    }
    if (a.type === "LineString" && b.type === "Polygon") {
        return lineIntersectsPolygon(a.coordinates, b.coordinates);
    }
    if (a.type === "Polygon" && b.type === "LineString") {
        return lineIntersectsPolygon(b.coordinates, a.coordinates);
    }
    if (a.type === "Polygon" && b.type === "Polygon") {
        return polygonIntersectsPolygon(a.coordinates, b.coordinates);
    }
    return false;
}

export function geometryIntersects(geomOrFeatureA, geomOrFeatureB) {
    const geomA = unwrapGeometry(geomOrFeatureA);
    const geomB = unwrapGeometry(geomOrFeatureB);
    if (!geomA || !geomB) {
        return false;
    }

    const bboxA = geometryBbox(geomA);
    const bboxB = geometryBbox(geomB);
    if (!bboxA || !bboxB || !bboxesOverlap(bboxA, bboxB)) {
        return false;
    }

    const partsA = decomposePrimitives(geomA);
    const partsB = decomposePrimitives(geomB);
    for (const partA of partsA) {
        for (const partB of partsB) {
            if (primitivesIntersect(partA, partB)) {
                return true;
            }
        }
    }
    return false;
}

export function featureWindow(feature) {
    const props = feature?.properties || {};

    if (props.datetime) {
        const t = new Date(props.datetime).getTime();
        if (Number.isFinite(t)) {
            return [t, t];
        }
    }

    if (props.start_datetime && props.end_datetime) {
        const a = new Date(props.start_datetime).getTime();
        const b = new Date(props.end_datetime).getTime();
        if (Number.isFinite(a) && Number.isFinite(b)) {
            return [Math.min(a, b), Math.max(a, b)];
        }
    }

    return null;
}

export function featureTargetTimeMs(startMs, endMs) {
    return Math.round((startMs + endMs) / 2);
}

export function findBestDarkGapMatch({
    feature,
    points,
    targetTimeMs,
    spatialBufferMeters = DEFAULTS.spatialBufferMeters,
    darkGapMinMinutes = DEFAULTS.darkGapMinMinutes,
    darkGapMaxHours = DEFAULTS.darkGapMaxHours,
    darkGapMaxSpeedKnots = DEFAULTS.darkGapMaxSpeedKnots,
    darkGapMaxBufferMeters = DEFAULTS.darkGapMaxBufferMeters,
    intersectsFn = geometryIntersects
}) {
    if (!feature?.geometry || !Array.isArray(points) || points.length < 2) {
        return null;
    }

    const minGapMs = darkGapMinMinutes * 60 * 1000;
    const maxGapMs = darkGapMaxHours * 60 * 60 * 1000;
    if (minGapMs > maxGapMs) {
        return null;
    }

    let bestGapMatch = null;

    for (let i = 0; i < points.length - 1; i += 1) {
        const startPoint = points[i];
        const endPoint = points[i + 1];
        const t0 = startPoint.ts.getTime();
        const t1 = endPoint.ts.getTime();
        const gapMs = t1 - t0;

        if (gapMs <= 0 || gapMs < minGapMs || gapMs > maxGapMs) {
            continue;
        }

        if (!(targetTimeMs > t0 && targetTimeMs < t1)) {
            continue;
        }

        const alpha = (targetTimeMs - t0) / gapMs;
        const { lon, lat } = interpolatePosition(startPoint, endPoint, alpha);
        const nearestFixMs = Math.min(targetTimeMs - t0, t1 - targetTimeMs);
        const uncertaintyMeters = computeDarkGapUncertaintyMeters({
            targetTimeMs,
            startMs: t0,
            endMs: t1,
            spatialBufferMeters,
            darkGapMaxSpeedKnots,
            darkGapMaxBufferMeters
        });

        const queryGeom = uncertaintyMeters > 0
            ? buildPointBufferPolygon(lon, lat, uncertaintyMeters)
            : buildPointFeature(lon, lat);

        if (!intersectsFn(feature.geometry, queryGeom)) {
            continue;
        }

        if (
            !bestGapMatch
            || uncertaintyMeters < bestGapMatch.uncertaintyMeters
            || (uncertaintyMeters === bestGapMatch.uncertaintyMeters && nearestFixMs < bestGapMatch.nearestFixMs)
        ) {
            bestGapMatch = {
                startPoint,
                endPoint,
                lon,
                lat,
                gapMs,
                nearestFixMs,
                uncertaintyMeters
            };
        }
    }

    return bestGapMatch;
}

export async function runShortlist({
    candidates,
    points,
    temporalBufferMinutes,
    spatialBufferMeters,
    matchDarkGaps = DEFAULTS.matchDarkGaps,
    darkGapMinMinutes = DEFAULTS.darkGapMinMinutes,
    darkGapMaxHours = DEFAULTS.darkGapMaxHours,
    darkGapMaxSpeedKnots = DEFAULTS.darkGapMaxSpeedKnots,
    darkGapMaxBufferMeters = DEFAULTS.darkGapMaxBufferMeters,
    intersectsFn = geometryIntersects,
    onProgress
}) {
    const out = [];
    const temporalBufferMs = temporalBufferMinutes * 60 * 1000;

    for (let fIdx = 0; fIdx < candidates.length; fIdx += 1) {
        const feature = candidates[fIdx];
        if (!feature?.geometry) {
            continue;
        }

        const fWindow = featureWindow(feature);
        if (!fWindow) {
            continue;
        }

        const [fStart, fEnd] = fWindow;
        const targetTimeMs = featureTargetTimeMs(fStart, fEnd);
        let bestMatch = null;

        for (let i = 0; i < points.length; i += 1) {
            const prev = i > 0 ? points[i - 1] : null;
            const curr = points[i];
            const next = i < points.length - 1 ? points[i + 1] : null;
            const currTsMs = curr.ts.getTime();

            let pStart = currTsMs - temporalBufferMs;
            let pEnd = currTsMs + temporalBufferMs;

            if (prev) {
                pStart = Math.max(pStart, prev.ts.getTime());
            }
            if (next) {
                pEnd = Math.min(pEnd, next.ts.getTime());
            }

            if (!windowsOverlap(pStart, pEnd, fStart, fEnd)) {
                continue;
            }

            const queryGeom = spatialBufferMeters > 0
                ? buildPointBufferPolygon(curr.lon, curr.lat, spatialBufferMeters)
                : buildPointFeature(curr.lon, curr.lat);

            if (!intersectsFn(feature.geometry, queryGeom)) {
                continue;
            }

            const deltaMs = Math.abs(currTsMs - targetTimeMs);
            if (!bestMatch || deltaMs < bestMatch.deltaMs) {
                bestMatch = {
                    index: i,
                    point: curr,
                    deltaMs
                };
            }
        }

        if (bestMatch) {
            const prevPoint = bestMatch.index > 0 ? points[bestMatch.index - 1] : null;
            const nextPoint = bestMatch.index < points.length - 1 ? points[bestMatch.index + 1] : null;

            out.push({
                id: feature.id,
                collection: feature.collection || "",
                datetime: feature?.properties?.datetime || feature?.properties?.start_datetime || "",
                platform: feature?.properties?.platform || "",
                match_type: "direct",
                matched_ais_lon: bestMatch.point.lon,
                matched_ais_lat: bestMatch.point.lat,
                matched_ais_timestamp: toIsoZ(bestMatch.point.ts),
                matched_target_timestamp: toIsoZ(new Date(targetTimeMs)),
                matched_ais_prev_lon: prevPoint ? prevPoint.lon : null,
                matched_ais_prev_lat: prevPoint ? prevPoint.lat : null,
                matched_ais_prev_timestamp: prevPoint ? toIsoZ(prevPoint.ts) : null,
                matched_ais_next_lon: nextPoint ? nextPoint.lon : null,
                matched_ais_next_lat: nextPoint ? nextPoint.lat : null,
                matched_ais_next_timestamp: nextPoint ? toIsoZ(nextPoint.ts) : null,
                matched_time_delta_seconds: Math.round(bestMatch.deltaMs / 1000),
                dark_gap_minutes: null,
                gap_uncertainty_meters: null,
                _feature: feature
            });
        } else if (matchDarkGaps) {
            const darkGapMatch = findBestDarkGapMatch({
                feature,
                points,
                targetTimeMs,
                spatialBufferMeters,
                darkGapMinMinutes,
                darkGapMaxHours,
                darkGapMaxSpeedKnots,
                darkGapMaxBufferMeters,
                intersectsFn
            });

            if (darkGapMatch) {
                const interpolatedIso = toIsoZ(new Date(targetTimeMs));
                out.push({
                    id: feature.id,
                    collection: feature.collection || "",
                    datetime: feature?.properties?.datetime || feature?.properties?.start_datetime || "",
                    platform: feature?.properties?.platform || "",
                    match_type: "dark_gap",
                    matched_ais_lon: darkGapMatch.lon,
                    matched_ais_lat: darkGapMatch.lat,
                    matched_ais_timestamp: interpolatedIso,
                    matched_target_timestamp: interpolatedIso,
                    matched_ais_prev_lon: darkGapMatch.startPoint.lon,
                    matched_ais_prev_lat: darkGapMatch.startPoint.lat,
                    matched_ais_prev_timestamp: toIsoZ(darkGapMatch.startPoint.ts),
                    matched_ais_next_lon: darkGapMatch.endPoint.lon,
                    matched_ais_next_lat: darkGapMatch.endPoint.lat,
                    matched_ais_next_timestamp: toIsoZ(darkGapMatch.endPoint.ts),
                    matched_time_delta_seconds: Math.round(darkGapMatch.nearestFixMs / 1000),
                    dark_gap_minutes: Math.round(darkGapMatch.gapMs / 60000),
                    gap_uncertainty_meters: darkGapMatch.uncertaintyMeters,
                    _feature: feature
                });
            }
        }

        if (typeof onProgress === "function") {
            onProgress({
                currentFeature: fIdx + 1,
                totalFeatures: candidates.length,
                shortlistCount: out.length
            });
        }

        if (fIdx % 30 === 0) {
            await yieldToUI();
        }
    }

    return out;
}
