import { describe, expect, it } from 'vitest';
import { TerrainNoiseField, generateNoiseHeightmap } from '../index';

describe('TerrainNoiseField continuous surface', () => {
    it('matches the generated heightmap at every grid vertex', () => {
        const descriptor = { width: 200, length: 160, maxHeight: 40, resolution: 33 as const };
        const options = { seed: 4242, frequency: 0.02, octaves: 4, offsetX: 12, offsetZ: -9 };
        const heightmap = generateNoiseHeightmap(descriptor, options);
        const field = new TerrainNoiseField(options);

        for (let gridZ = 0; gridZ < descriptor.resolution; gridZ += 1) {
            const worldZ = (gridZ / (descriptor.resolution - 1)) * descriptor.length;
            for (let gridX = 0; gridX < descriptor.resolution; gridX += 1) {
                const worldX = (gridX / (descriptor.resolution - 1)) * descriptor.width;
                expect(field.sampleHeight(worldX, worldZ)).toBeCloseTo(
                    heightmap.getHeight(gridX, gridZ),
                    5
                );
            }
        }
    });

    it('samples rows identically to individual samples', () => {
        const field = new TerrainNoiseField({ seed: 77, octaves: 3 });
        const row = new Float32Array(16);
        field.sampleRow(-24, 18, 3.5, row);

        for (let index = 0; index < row.length; index += 1) {
            expect(row[index]).toBeCloseTo(field.sampleHeight(-24 + index * 3.5, 18), 6);
        }
    });

    it('is deterministic and stays within the normalized range', () => {
        const a = new TerrainNoiseField({ seed: 9001, octaves: 5 });
        const b = new TerrainNoiseField({ seed: 9001, octaves: 5 });
        const different = new TerrainNoiseField({ seed: 9002, octaves: 5 });

        expect(a.sampleHeight(13.25, -7.5)).toBe(b.sampleHeight(13.25, -7.5));
        expect(a.sampleHeight(13.25, -7.5)).not.toBe(different.sampleHeight(13.25, -7.5));
        expect(a.sampleHeight(5000, -3200)).toBeGreaterThanOrEqual(0);
        expect(a.sampleHeight(5000, -3200)).toBeLessThanOrEqual(1);
    });

    it('rejects invalid noise options', () => {
        expect(() => new TerrainNoiseField({ octaves: 0 })).toThrow();
        expect(() => new TerrainNoiseField({ frequency: 0 })).toThrow();
    });
});
