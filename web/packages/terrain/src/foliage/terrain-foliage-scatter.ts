import { createRandom } from '@axrone/random';
import type {
    TerrainDescriptor,
    TerrainFoliageInstance,
    TerrainFoliageLayer,
    TerrainSplatResolution,
} from '../types';
import { TERRAIN_FOLIAGE_CANDIDATES_PER_TEXEL, validateTerrainDescriptor, validateTerrainFoliageLayers } from '../types';
import type { TerrainHeightmap } from '../heightmap/terrain-heightmap';
import { sampleTerrainFoliageDensity } from './terrain-foliage-density';

/**
 * Deterministic foliage scatter: candidate points are drawn cell-by-cell from
 * the seeded engine PRNG and accepted proportionally to the painted density
 * map, so identical inputs always reproduce the identical forest. Heights are
 * sampled from the live heightmap, which means sculpting the terrain reseats
 * every instance for free on the next scatter pass.
 */

/** Hard cap keeping a single layer's batch mesh within editor budgets. */
export const TERRAIN_MAX_FOLIAGE_INSTANCES = 10_000;

export interface TerrainFoliageScatterOptions {
    readonly heightmap: TerrainHeightmap;
    readonly descriptor: TerrainDescriptor;
    readonly density: Uint8Array;
    readonly densityResolution: TerrainSplatResolution;
    readonly layer: TerrainFoliageLayer;
    readonly seed: number;
    /** Optional stable identity per editable layer. Drop the key to release cached samples. */
    readonly cacheKey?: object;
}

interface ScatterCache {
    signature: string;
    heights: Float32Array;
    density: Uint8Array;
    samples: (TerrainFoliageInstance | null)[];
    result: readonly TerrainFoliageInstance[];
}

const scatterCache = new WeakMap<object, ScatterCache>();

// Return conservative UV bounds. Height normals read one extra grid cell
// beyond the bilinear footprint, whereas density only uses bilinear filtering.
function changedBounds(previous: ArrayLike<number>, current: ArrayLike<number>, side: number, halo: number) {
    let x0 = side, z0 = side, x1 = -1, z1 = -1;
    for (let i = 0; i < current.length; i++) {
        if (previous[i] === current[i]) continue;
        const x = i % side;
        const z = (i - x) / side;
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        z0 = Math.min(z0, z);
        z1 = Math.max(z1, z);
    }
    if (x1 < 0) return null;
    const last = side - 1;
    return { x0: (x0 - halo) / last, x1: (x1 + halo) / last,
        z0: (z0 - halo) / last, z1: (z1 + halo) / last };
}

interface SurfaceSample {
    readonly normalX: number;
    readonly normalY: number;
    readonly normalZ: number;
    readonly slopeDeg: number;
}

const sampleSurfaceNormalAndSlope = (
    heightmap: TerrainHeightmap,
    descriptor: TerrainDescriptor,
    u: number,
    v: number
): SurfaceSample => {
    // Merkezi fark ile yerel gradyan; adim bir grid hucresi.
    const step = 1 / (heightmap.resolution - 1);
    const left = heightmap.sampleHeight(u - step, v);
    const right = heightmap.sampleHeight(u + step, v);
    const near = heightmap.sampleHeight(u, v - step);
    const far = heightmap.sampleHeight(u, v + step);

    const worldStepX = 2 * step * descriptor.width;
    const worldStepZ = 2 * step * descriptor.length;
    const slopeX = ((right - left) * descriptor.maxHeight) / worldStepX;
    const slopeZ = ((far - near) * descriptor.maxHeight) / worldStepZ;
    const gradientSq = slopeX * slopeX + slopeZ * slopeZ;
    const invLen = 1 / Math.sqrt(gradientSq + 1);
    return {
        normalX: -slopeX * invLen,
        normalY: invLen,
        normalZ: -slopeZ * invLen,
        slopeDeg: (Math.atan(Math.sqrt(gradientSq)) * 180) / Math.PI,
    };
};

/**
 * Produces the deterministic instance list for one foliage layer. The result
 * is frozen; callers rebuild rather than mutate.
 */
export const scatterTerrainFoliage = ({
    heightmap,
    descriptor,
    density,
    densityResolution,
    layer,
    seed,
    cacheKey,
}: TerrainFoliageScatterOptions): readonly TerrainFoliageInstance[] => {
    validateTerrainDescriptor(descriptor);
    validateTerrainFoliageLayers([layer]);

    if (layer.density <= 0) {
        return Object.freeze([]);
    }

    const signature = cacheKey ? [seed, densityResolution, heightmap.resolution,
        descriptor.width, descriptor.length, descriptor.maxHeight, layer.density,
        layer.maxSlopeDeg, layer.alignToNormal, layer.minScale, layer.maxScale].join('|') : '';
    const prior = cacheKey && scatterCache.get(cacheKey);
    const cache = prior && prior.signature === signature && prior.density.length === density.length
        ? prior : undefined;
    const heightsChanged = cache
        ? changedBounds(cache.heights, heightmap.heights, heightmap.resolution, 2) : null;
    const densityChanged = cache ? changedBounds(cache.density, density, densityResolution, 1) : null;
    if (cache && !heightsChanged && !densityChanged) return cache.result;
    const samples: ScatterCache['samples'] | undefined = cacheKey ? [] : undefined;

    const random = createRandom(seed);
    const texelCount = densityResolution * densityResolution;
    // Aday sayisi katman yogunlugundan bagimsizdir: yogunluk yalnizca kabul
    // esiginde uygulanir, boylece instance sayisi yogunlukla lineer artar ve
    // yogunluk degisimleri onceki adaylarin PRNG dizisini kaydirmaz.
    const candidateCount = Math.min(
        Math.ceil(texelCount * TERRAIN_FOLIAGE_CANDIDATES_PER_TEXEL),
        TERRAIN_MAX_FOLIAGE_INSTANCES * 4
    );

    const instances: TerrainFoliageInstance[] = [];
    for (let candidate = 0; candidate < candidateCount; candidate += 1) {
        // PRNG cekim sirasi sabit: u, v, kabul, rotasyon, olcek. Kabul
        // reddedilse bile rotasyon/olcek cekilir ki yogunluk boyamasi
        // komsu instance'larin yerini kaydirmasin.
        const u = random.float();
        const v = random.float();
        const acceptance = random.float();
        const rotationY = random.float() * Math.PI * 2;
        const scaleT = random.float();

        // Only the evaluated prefix is reusable. A rejection near the cap may
        // expose previously unevaluated candidates, which must be sampled now.
        if (cache && candidate < cache.samples.length &&
            !(heightsChanged && u >= heightsChanged.x0 && u <= heightsChanged.x1 &&
                v >= heightsChanged.z0 && v <= heightsChanged.z1) &&
            !(densityChanged && u >= densityChanged.x0 && u <= densityChanged.x1 &&
                v >= densityChanged.z0 && v <= densityChanged.z1)) {
            const previous = cache.samples[candidate]!;
            samples!.push(previous);
            if (previous) instances.push(previous);
            if (instances.length >= TERRAIN_MAX_FOLIAGE_INSTANCES) break;
            continue;
        }

        const localDensity =
            sampleTerrainFoliageDensity(density, densityResolution, u, v) * layer.density;
        if (localDensity <= 0 || acceptance > localDensity) {
            samples?.push(null);
            continue;
        }

        const needsSurfaceSample = layer.maxSlopeDeg < 90 || layer.alignToNormal;
        const surface = needsSurfaceSample
            ? sampleSurfaceNormalAndSlope(heightmap, descriptor, u, v)
            : null;
        if (surface && layer.maxSlopeDeg < 90 && surface.slopeDeg > layer.maxSlopeDeg) {
            samples?.push(null);
            continue;
        }

        const instance = {
            x: (u - 0.5) * descriptor.width,
            y: heightmap.sampleHeight(u, v) * descriptor.maxHeight,
            z: (v - 0.5) * descriptor.length,
            normalX: surface ? surface.normalX : 0,
            normalY: surface ? surface.normalY : 1,
            normalZ: surface ? surface.normalZ : 0,
            rotationY,
            scale: layer.minScale + (layer.maxScale - layer.minScale) * scaleT,
        };
        if (samples) samples.push(Object.freeze(instance));
        instances.push(instance);

        if (instances.length >= TERRAIN_MAX_FOLIAGE_INSTANCES) {
            break;
        }
    }

    if (cacheKey && samples) {
        scatterCache.set(cacheKey, { signature, samples, heights: heightmap.heights.slice(),
            density: density.slice(), result: instances });
    }
    return Object.freeze(instances);
};
