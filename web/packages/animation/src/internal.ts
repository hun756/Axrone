import type { AnimationTrackDefinition } from './types';

export const isFiniteNumber = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value);

const EMPTY_SPREAD: Readonly<Record<string, never>> = Object.freeze({}) as Readonly<Record<string, never>>;

export const spreadIfFinite = (key: string, value: unknown): Readonly<Record<string, unknown>> =>
    isFiniteNumber(value) ? { [key]: value } as Readonly<Record<string, unknown>> : EMPTY_SPREAD;

export const spreadIfNonEmptyString = (key: string, value: unknown): Readonly<Record<string, unknown>> =>
    typeof value === 'string' && value.length > 0 ? { [key]: value } as Readonly<Record<string, unknown>> : EMPTY_SPREAD;

export const getTrackSampleStride = (track: AnimationTrackDefinition): number => {
    if (isFiniteNumber(track.sampleStride)) {
        return Math.trunc(track.sampleStride);
    }
    const keyframeCount = track.keyframeCount ?? track.times.length;
    if (keyframeCount > 0) {
        return track.values.length / keyframeCount;
    }
    return track.valueComponentCount ?? 0;
};

export const getTrackComponentCount = (track: AnimationTrackDefinition): number => {
    if (isFiniteNumber(track.valueComponentCount)) {
        return track.valueComponentCount;
    }
    switch (track.path) {
        case 'translation':
        case 'scale':
            return 3;
        case 'rotation':
            return 4;
        case 'weights': {
            const keyframeCount = track.keyframeCount ?? track.times.length;
            if (keyframeCount <= 0) {
                return 0;
            }
            const sampleStride = getTrackSampleStride(track);
            const rawCount = track.interpolation === 'CUBICSPLINE' ? sampleStride / 3 : sampleStride;
            return Math.max(1, Math.trunc(rawCount));
        }
        default:
            return 0;
    }
};
