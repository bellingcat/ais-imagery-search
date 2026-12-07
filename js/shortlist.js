import booleanIntersects from "https://esm.sh/@turf/boolean-intersects@7.2.0";
import { DEFAULTS } from "./config.js";
import { runShortlist } from "./darkGap.js";

export async function shortlistFeatures({
    candidates,
    points,
    temporalBufferMinutes,
    spatialBufferMeters,
    matchDarkGaps = DEFAULTS.matchDarkGaps,
    darkGapMinMinutes = DEFAULTS.darkGapMinMinutes,
    darkGapMaxHours = DEFAULTS.darkGapMaxHours,
    darkGapMaxSpeedKnots = DEFAULTS.darkGapMaxSpeedKnots,
    darkGapMaxBufferMeters = DEFAULTS.darkGapMaxBufferMeters,
    intersectsFn = booleanIntersects,
    onProgress
}) {
    return runShortlist({
        candidates,
        points,
        temporalBufferMinutes,
        spatialBufferMeters,
        matchDarkGaps,
        darkGapMinMinutes,
        darkGapMaxHours,
        darkGapMaxSpeedKnots,
        darkGapMaxBufferMeters,
        intersectsFn,
        onProgress
    });
}
