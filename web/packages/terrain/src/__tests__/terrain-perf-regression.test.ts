import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import {
    TerrainBiomeField,
    TerrainDeltaStroke,
    TerrainFrameProfiler,
    TerrainHeightmap,
    TerrainLodMeshGrid,
    applyTerrainBrushStamp,
    applyTerrainFoliageDensityStamp,
    buildTerrainMesh,
    createTerrainFoliageDensityBuffer,
    encodeTerrainHeights,
    encodeWfzHeights,
    generateNoiseHeightmap,
    resolveTerrainBrushOptions,
    scatterTerrainFoliage,
    updateTerrainMeshRegion,
    type TerrainDescriptor,
    type TerrainFoliageLayer,
} from '../index';

/**
 * Automated performance regression guards for Axrone's terrain core.
 * Thresholds are intentionally conservative for CI variance while still
 * catching algorithmic regressions (e.g. accidental O(N) full rebuilds).
 */
describe('Terrain Performance Regression Suite', () => {
    it('keeps incremental 513x513 mesh update at least 10x faster than full build with <15% upload slice', () => {
        const descriptor: TerrainDescriptor = {
            width: 200,
            length: 200,
            maxHeight: 36,
            resolution: 513,
        };
        const hm = generateNoiseHeightmap(descriptor, { seed: 7, octaves: 4 });
        const heights = new Float32Array(hm.heights);
        const mesh = buildTerrainMesh(TerrainHeightmap.fromRawHeights(513, heights), descriptor);
        const brush = resolveTerrainBrushOptions({ kind: 'raise', radius: 8, strength: 0.1 });
        applyTerrainBrushStamp({ heights, descriptor, brush, localX: 12, localZ: -8 });

        const tFull0 = performance.now();
        for (let i = 0; i < 3; i += 1) {
            buildTerrainMesh(TerrainHeightmap.fromRawHeights(513, heights), descriptor);
        }
        const fullMs = (performance.now() - tFull0) / 3;

        let subFloats = 0;
        const tInc0 = performance.now();
        for (let i = 0; i < 20; i += 1) {
            subFloats = updateTerrainMeshRegion(mesh, heights, descriptor, {
                localX: 12,
                localZ: -8,
                radius: 8,
            }).count;
        }
        const incMs = (performance.now() - tInc0) / 20;

        expect(subFloats / mesh.positions.length).toBeLessThan(0.15);
        expect(fullMs / Math.max(incMs, 0.001)).toBeGreaterThan(10);
    });

    it('keeps TerrainBiomeField regional sync at least 5x faster than full scatter and <= 9/64 tiles', () => {
        const descriptor: TerrainDescriptor = {
            width: 200,
            length: 200,
            maxHeight: 36,
            resolution: 257,
        };
        const hm = generateNoiseHeightmap(descriptor, { seed: 1337, octaves: 4 });
        const density = createTerrainFoliageDensityBuffer(128);
        density.fill(160);
        const layer: TerrainFoliageLayer = {
            id: 'grass',
            name: 'Grass',
            meshAsset: '',
            density: 0.65,
            minScale: 0.8,
            maxScale: 1.4,
            alignToNormal: true,
            maxSlopeDeg: 45,
        };

        const field = new TerrainBiomeField({ descriptor, layer, seed: 4242, tilesPerSide: 8 });
        field.sync(hm, density, 128);

        const tFull0 = performance.now();
        for (let i = 0; i < 3; i += 1) {
            scatterTerrainFoliage({
                heightmap: hm,
                descriptor,
                density,
                densityResolution: 128,
                layer,
                seed: 4242,
            });
        }
        const fullMs = (performance.now() - tFull0) / 3;

        const brush = resolveTerrainBrushOptions({ kind: 'raise', radius: 8, strength: 0.2 });
        let rebuiltTiles = 0;
        const tReg0 = performance.now();
        for (let i = 0; i < 15; i += 1) {
            applyTerrainFoliageDensityStamp({
                density,
                resolution: 128,
                descriptor,
                brush,
                localX: 10,
                localZ: -10,
                erase: i % 2 === 0,
            });
            field.invalidateRegion(10, -10, 8);
            rebuiltTiles = field.sync(hm, density, 128).rebuiltTiles;
        }
        const regMs = (performance.now() - tReg0) / 15;

        expect(rebuiltTiles).toBeLessThanOrEqual(9);
        expect(fullMs / Math.max(regMs, 0.001)).toBeGreaterThan(5);
    });

    it('keeps 513x513 TerrainLodMeshGrid triangle reduction > 50% and steady-frame rebuilds at 0', () => {
        const descriptor: TerrainDescriptor = {
            width: 512,
            length: 512,
            maxHeight: 60,
            resolution: 513,
        };
        const hm = generateNoiseHeightmap(descriptor, { seed: 7, octaves: 4 });
        const grid = new TerrainLodMeshGrid({ descriptor, tileSegments: 32 });
        const cam = { cameraX: -180, cameraY: 45, cameraZ: -180 };

        const f1 = grid.updateForCamera(hm, null, cam);
        const f2 = grid.updateForCamera(hm, null, cam);
        const reduction = 1 - f1.stats.drawnTriangles / f1.stats.fullResolutionTriangles;

        expect(reduction).toBeGreaterThan(0.5);
        expect(f2.stats.rebuiltTiles).toBe(0);
    });

    it('keeps TerrainDeltaStroke RAM < 10% of full 513x513 snapshot and .wfz ratio > 2.0x', async () => {
        const desc513: TerrainDescriptor = { width: 200, length: 200, maxHeight: 36, resolution: 513 };
        const h513 = new Float32Array(513 * 513);
        const stroke = new TerrainDeltaStroke('sculpt', 513);
        stroke.capture(h513, desc513, 0.5, 0.5, 8);
        expect(stroke.byteLength / h513.byteLength).toBeLessThan(0.1);

        const desc257: TerrainDescriptor = { width: 200, length: 200, maxHeight: 36, resolution: 257 };
        const hm = generateNoiseHeightmap(desc257, { seed: 1337, octaves: 4 });
        const athf1Bytes = Buffer.byteLength(encodeTerrainHeights(hm.heights, 257), 'utf8');
        const wfz = await encodeWfzHeights(hm.heights, 257);
        expect(athf1Bytes / wfz.byteLength).toBeGreaterThan(2.0);
    });

    it('computes accurate rolling avg, p95, max, and triangle savings in TerrainFrameProfiler', () => {
        const profiler = new TerrainFrameProfiler(16);
        for (let i = 1; i <= 20; i += 1) {
            profiler.record({
                totalFrameMs: i,
                lodEvalMs: 0.2,
                meshUploadMs: 0.3,
                foliageMs: 0.1,
                sculptMs: 0.05,
                visibleTiles: 16,
                culledTiles: 48,
                lod0Count: 4,
                lod1Count: 6,
                lod2Count: 6,
                drawnTriangles: 65000,
                fullTriangles: 524288,
                gpuUploadBytes: 32768,
            });
        }
        const summary = profiler.getSummary();
        expect(summary.sampleCount).toBe(16);
        expect(summary.maxFrameMs).toBe(20);
        expect(summary.p95FrameMs).toBeGreaterThanOrEqual(19);
        expect(summary.triangleReductionPct).toBeGreaterThan(85);
        expect(summary.estimatedFps).toBeGreaterThan(0);
    });
});
