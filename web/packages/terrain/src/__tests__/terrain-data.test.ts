import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    TERRAIN_DATA_FORMAT,
    TERRAIN_DATA_VERSION,
    TerrainError,
    TerrainErrorCode,
    createTerrainDataDocument,
    createTerrainFoliageDensityBuffer,
    createTerrainSplatBuffer,
    encodeTerrainFoliageDensity,
    encodeTerrainHeights,
    encodeTerrainSplat,
    isTerrainDataDocument,
    parseTerrainDataDocument,
    serializeTerrainDataDocument,
} from '../index';

describe('TerrainData asset codec', () => {
    it('creates a frozen valid document with defaults', () => {
        const doc = createTerrainDataDocument();

        expect(doc.format).toBe(TERRAIN_DATA_FORMAT);
        expect(doc.version).toBe(TERRAIN_DATA_VERSION);
        expect(doc.source).toBe('noise');
        expect(doc.descriptor.resolution).toBe(129);
        expect(Object.isFrozen(doc)).toBe(true);
        expect(Object.isFrozen(doc.descriptor)).toBe(true);
        expect(Object.isFrozen(doc.noise)).toBe(true);
        expect(isTerrainDataDocument(doc)).toBe(true);
    });

    it('round-trips height, splat, layers, and foliage payloads through JSON', () => {
        const resolution = 33 as const;
        const splatResolution = 64 as const;
        const heights = new Float32Array(resolution * resolution).fill(0.42);
        const splat = createTerrainSplatBuffer(splatResolution);
        const foliage = createTerrainFoliageDensityBuffer(splatResolution);
        foliage[0] = 128;

        const original = createTerrainDataDocument({
            source: 'sculpted',
            width: 200,
            length: 160,
            maxHeight: 45,
            resolution,
            heightData: encodeTerrainHeights(heights),
            splatResolution,
            splatData: encodeTerrainSplat(splat),
            layers: [
                { id: 'grass', name: 'Grass', textureAsset: 'Textures/grass.png', tiling: 12 },
            ],
            foliageSeed: 99,
            foliageLayers: [
                {
                    id: 'fern',
                    name: 'Fern',
                    meshAsset: '',
                    density: 0.8,
                    minScale: 0.7,
                    maxScale: 1.4,
                    alignToNormal: true,
                    maxSlopeDeg: 40,
                },
            ],
            foliageData: [encodeTerrainFoliageDensity(foliage)],
        });

        const json = serializeTerrainDataDocument(original);
        const parsed = parseTerrainDataDocument(json);

        expect(parsed).toEqual(original);
    });

    it('rejects invalid format, version, and corrupted payload prefixes', () => {
        expect(() =>
            parseTerrainDataDocument({ format: 'other', version: 1, source: 'flat' })
        ).toThrow(TerrainError);

        expect(() =>
            parseTerrainDataDocument({ format: TERRAIN_DATA_FORMAT, version: 99, source: 'flat' })
        ).toThrow(TerrainError);

        try {
            createTerrainDataDocument({ heightData: 'bad-prefix:123' });
            expect.unreachable('expected error');
        } catch (error) {
            expect(error).toBeInstanceOf(TerrainError);
            expect((error as TerrainError).code).toBe(TerrainErrorCode.SOURCE_DECODE_FAILED);
        }

        expect(isTerrainDataDocument({ format: 'nope' })).toBe(false);
        expect(isTerrainDataDocument(null)).toBe(false);
    });

    it('parses the shared web terrain golden fixture without losing metadata', () => {
        const raw = readFileSync(
            resolve(process.cwd(), 'packages/terrain/src/__tests__/fixtures/web-terrain-v1.terrain.json'),
            'utf8'
        );
        const parsed = parseTerrainDataDocument(raw);

        expect(parsed.format).toBe(TERRAIN_DATA_FORMAT);
        expect(parsed.version).toBe(TERRAIN_DATA_VERSION);
        expect(parsed.descriptor).toEqual({
            width: 100,
            length: 80,
            maxHeight: 24,
            resolution: 33,
        });
        expect(parsed.layers).toHaveLength(2);
        expect(parsed.layers[0]).toMatchObject({
            id: 'grass',
            heightTextureAsset: 'Assets/Textures/grass_height.png',
            tintHex: '#6fa84b',
            roughness: 0.62,
            blendContrast: 0.34,
            normalStrength: 1.25,
        });
        expect(parsed.foliageLayers[0]).toMatchObject({
            id: 'fern',
            tintHex: '#7fbf5a',
            lod0Distance: 32,
            lod1Distance: 84,
            cullDistance: 170,
        });
        expect(parsed.foliageWindStrength).toBe(0.31);
        expect(parsed.holeData).toBe(
            'athl1:AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='
        );
        expect(parsed.shaperStack?.ops).toHaveLength(3);

        const reserialized = serializeTerrainDataDocument(parsed, 0);
        expect(parseTerrainDataDocument(reserialized)).toEqual(parsed);
    });
});
