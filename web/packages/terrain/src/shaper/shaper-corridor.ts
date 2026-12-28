import { TerrainError, TerrainErrorCode } from '../errors';
import type { TerrainDescriptor, TerrainSplatResolution } from '../types';
import { TERRAIN_MAX_LAYERS, validateTerrainDescriptor } from '../types';

/**
 * Spline Road & River Corridor carving (`ShaperCorridor`).
 *
 * Smoothly grades or carves a polyline/spline corridor across the terrain
 * heightmap with smoothstep bank feathering, and optionally paints a matching
 * road/riverbed material strip onto the RGBA `SurfaceMix` splat map.
 */
export interface CorridorControlPoint {
    /** Normalized grid coordinate in `[0, 1]`. */
    readonly u: number;
    readonly v: number;
}

export interface CorridorCarveOptions {
    readonly points: readonly CorridorControlPoint[];
    /** World-space half-width of the flat roadbed or riverbed. */
    readonly halfWidth: number;
    /** World-space bank feathering width outside `halfWidth`. */
    readonly feather: number;
    /** Vertical offset in normalized height units (`0` = smooth road, `< 0` = river trench). */
    readonly depthOffset?: number;
    /** Optional SurfaceMix splat layer index (`0..3`) painted along the corridor. */
    readonly paintLayerIndex?: number;
    /** Optional RGBA splat buffer to paint into. */
    readonly splat?: Uint8Array;
    readonly splatResolution?: TerrainSplatResolution;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

const smoothstep = (e0: number, e1: number, x: number): number => {
    const t = clamp01((x - e0) / Math.max(e1 - e0, 1e-6));
    return t * t * (3 - 2 * t);
};

const sampleBilinear = (heights: Float32Array, res: number, u: number, v: number): number => {
    const fx = clamp01(u) * (res - 1);
    const fz = clamp01(v) * (res - 1);
    const x0 = Math.floor(fx);
    const z0 = Math.floor(fz);
    const x1 = Math.min(res - 1, x0 + 1);
    const z1 = Math.min(res - 1, z0 + 1);
    const tx = fx - x0;
    const tz = fz - z0;
    const a = heights[z0 * res + x0]! * (1 - tx) + heights[z0 * res + x1]! * tx;
    const b = heights[z1 * res + x0]! * (1 - tx) + heights[z1 * res + x1]! * tx;
    return a * (1 - tz) + b * tz;
};

/**
 * Grades/carves a road or river corridor into `heights` in place and optionally
 * paints the corridor onto `splat`. Returns the number of modified vertices.
 */
export const applyCorridorCarve = (
    heights: Float32Array,
    descriptor: TerrainDescriptor,
    options: CorridorCarveOptions
): number => {
    validateTerrainDescriptor(descriptor);
    const res = descriptor.resolution;
    if (heights.length !== res * res) {
        throw new TerrainError(
            `Height buffer length ${heights.length} does not match resolution ${res}.`,
            TerrainErrorCode.HEIGHTMAP_SIZE_MISMATCH
        );
    }

    if (options.points.length < 2) {
        return 0;
    }

    const halfWidth = Math.max(0.5, options.halfWidth);
    const feather = Math.max(0.5, options.feather);
    const totalRadius = halfWidth + feather;
    const depthOffset = options.depthOffset ?? 0;

    // Pre-sample world positions & centerline heights along control points
    const pts = options.points.map((p) => ({
        x: (clamp01(p.u) - 0.5) * descriptor.width,
        z: (clamp01(p.v) - 0.5) * descriptor.length,
        h: clamp01(sampleBilinear(heights, res, p.u, p.v) + depthOffset),
    }));

    const closestOnPolyline = (wx: number, wz: number): { dist: number; targetH: number } => {
        let bestDistSq = Infinity;
        let bestH = 0;

        for (let i = 0; i < pts.length - 1; i += 1) {
            const a = pts[i]!;
            const b = pts[i + 1]!;
            const abX = b.x - a.x;
            const abZ = b.z - a.z;
            const abLenSq = abX * abX + abZ * abZ;
            const t =
                abLenSq > 1e-6
                    ? clamp01(((wx - a.x) * abX + (wz - a.z) * abZ) / abLenSq)
                    : 0;
            const px = a.x + abX * t;
            const pz = a.z + abZ * t;
            const dx = wx - px;
            const dz = wz - pz;
            const distSq = dx * dx + dz * dz;
            if (distSq < bestDistSq) {
                bestDistSq = distSq;
                bestH = a.h + (b.h - a.h) * t;
            }
        }
        return { dist: Math.sqrt(bestDistSq), targetH: bestH };
    };

    let modified = 0;
    const last = res - 1;

    for (let z = 0; z < res; z += 1) {
        const wz = (z / last - 0.5) * descriptor.length;
        for (let x = 0; x < res; x += 1) {
            const wx = (x / last - 0.5) * descriptor.width;
            const { dist, targetH } = closestOnPolyline(wx, wz);
            if (dist >= totalRadius) continue;

            const mask = dist <= halfWidth ? 1 : 1 - smoothstep(halfWidth, totalRadius, dist);
            const idx = z * res + x;
            heights[idx] = clamp01(heights[idx]! + (targetH - heights[idx]!) * mask);
            modified += 1;
        }
    }

    // Optional SurfaceMix splat painting along the corridor
    if (
        options.splat &&
        options.splatResolution &&
        options.paintLayerIndex !== undefined &&
        options.paintLayerIndex >= 0 &&
        options.paintLayerIndex < TERRAIN_MAX_LAYERS
    ) {
        const sRes = options.splatResolution;
        const sLast = sRes - 1;
        const ch = options.paintLayerIndex;
        const splat = options.splat;

        for (let z = 0; z < sRes; z += 1) {
            const wz = (z / sLast - 0.5) * descriptor.length;
            for (let x = 0; x < sRes; x += 1) {
                const wx = (x / sLast - 0.5) * descriptor.width;
                const { dist } = closestOnPolyline(wx, wz);
                if (dist >= totalRadius) continue;

                const mask = dist <= halfWidth ? 1 : 1 - smoothstep(halfWidth, totalRadius, dist);
                const off = (z * sRes + x) * 4;
                const targetWeight = Math.round(
                    splat[off + ch]! + (255 - splat[off + ch]!) * mask
                );
                const remain = 255 - targetWeight;
                let otherSum = 0;
                for (let c = 0; c < 4; c += 1) {
                    if (c !== ch) otherSum += splat[off + c]!;
                }
                for (let c = 0; c < 4; c += 1) {
                    if (c === ch) {
                        splat[off + c] = targetWeight;
                    } else if (otherSum > 0) {
                        splat[off + c] = Math.round((splat[off + c]! / otherSum) * remain);
                    } else {
                        splat[off + c] = 0;
                    }
                }
            }
        }
    }

    return modified;
};
