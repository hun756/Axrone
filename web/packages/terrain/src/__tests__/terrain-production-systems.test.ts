import { describe, expect, it } from 'vitest';
import {
    TerrainHeightmap,
    TerrainWorkerClient,
    WorldSectorGrid,
    applyTerrainHoleBrushStamp,
    createTerrainDataDocument,
    createTerrainHeightfieldSource,
    createTerrainHoleMask,
    executeTerrainWorkerTask,
    generateNoiseHeightmap,
    isTerrainHeightfieldCellSolid,
    parseTerrainDataDocument,
    resolveTerrainBrushOptions,
    sampleTerrainCollisionHeight,
    serializeTerrainDataDocument,
    updateTerrainHeightfieldRegion,
    type TerrainDescriptor,
    type TerrainWorkerEnvelope,
    type TerrainWorkerPort,
} from '../index';

const descriptor: TerrainDescriptor = {
    width: 100,
    length: 100,
    maxHeight: 30,
    resolution: 33,
};

describe('Physics Heightfield Holes & Regional Sync', () => {
    it('returns null collision height inside carved cave holes and syncs regional updates', () => {
        const hm = TerrainHeightmap.createFlat(33, 0.5);
        const holes = createTerrainHoleMask(33);
        const brush = resolveTerrainBrushOptions({ radius: 10, strength: 1 });
        applyTerrainHoleBrushStamp({ holes, descriptor, brush, localX: 0, localZ: 0, erase: false });

        const source = createTerrainHeightfieldSource(hm, descriptor, holes);
        expect(isTerrainHeightfieldCellSolid(source, 16, 16)).toBe(false);
        expect(isTerrainHeightfieldCellSolid(source, 0, 0)).toBe(true);
        expect(sampleTerrainCollisionHeight(source, 0, 0)).toBeNull();
        expect(sampleTerrainCollisionHeight(source, -45, -45)).toBeCloseTo(15, 3);

        // Regional height update in place
        const edited = new Float32Array(hm.heights);
        edited[0] = 0.8;
        const patch = updateTerrainHeightfieldRegion(source, edited, descriptor, {
            minX: 0,
            maxX: 1,
            minZ: 0,
            maxZ: 1,
        });
        expect(patch.updatedSamples).toBe(4);
        expect(source.heights[0]).toBeCloseTo(0.8, 5);
    });
});

describe('TerrainWorkerClient (Off-Main-Thread Bridge)', () => {
    it('executes erosion and .wfz round-trip via inline fallback and mock Worker port with transferables', async () => {
        const hm = generateNoiseHeightmap(descriptor, { seed: 21, octaves: 3 });

        // 1. Inline fallback
        const inlineClient = new TerrainWorkerClient();
        expect(inlineClient.isWorkerBacked).toBe(false);
        const encoded = await inlineClient.run({
            kind: 'wfz-encode',
            heights: new Float32Array(hm.heights),
            resolution: 33,
        });
        const decoded = await inlineClient.run({ kind: 'wfz-decode', bytes: encoded.bytes });
        expect(decoded.resolution).toBe(33);
        expect(decoded.heights.length).toBe(33 * 33);
        inlineClient.dispose();

        // 2. Mock Worker port verifying zero-copy transferables
        const listeners = new Set<(event: { data: unknown }) => void>();
        let transferredCount = 0;
        const mockPort: TerrainWorkerPort = {
            postMessage(message, transfer) {
                transferredCount += transfer?.length ?? 0;
                const env = message as TerrainWorkerEnvelope;
                void executeTerrainWorkerTask(env.task).then(({ result }) => {
                    for (const listener of listeners) {
                        listener({ data: { id: env.id, ok: true, result } });
                    }
                });
            },
            addEventListener(_type, listener) {
                listeners.add(listener);
            },
            removeEventListener(_type, listener) {
                listeners.delete(listener);
            },
        };

        const workerClient = new TerrainWorkerClient(mockPort);
        expect(workerClient.isWorkerBacked).toBe(true);
        const eroded = await workerClient.run({
            kind: 'hydraulic-erosion',
            heights: new Float32Array(hm.heights),
            descriptor,
            options: { droplets: 300, seed: 5 },
        });
        expect(eroded.heights.length).toBe(33 * 33);
        expect(transferredCount).toBeGreaterThanOrEqual(1);
        workerClient.dispose();
    });
});

describe('WorldSectorGrid (Multi-Sector Open-World Partition)', () => {
    it('stitches cross-sector seams crack-free, samples global world height, and plans budgeted streaming', () => {
        const grid = new WorldSectorGrid({
            sectorSize: 100,
            maxHeight: 40,
            sectorResolution: 33,
            viewRadiusSectors: 1,
            maxLoadsPerUpdate: 3,
            maxEvictsPerUpdate: 2,
        });

        grid.setSector({ sectorX: 0, sectorZ: 0 }, TerrainHeightmap.createFlat(33, 0.2));
        grid.setSector({ sectorX: 1, sectorZ: 0 }, TerrainHeightmap.createFlat(33, 0.6));

        // Shared East/West seam between (0,0) and (1,0) must average cleanly to 0.4
        const s0 = grid.getSector({ sectorX: 0, sectorZ: 0 })!;
        const s1 = grid.getSector({ sectorX: 1, sectorZ: 0 })!;
        for (let z = 0; z < 33; z += 1) {
            expect(s0.getHeight(32, z)).toBeCloseTo(0.4, 5);
            expect(s1.getHeight(0, z)).toBeCloseTo(0.4, 5);
        }

        // Global world-space sampling
        expect(grid.sampleWorldHeight(50, 50)).toBeCloseTo(0.2 * 40, 2);
        expect(grid.sampleWorldHeight(150, 50)).toBeCloseTo(0.6 * 40, 2);
        expect(grid.sampleWorldHeight(500, 500)).toBeNull();

        // Streaming plan around origin loads nearest 3 missing sectors; moving far schedules evicts
        const nearPlan = grid.planStreaming(50, 50);
        expect(nearPlan.toLoad).toHaveLength(3);
        expect(nearPlan.toEvict).toHaveLength(0);

        const farPlan = grid.planStreaming(1000, 1000);
        expect(farPlan.toEvict).toHaveLength(2);
    });
});

describe('PBR TerrainLayer Normal & ORM Serialization', () => {
    it('round-trips normalTextureAsset, ormTextureAsset, and normalStrength in .terrain.json', () => {
        const doc = createTerrainDataDocument({
            descriptor,
            layers: [
                {
                    id: 'rock',
                    name: 'Cliff Rock',
                    textureAsset: 'Assets/Textures/rock_albedo.png',
                    tiling: 8,
                    normalTextureAsset: 'Assets/Textures/rock_normal.png',
                    ormTextureAsset: 'Assets/Textures/rock_orm.png',
                    normalStrength: 1.35,
                },
            ],
        });
        const parsed = parseTerrainDataDocument(serializeTerrainDataDocument(doc));
        expect(parsed.layers[0]?.normalTextureAsset).toBe('Assets/Textures/rock_normal.png');
        expect(parsed.layers[0]?.ormTextureAsset).toBe('Assets/Textures/rock_orm.png');
        expect(parsed.layers[0]?.normalStrength).toBeCloseTo(1.35, 4);
    });
});
