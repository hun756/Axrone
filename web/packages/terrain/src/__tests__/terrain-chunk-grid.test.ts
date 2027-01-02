import { describe, expect, it } from 'vitest';
import { TerrainChunkGrid, type TerrainSurfaceSampler } from '../index';

const descriptor = { width: 64, length: 64, maxHeight: 10, resolution: 65 as const };

const flatSurface: TerrainSurfaceSampler = {
    sampleHeight: () => 0.5,
};

const planeSurface: TerrainSurfaceSampler = {
    sampleHeight: (worldX, worldZ) => 0.5 + worldX * 0.002 + worldZ * 0.001,
};

const createGrid = (
    surface: TerrainSurfaceSampler = flatSurface,
    maxResidentChunks = 4
): TerrainChunkGrid =>
    new TerrainChunkGrid({
        descriptor,
        chunkCells: 32,
        surface,
        maxResidentChunks,
    });

describe('TerrainChunkGrid', () => {
    it('enforces residency capacity and chunk bounds', () => {
        const grid = createGrid(flatSurface, 2);

        expect(grid.chunksPerSide).toBe(2);
        expect(grid.totalChunks).toBe(4);
        expect(grid.commitChunk(0, 0)).toBe(true);
        expect(grid.commitChunk(1, 0)).toBe(true);
        expect(grid.hasChunk(0, 1)).toBe(false);
        expect(grid.commitChunk(0, 1)).toBe(false);
        expect(grid.stats.residentChunks).toBe(2);

        expect(grid.decommitChunk(0, 0)).toBe(true);
        expect(grid.commitChunk(0, 1)).toBe(true);
        expect(grid.commitChunk(2, 0)).toBe(false);
        expect(grid.commitChunk(-1, 0)).toBe(false);
        expect(grid.residentChunks).toHaveLength(2);
    });

    it('commits nearest chunks around a focus point within budget', () => {
        const grid = createGrid(flatSurface, 2);

        const committed = grid.commitAround(-16, -16, 64);

        expect(committed).toBe(2);
        expect(grid.hasChunk(0, 0)).toBe(true);
    });

    it('samples a continuous surface across chunk seams', () => {
        const grid = createGrid(planeSurface);
        expect(grid.sampleHeight(0, 0)).toBeNull();

        expect(grid.commitChunk(0, 0)).toBe(true);
        expect(grid.commitChunk(1, 0)).toBe(true);
        expect(grid.commitChunk(0, 1)).toBe(true);
        expect(grid.commitChunk(1, 1)).toBe(true);

        for (const [x, z] of [
            [-32, -32],
            [-16, -16],
            [0, 0],
            [16, 16],
            [31.5, -12.25],
            [32, 32],
        ]) {
            expect(grid.sampleHeight(x, z)!).toBeCloseTo(planeSurface.sampleHeight(x, z), 5);
        }
        expect(grid.sampleHeight(33, 0)).toBeNull();
        expect(grid.sampleHeight(0, -33)).toBeNull();

        const normal = grid.sampleNormal(0, 0)!;
        expect(normal.y).toBeGreaterThan(0.9);
        expect(Math.hypot(normal.x, normal.y, normal.z)).toBeCloseTo(1, 5);
    });

    it('applies height brushes across chunk seams', () => {
        const grid = createGrid(flatSurface);
        for (let chunkZ = 0; chunkZ < 2; chunkZ += 1) {
            for (let chunkX = 0; chunkX < 2; chunkX += 1) {
                grid.commitChunk(chunkX, chunkZ);
            }
        }

        const centerBefore = grid.sampleHeight(0, 0)!;
        const changed = grid.applyHeightBrush(0, 0, {
            kind: 'raise',
            radius: 8,
            strength: 1,
            shape: 'smooth',
        });

        expect(changed).toBe(true);
        expect(grid.sampleHeight(0, 0)!).toBeGreaterThan(centerBefore);
        expect(grid.sampleHeight(2, 2)!).toBeGreaterThan(centerBefore);
        expect(grid.sampleHeight(20, 20)!).toBeCloseTo(centerBefore, 6);

        expect(
            grid.applyHeightBrush(0, 0, {
                kind: 'flatten',
                radius: 8,
                strength: 1,
                flattenTarget: 0.2,
            })
        ).toBe(true);
        expect(grid.sampleHeight(0, 0)!).toBeLessThan(centerBefore);

        const spikeGrid = createGrid(flatSurface);
        for (let chunkZ = 0; chunkZ < 2; chunkZ += 1) {
            for (let chunkX = 0; chunkX < 2; chunkX += 1) {
                spikeGrid.commitChunk(chunkX, chunkZ);
            }
        }
        for (let stamp = 0; stamp < 20; stamp += 1) {
            spikeGrid.applyHeightBrush(0, 0, { kind: 'raise', radius: 1, strength: 1 });
        }
        const peak = spikeGrid.sampleHeight(0, 0)!;
        expect(peak).toBeGreaterThan(centerBefore);
        expect(
            spikeGrid.applyHeightBrush(0, 0, {
                kind: 'smooth',
                radius: 6,
                strength: 1,
            })
        ).toBe(true);
        expect(spikeGrid.sampleHeight(0, 0)!).toBeLessThan(peak);
    });

    it('raycasts resident chunks and skips non-resident regions', () => {
        const grid = createGrid(flatSurface, 1);
        const ray = {
            origin: { x: 0, y: 20, z: 0 },
            direction: { x: 0, y: -1, z: 0 },
        };
        expect(grid.raycast(ray)).toBeNull();

        expect(grid.commitChunk(0, 0)).toBe(true);
        expect(grid.raycast(ray)).toBeNull();

        grid.decommitChunk(0, 0);
        expect(grid.commitChunk(1, 1)).toBe(true);
        expect(
            grid.raycast({
                origin: { x: -16, y: 20, z: -16 },
                direction: { x: 0, y: -1, z: 0 },
            })
        ).toBeNull();

        expect(grid.commitChunk(1, 1)).toBe(false);
        const hit = grid.raycast({
            origin: { x: 24, y: 20, z: 24 },
            direction: { x: 0, y: -1, z: 0 },
        });
        expect(hit).not.toBeNull();
        expect(hit!.point.y).toBeCloseTo(5, 3);
        expect(hit!.distance).toBeCloseTo(15, 3);
        expect(hit!.u).toBeCloseTo((24 + 32) / 64, 4);
    });

    it('scatters deterministic chunk foliage using live heights and slopes', () => {
        const grid = createGrid(flatSurface, 4);
        const layer = {
            id: 'fern',
            name: 'Fern',
            meshAsset: '',
            density: 1,
            minScale: 0.8,
            maxScale: 1.4,
            alignToNormal: false,
            maxSlopeDeg: 90,
        };
        expect(grid.scatterChunkFoliage(0, 0, layer, 42, () => 1)).toEqual([]);

        for (let chunkZ = 0; chunkZ < 2; chunkZ += 1) {
            for (let chunkX = 0; chunkX < 2; chunkX += 1) {
                grid.commitChunk(chunkX, chunkZ);
            }
        }

        const first = grid.scatterChunkFoliage(0, 0, layer, 42, () => 1);
        const second = grid.scatterChunkFoliage(0, 0, layer, 42, () => 1);
        const otherSeed = grid.scatterChunkFoliage(0, 0, layer, 43, () => 1);
        expect(first.length).toBeGreaterThan(0);
        expect(second).toEqual(first);
        expect(otherSeed).not.toEqual(first);
        for (const instance of first) {
            expect(instance.x).toBeGreaterThanOrEqual(-32);
            expect(instance.x).toBeLessThanOrEqual(0);
            expect(instance.z).toBeGreaterThanOrEqual(-32);
            expect(instance.z).toBeLessThanOrEqual(0);
            expect(instance.y).toBeCloseTo(5, 4);
            expect(instance.scale).toBeGreaterThanOrEqual(0.8);
            expect(instance.scale).toBeLessThanOrEqual(1.4);
        }
        expect(grid.scatterChunkFoliage(0, 0, layer, 42, () => 0)).toEqual([]);
        expect(grid.scatterChunkFoliage(0, 0, layer, 42, () => 1, 5)).toHaveLength(5);
    });

    it('validates chunk configuration', () => {
        expect(
            () =>
                new TerrainChunkGrid({
                    descriptor,
                    chunkCells: 30,
                    surface: flatSurface,
                })
        ).toThrow();
        expect(
            () =>
                new TerrainChunkGrid({
                    descriptor,
                    chunkCells: 32,
                    surface: flatSurface,
                    maxResidentChunks: 0,
                })
        ).toThrow();
    });
});
