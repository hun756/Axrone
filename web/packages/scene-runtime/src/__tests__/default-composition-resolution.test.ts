import { describe, expect, it } from 'vitest';
import type { SceneBatchRuntimeFactory } from '../rendering/batch-runtime-contract';
import {
    getDefaultSceneRuntimeComposition,
    resolveSceneRuntimeComposition,
} from '../default-composition';

const customFactory: SceneBatchRuntimeFactory = () => ({ sprite: null });

describe('root scene composition resolution', () => {
    it('returns the default composition when the caller provides none', () => {
        const resolved = resolveSceneRuntimeComposition(undefined);

        expect(resolved).toBe(getDefaultSceneRuntimeComposition());
        expect(typeof resolved.createRenderBatchRuntimes).toBe('function');
    });

    it('fills in the default batch and terrain factories for partial compositions', () => {
        const partial = { createPhysicsBridges: () => ({ bridge3D: null, bridge2D: null }) };

        const resolved = resolveSceneRuntimeComposition(partial);

        expect(resolved.createPhysicsBridges).toBe(partial.createPhysicsBridges);
        expect(resolved.createRenderBatchRuntimes).toBe(
            getDefaultSceneRuntimeComposition().createRenderBatchRuntimes
        );
        expect(resolved.createTerrainRuntime).toBe(
            getDefaultSceneRuntimeComposition().createTerrainRuntime
        );
    });

    it('keeps a caller-supplied batch factory while filling the terrain factory', () => {
        const composition = { createRenderBatchRuntimes: customFactory };

        const resolved = resolveSceneRuntimeComposition(composition);

        expect(resolved).not.toBe(composition);
        expect(resolved.createRenderBatchRuntimes).toBe(customFactory);
        expect(resolved.createTerrainRuntime).toBe(
            getDefaultSceneRuntimeComposition().createTerrainRuntime
        );
    });

    it('keeps a caller-supplied terrain factory alongside the batch factory', () => {
        const customTerrain = () => null;
        const composition = {
            createRenderBatchRuntimes: customFactory,
            createTerrainRuntime: customTerrain,
        };

        expect(resolveSceneRuntimeComposition(composition)).toBe(composition);
    });
});
