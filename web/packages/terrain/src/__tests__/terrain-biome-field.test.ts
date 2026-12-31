import { describe, expect, it } from 'vitest';
import {
    TerrainBiomeField,
    TerrainDeltaHistory,
    TerrainDeltaStroke,
    TerrainError,
    TerrainHeightmap,
    applyTerrainFoliageDensityStamp,
    createTerrainFoliageDensityBuffer,
    generateNoiseHeightmap,
    resolveTerrainBrushOptions,
    type TerrainDescriptor,
    type TerrainFoliageLayer,
} from '../index';

const createDescriptor = (overrides: Partial<TerrainDescriptor> = {}): TerrainDescriptor => ({
    width: 200,
    length: 200,
    maxHeight: 36,
    resolution: 129,
    ...overrides,
});

const createLayer = (overrides: Partial<TerrainFoliageLayer> = {}): TerrainFoliageLayer => ({
    id: 'meadow_grass',
    name: 'Meadow Grass',
    meshAsset: '',
    density: 0.7,
    minScale: 0.8,
    maxScale: 1.4,
    alignToNormal: true,
    maxSlopeDeg: 45,
    ...overrides,
});

describe('TerrainBiomeField', () => {
    it('rebuilds only overlapping tiles on regional invalidation with 100% deterministic parity', () => {
        const descriptor = createDescriptor();
        const heightmap = generateNoiseHeightmap(descriptor, { seed: 42, octaves: 4 });
        const density = createTerrainFoliageDensityBuffer(128);
        density.fill(180);
        const layer = createLayer();

        const incremental = new TerrainBiomeField({
            descriptor,
            layer,
            seed: 4242,
            tilesPerSide: 8,
        });

        const initialStats = incremental.sync(heightmap, density, 128);
        expect(initialStats.rebuiltTiles).toBe(64);
        expect(initialStats.totalInstances).toBeGreaterThan(500);

        // Second sync without invalidation does zero work
        const idleStats = incremental.sync(heightmap, density, 128);
        expect(idleStats.rebuiltTiles).toBe(0);

        // Paint a small region and invalidate only that region
        const brush = resolveTerrainBrushOptions({ kind: 'raise', radius: 8, strength: 1 });
        applyTerrainFoliageDensityStamp({
            density,
            resolution: 128,
            descriptor,
            brush,
            localX: 25,
            localZ: -15,
            erase: true,
        });

        const marked = incremental.invalidateRegion(25, -15, brush.radius);
        expect(marked).toBeGreaterThan(0);
        expect(marked).toBeLessThanOrEqual(9);

        const partialStats = incremental.sync(heightmap, density, 128);
        expect(partialStats.rebuiltTiles).toBe(marked);

        // Must match a brand-new full TerrainBiomeField bit-for-bit
        const fresh = new TerrainBiomeField({
            descriptor,
            layer,
            seed: 4242,
            tilesPerSide: 8,
        });
        fresh.sync(heightmap, density, 128);

        expect(incremental.totalInstances).toBe(fresh.totalInstances);
        expect(incremental.buildCombinedMatrices().matrices).toEqual(
            fresh.buildCombinedMatrices().matrices
        );
    });

    it('applies distance culling, 6-plane frustum culling, and smooth LOD thinning', () => {
        const descriptor = createDescriptor();
        const heightmap = TerrainHeightmap.createFlat(129, 0.2);
        const density = createTerrainFoliageDensityBuffer(64);
        density.fill(255);

        const field = new TerrainBiomeField({
            descriptor,
            layer: createLayer({ density: 1 }),
            seed: 99,
            tilesPerSide: 8,
        });
        field.sync(heightmap, density, 64);

        const allVisible = field.queryVisibleBatches({
            cameraX: 0,
            cameraY: 10,
            cameraZ: 0,
            maxDrawDistance: 500,
            lodFalloffStart: 500,
        });
        expect(allVisible.length).toBe(64);

        // Tight distance cull around origin should exclude far corner tiles
        const nearOnly = field.queryVisibleBatches({
            cameraX: 0,
            cameraY: 10,
            cameraZ: 0,
            maxDrawDistance: 40,
            lodFalloffStart: 10,
            minLodRatio: 0.2,
        });
        expect(nearOnly.length).toBeGreaterThan(0);
        expect(nearOnly.length).toBeLessThan(allVisible.length);
        // Farther visible tiles should be LOD-thinned
        const farthest = nearOnly[nearOnly.length - 1]!;
        expect(farthest.drawInstanceCount).toBeLessThanOrEqual(farthest.totalInstanceCount);

        // Single frustum plane x >= 0 should cull tiles completely in x < 0
        const positiveX = field.queryVisibleBatches({
            cameraX: 0,
            cameraY: 10,
            cameraZ: 0,
            maxDrawDistance: 500,
            frustumPlanes: [{ nx: 1, ny: 0, nz: 0, d: 0 }],
        });
        expect(positiveX.length).toBeLessThan(allVisible.length);
        expect(positiveX.every((b) => b.tileX >= 3)).toBe(true);
    });
});

describe('TerrainDeltaHistory', () => {
    it('enforces RAM budget and swaps tile deltas losslessly across undo/redo', () => {
        const descriptor = createDescriptor({ resolution: 257 });
        const heights = new Float32Array(257 * 257).fill(0.25);
        const before = heights.slice();

        const history = new TerrainDeltaHistory({ maxEntries: 16, maxMemoryBytes: 128 * 1024 });
        const stroke = new TerrainDeltaStroke('sculpt', 257);
        stroke.capture(heights, descriptor, 0.5, 0.5, 6);
        heights[128 * 257 + 128] = 0.9;
        const after = heights.slice();

        history.push(stroke);
        expect(history.canUndo).toBe(true);
        expect(history.totalBytes).toBeGreaterThan(0);
        expect(history.totalBytes).toBeLessThan(heights.byteLength * 0.15);

        const undoEntry = history.popUndo()!;
        undoEntry.swap(heights);
        expect(heights).toEqual(before);

        const redoEntry = history.popRedo()!;
        redoEntry.swap(heights);
        expect(heights).toEqual(after);

        expect(() => stroke.swap(new Uint8Array(10))).toThrow(TerrainError);
    });
});
