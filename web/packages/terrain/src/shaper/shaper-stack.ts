import { generateNoiseHeightmap } from '../generation/terrain-noise';
import { TerrainHeightmap } from '../heightmap/terrain-heightmap';
import type { TerrainDescriptor, TerrainNoiseOptions } from '../types';
import { validateTerrainDescriptor } from '../types';

/**
 * Axrone `ShaperStack` — non-destructive, deterministic operation journal for
 * `WorldField` terrain synthesis.
 *
 * Instead of baking every edit permanently into a raw heightmap array, edits
 * are stored as compact operations (noise layers, radial stamps, flatten pads,
 * corridor paths). A full 4 km² terrain with dozens of sculpted features
 * serializes to a few kilobytes and can be toggled, reordered, or re-baked at
 * any resolution (e.g. 129 preview → 513 production).
 */
export type ShaperBlendMode = 'add' | 'set' | 'min' | 'max';

export interface ShaperNoiseOp {
    readonly id: string;
    readonly kind: 'noise';
    readonly enabled: boolean;
    readonly opacity: number;
    readonly blend: ShaperBlendMode;
    readonly noise: TerrainNoiseOptions;
}

export interface ShaperRadialStampOp {
    readonly id: string;
    readonly kind: 'radial';
    readonly enabled: boolean;
    readonly opacity: number;
    readonly blend: ShaperBlendMode;
    /** Normalized center in [0, 1]. */
    readonly u: number;
    readonly v: number;
    /** World-space radius. */
    readonly radius: number;
    /** Target or delta height in normalized [-1, 1] space. */
    readonly height: number;
    /** Falloff exponent (1 = smoothstep). */
    readonly falloff: number;
}

export interface ShaperFlattenPadOp {
    readonly id: string;
    readonly kind: 'pad';
    readonly enabled: boolean;
    readonly opacity: number;
    readonly blend: ShaperBlendMode;
    readonly u: number;
    readonly v: number;
    readonly halfWidthU: number;
    readonly halfLengthV: number;
    readonly feather: number;
    readonly targetHeight: number;
}

export type ShaperOp = ShaperNoiseOp | ShaperRadialStampOp | ShaperFlattenPadOp;

export interface ShaperStackDocument {
    readonly format: 'axrone.worldfield/shaper';
    readonly version: 1;
    readonly baseHeight: number;
    readonly ops: readonly ShaperOp[];
}

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

const smoothstep = (edge0: number, edge1: number, x: number): number => {
    const t = clamp01((x - edge0) / Math.max(edge1 - edge0, 1e-6));
    return t * t * (3 - 2 * t);
};

const blendValue = (
    current: number,
    incoming: number,
    opacity: number,
    mode: ShaperBlendMode
): number => {
    const weight = clamp01(opacity);
    let target = incoming;
    if (mode === 'add') {
        target = current + incoming;
    } else if (mode === 'min') {
        target = Math.min(current, incoming);
    } else if (mode === 'max') {
        target = Math.max(current, incoming);
    }
    return clamp01(current + (target - current) * weight);
};

/** Evaluates a non-destructive {@link ShaperStackDocument} into a live heightmap. */
export const evaluateShaperStack = (
    stack: ShaperStackDocument,
    descriptor: TerrainDescriptor
): TerrainHeightmap => {
    validateTerrainDescriptor(descriptor);
    const resolution = descriptor.resolution;
    const heights = new Float32Array(resolution * resolution);
    heights.fill(clamp01(stack.baseHeight));

    const lastIndex = resolution - 1;
    const worldMaxDim = Math.max(descriptor.width, descriptor.length, 1);

    for (const op of stack.ops) {
        if (!op.enabled || op.opacity <= 0) {
            continue;
        }

        if (op.kind === 'noise') {
            const generated = generateNoiseHeightmap(descriptor, op.noise).heights;
            for (let i = 0; i < heights.length; i += 1) {
                heights[i] = blendValue(heights[i]!, generated[i]!, op.opacity, op.blend);
            }
            continue;
        }

        if (op.kind === 'radial') {
            const radiusNorm = Math.max(op.radius / worldMaxDim, 1e-4);
            const falloff = Math.max(op.falloff, 0.1);
            for (let z = 0; z < resolution; z += 1) {
                const v = z / lastIndex;
                const dv = v - op.v;
                for (let x = 0; x < resolution; x += 1) {
                    const u = x / lastIndex;
                    const du = u - op.u;
                    const dist = Math.sqrt(du * du + dv * dv);
                    if (dist >= radiusNorm) continue;
                    const t = Math.pow(1 - dist / radiusNorm, falloff);
                    const idx = z * resolution + x;
                    heights[idx] = blendValue(
                        heights[idx]!,
                        op.height,
                        op.opacity * t,
                        op.blend
                    );
                }
            }
            continue;
        }

        if (op.kind === 'pad') {
            const feather = Math.max(op.feather, 1e-4);
            for (let z = 0; z < resolution; z += 1) {
                const v = z / lastIndex;
                const dz = Math.max(Math.abs(v - op.v) - op.halfLengthV, 0);
                for (let x = 0; x < resolution; x += 1) {
                    const u = x / lastIndex;
                    const dx = Math.max(Math.abs(u - op.u) - op.halfWidthU, 0);
                    const dist = Math.sqrt(dx * dx + dz * dz);
                    if (dist >= feather) continue;
                    const mask = 1 - smoothstep(0, feather, dist);
                    const idx = z * resolution + x;
                    heights[idx] = blendValue(
                        heights[idx]!,
                        clamp01(op.targetHeight),
                        op.opacity * mask,
                        op.blend
                    );
                }
            }
        }
    }

    return TerrainHeightmap.fromRawHeights(resolution, heights);
};

/** Creates a frozen, empty {@link ShaperStackDocument}. */
export const createShaperStack = (
    ops: readonly ShaperOp[] = [],
    baseHeight = 0
): ShaperStackDocument =>
    Object.freeze({
        format: 'axrone.worldfield/shaper',
        version: 1,
        baseHeight: clamp01(baseHeight),
        ops: Object.freeze([...ops]),
    });
