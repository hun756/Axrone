import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    TerrainError,
    TerrainErrorCode,
    WFZ_HEADER_BYTES,
    decodeWfzHeights,
    encodeTerrainHeights,
    encodeWfzHeights,
    generateNoiseHeightmap,
    isWfzPayload,
    readWfzHeader,
} from '../index';

describe('.wfz binary heightfield codec', () => {
    it('collapses uniform flat terrain of any resolution to 18 bytes', async () => {
        const resolution = 513 as const;
        const heights = new Float32Array(resolution * resolution).fill(0.25);

        const packet = await encodeWfzHeights(heights, resolution);
        expect(packet.byteLength).toBe(WFZ_HEADER_BYTES + 2);
        expect(isWfzPayload(packet)).toBe(true);

        const header = readWfzHeader(packet);
        expect(header.isUniform).toBe(true);
        expect(header.resolution).toBe(resolution);

        const decoded = await decodeWfzHeights(packet);
        expect(decoded.resolution).toBe(resolution);
        expect(decoded.heights[0]).toBeCloseTo(0.25, 4);
        expect(decoded.heights[heights.length - 1]).toBeCloseTo(0.25, 4);
    });

    it('achieves lossless uint16 round-trip and strong compression vs legacy athf1 base64', async () => {
        const resolution = 257 as const;
        const heightmap = generateNoiseHeightmap(
            { width: 200, length: 200, maxHeight: 40, resolution },
            { seed: 42, frequency: 0.015, octaves: 4 }
        );

        const legacyBase64Bytes = encodeTerrainHeights(heightmap.heights).length;
        const wfzBytes = await encodeWfzHeights(heightmap.heights, resolution, { compress: true });
        const decoded = await decodeWfzHeights(wfzBytes);

        // Exact uint16 quantization parity (<= 0.5 / 65535 error)
        let maxError = 0;
        for (let i = 0; i < heightmap.heights.length; i += 1) {
            const diff = Math.abs(decoded.heights[i]! - heightmap.heights[i]!);
            if (diff > maxError) maxError = diff;
        }
        expect(maxError).toBeLessThanOrEqual(1 / 65535 + 1e-6);

        const ratio = legacyBase64Bytes / wfzBytes.byteLength;
        console.info(
            `[WFZ Benchmark 257x257] athf1(base64)=${legacyBase64Bytes}B, wfz=${wfzBytes.byteLength}B, ratio=${ratio.toFixed(2)}x`
        );
        expect(wfzBytes.byteLength).toBeLessThan(legacyBase64Bytes * 0.5);
    });

    it('rejects corrupted magic headers and invalid versions', async () => {
        expect(isWfzPayload(new Uint8Array([1, 2, 3, 4]))).toBe(false);
        await expect(decodeWfzHeights(new Uint8Array(20))).rejects.toThrow(TerrainError);

        const bad = await encodeWfzHeights(new Float32Array(33 * 33), 33);
        bad[4] = 99; // bump version
        try {
            readWfzHeader(bad);
            expect.unreachable('expected error');
        } catch (error) {
            expect(error).toBeInstanceOf(TerrainError);
            expect((error as TerrainError).code).toBe(TerrainErrorCode.SOURCE_DECODE_FAILED);
        }
    });

    it('round-trips the shared WFZ golden fixture byte-for-byte', async () => {
        const fixture = JSON.parse(
            readFileSync(
                resolve(process.cwd(), 'packages/terrain/src/__tests__/fixtures/web-wfz1-golden.json'),
                'utf8'
            )
        ) as {
            resolution: number;
            gradientBase64: string;
            gradientSamples: number[];
            uniformBase64: string;
        };
        const gradient = Uint8Array.from(Buffer.from(fixture.gradientBase64, 'base64'));
        const uniform = Uint8Array.from(Buffer.from(fixture.uniformBase64, 'base64'));
        const resolution = fixture.resolution as 33;

        const header = readWfzHeader(gradient);
        expect(header.resolution).toBe(resolution);
        expect(header.isCompressed).toBe(true);
        expect(header.isUniform).toBe(false);

        const decoded = await decodeWfzHeights(gradient);
        expect(decoded.resolution).toBe(resolution);
        const sampleIndices = [0, 1, 2, 33, 561, 1088];
        sampleIndices.forEach((index, slot) => {
            expect(decoded.heights[index]).toBeCloseTo(fixture.gradientSamples[slot]!, 6);
        });

        const reencoded = await encodeWfzHeights(decoded.heights, resolution);
        expect(Buffer.from(reencoded).toString('base64')).toBe(fixture.gradientBase64);

        const uniformHeader = readWfzHeader(uniform);
        expect(uniformHeader.isUniform).toBe(true);
        expect(uniformHeader.resolution).toBe(resolution);
        const uniformDecoded = await decodeWfzHeights(uniform);
        expect(uniformDecoded.heights[0]).toBeCloseTo(0.25, 4);
        const uniformReencoded = await encodeWfzHeights(uniformDecoded.heights, resolution);
        expect(Buffer.from(uniformReencoded).toString('base64')).toBe(fixture.uniformBase64);
    });
});
