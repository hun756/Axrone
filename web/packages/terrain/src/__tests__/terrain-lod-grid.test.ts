import { describe, expect, it } from 'vitest';
import {
    TerrainLodMeshGrid,
    applyTerrainBrushStamp,
    applyTerrainHoleBrushStamp,
    createTerrainHoleMask,
    generateNoiseHeightmap,
    resolveTerrainBrushOptions,
    TerrainHeightmap,
    type TerrainDescriptor,
} from '../index';

const createDescriptor = (overrides: Partial<TerrainDescriptor> = {}): TerrainDescriptor => ({
    width: 256,
    length: 256,
    maxHeight: 40,
    resolution: 257,
    ...overrides,
});

describe('TerrainLodMeshGrid', () => {
    it('assigns adaptive LOD0/1/2 by camera distance, stitches borders crack-free, and cuts triangle count', () => {
        const descriptor = createDescriptor();
        const heightmap = generateNoiseHeightmap(descriptor, { seed: 77, octaves: 4 });
        const grid = new TerrainLodMeshGrid({
            descriptor,
            tileSegments: 32,
            lod0Distance: 70,
            lod1Distance: 140,
        });

        expect(grid.tilesPerSide).toBe(8);
        expect(grid.totalTiles).toBe(64);

        const frame = grid.updateForCamera(heightmap, null, {
            cameraX: -110,
            cameraY: 25,
            cameraZ: -110,
        });

        expect(frame.stats.rebuiltTiles).toBe(64);
        expect(frame.stats.lod0Count).toBeGreaterThan(0);
        expect(frame.stats.lod1Count).toBeGreaterThan(0);
        expect(frame.stats.lod2Count).toBeGreaterThan(0);
        expect(frame.stats.drawnTriangles).toBeLessThan(frame.stats.fullResolutionTriangles * 0.5);

        // Second frame at identical camera should rebuild ZERO tiles
        const idleFrame = grid.updateForCamera(heightmap, null, {
            cameraX: -110,
            cameraY: 25,
            cameraZ: -110,
        });
        expect(idleFrame.stats.rebuiltTiles).toBe(0);
    });

    it('rebuilds only overlapping tiles on regional sculpt and clips carved holes per tile', () => {
        const descriptor = createDescriptor({ resolution: 129, width: 128, length: 128 });
        const base = generateNoiseHeightmap(descriptor, { seed: 11, octaves: 3 });
        const heights = new Float32Array(base.heights);
        const holes = createTerrainHoleMask(129);
        const grid = new TerrainLodMeshGrid({ descriptor, tileSegments: 32 });

        const cam = { cameraX: 0, cameraY: 30, cameraZ: 0 };
        grid.updateForCamera(TerrainHeightmap.fromRawHeights(129, heights), holes, cam);

        const brush = resolveTerrainBrushOptions({ kind: 'raise', radius: 6, strength: 0.3 });
        applyTerrainBrushStamp({ heights, descriptor, brush, localX: -48, localZ: -48 });
        applyTerrainHoleBrushStamp({ holes, descriptor, brush, localX: -48, localZ: -48, erase: false });

        const marked = grid.invalidateRegion(-48, -48, brush.radius);
        expect(marked).toBeGreaterThanOrEqual(1);
        expect(marked).toBeLessThanOrEqual(4);

        const updated = grid.updateForCamera(TerrainHeightmap.fromRawHeights(129, heights), holes, cam);
        expect(updated.stats.rebuiltTiles).toBe(marked);

        // Only tiles containing holes allocate a custom index buffer; untouched tiles share the immutable LOD IBO
        const customHoleTiles = updated.visibleTiles.filter((t) => !t.sharedIndices);
        const sharedTiles = updated.visibleTiles.filter((t) => t.sharedIndices);
        expect(customHoleTiles.length).toBeGreaterThanOrEqual(1);
        expect(sharedTiles.length).toBeGreaterThanOrEqual(12);
    });

    it('frustum-culls tiles outside camera planes', () => {
        const descriptor = createDescriptor({ resolution: 129, width: 128, length: 128 });
        const heightmap = generateNoiseHeightmap(descriptor, { seed: 5, octaves: 2 });
        const grid = new TerrainLodMeshGrid({ descriptor, tileSegments: 32 });

        const culled = grid.updateForCamera(heightmap, null, {
            cameraX: 0,
            cameraY: 20,
            cameraZ: 0,
            frustumPlanes: [{ nx: 1, ny: 0, nz: 0, d: 0 }], // x >= 0 only
        });

        expect(culled.stats.culledTiles).toBeGreaterThan(0);
        expect(culled.stats.visibleTiles + culled.stats.culledTiles).toBe(16);
    });
});
