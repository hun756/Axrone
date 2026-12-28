import { describe, expect, it } from 'vitest';
import {
    TerrainHeightmap,
    applyCorridorCarve,
    applyHydraulicErosion,
    applyTerrainHoleBrushStamp,
    applyThermalErosion,
    buildTerrainMeshWithHoles,
    createTerrainHoleMask,
    createTerrainSplatBuffer,
    decodeTerrainHoleMask,
    encodeTerrainHoleMask,
    generateNoiseHeightmap,
    resolveTerrainBrushOptions,
} from '../index';

describe('terrain erosion, corridor carving, and hole mask', () => {
    const descriptor = { width: 100, length: 100, maxHeight: 30, resolution: 33 as const };

    it('runs deterministic hydraulic and thermal erosion within [0, 1]', () => {
        const hmA = generateNoiseHeightmap(descriptor, { seed: 11, octaves: 3 });
        const hmB = generateNoiseHeightmap(descriptor, { seed: 11, octaves: 3 });
        const a = new Float32Array(hmA.heights);
        const b = new Float32Array(hmB.heights);

        applyHydraulicErosion(a, descriptor, { seed: 7, droplets: 500 });
        applyHydraulicErosion(b, descriptor, { seed: 7, droplets: 500 });
        expect(a).toEqual(b);

        applyThermalErosion(a, descriptor, { iterations: 8, talusAngleDeg: 30 });
        for (let i = 0; i < a.length; i += 1) {
            expect(a[i]).toBeGreaterThanOrEqual(0);
            expect(a[i]).toBeLessThanOrEqual(1);
        }
    });

    it('carves a spline corridor and paints the target splat layer', () => {
        const hm = generateNoiseHeightmap(descriptor, { seed: 5, octaves: 2 });
        const heights = new Float32Array(hm.heights);
        const splat = createTerrainSplatBuffer(64);

        const modified = applyCorridorCarve(heights, descriptor, {
            points: [
                { u: 0.1, v: 0.5 },
                { u: 0.9, v: 0.5 },
            ],
            halfWidth: 8,
            feather: 6,
            depthOffset: -0.05,
            paintLayerIndex: 1,
            splat,
            splatResolution: 64,
        });

        expect(modified).toBeGreaterThan(0);
        // Center texel of splat map must now be strongly weighted to channel 1
        const centerOff = (32 * 64 + 32) * 4;
        expect(splat[centerOff + 1]!).toBeGreaterThan(200);
    });

    it('cuts and restores terrain holes cleanly in buildTerrainMeshWithHoles', () => {
        const hm = TerrainHeightmap.createFlat(33, 0.2);
        const holes = createTerrainHoleMask(33);
        const brush = resolveTerrainBrushOptions({ radius: 12, strength: 1 });

        const cut = applyTerrainHoleBrushStamp({
            holes,
            descriptor,
            brush,
            localX: 0,
            localZ: 0,
            erase: false,
        });
        expect(cut).toBe(true);

        const holedMesh = buildTerrainMeshWithHoles(hm, descriptor, holes);
        expect(holedMesh.triangleCount).toBeLessThan(32 * 32 * 2);

        // Bit-packed athl1: round-trip
        const encoded = encodeTerrainHoleMask(holes);
        expect(encoded.startsWith('athl1:')).toBe(true);
        expect(decodeTerrainHoleMask(encoded, 33)).toEqual(holes);

        const restored = applyTerrainHoleBrushStamp({
            holes,
            descriptor,
            brush,
            localX: 0,
            localZ: 0,
            erase: true,
        });
        expect(restored).toBe(true);
        const fullMesh = buildTerrainMeshWithHoles(hm, descriptor, holes);
        expect(fullMesh.triangleCount).toBe(32 * 32 * 2);
    });
});
