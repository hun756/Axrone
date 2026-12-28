import { describe, expect, it } from 'vitest';
import { createShaperStack, evaluateShaperStack } from '../index';

describe('ShaperStack non-destructive evaluation', () => {
    it('composes noise, radial hill, and flatten pad deterministically across resolutions', () => {
        const stack = createShaperStack(
            [
                {
                    id: 'base-noise',
                    kind: 'noise',
                    enabled: true,
                    opacity: 0.4,
                    blend: 'add',
                    noise: { seed: 42, frequency: 0.03, octaves: 3 },
                },
                {
                    id: 'center-peak',
                    kind: 'radial',
                    enabled: true,
                    opacity: 1,
                    blend: 'add',
                    u: 0.5,
                    v: 0.5,
                    radius: 30,
                    height: 0.45,
                    falloff: 1,
                },
                {
                    id: 'town-pad',
                    kind: 'pad',
                    enabled: true,
                    opacity: 1,
                    blend: 'set',
                    u: 0.5,
                    v: 0.5,
                    halfWidthU: 0.08,
                    halfLengthV: 0.08,
                    feather: 0.05,
                    targetHeight: 0.25,
                },
            ],
            0.1
        );

        const low = evaluateShaperStack(stack, {
            width: 100,
            length: 100,
            maxHeight: 30,
            resolution: 33,
        });
        const high = evaluateShaperStack(stack, {
            width: 100,
            length: 100,
            maxHeight: 30,
            resolution: 65,
        });

        const lowCenter = low.heights[16 * 33 + 16]!;
        const highCenter = high.heights[32 * 65 + 32]!;
        expect(lowCenter).toBeCloseTo(0.25, 4);
        expect(highCenter).toBeCloseTo(0.25, 4);

        // Disabling the flatten pad reveals the peak underneath non-destructively.
        const withoutPad = createShaperStack(
            stack.ops.map((op) => (op.id === 'town-pad' ? { ...op, enabled: false } : op)),
            stack.baseHeight
        );
        const peakResult = evaluateShaperStack(withoutPad, {
            width: 100,
            length: 100,
            maxHeight: 30,
            resolution: 33,
        });
        expect(peakResult.heights[16 * 33 + 16]!).toBeGreaterThan(0.5);
    });
});
