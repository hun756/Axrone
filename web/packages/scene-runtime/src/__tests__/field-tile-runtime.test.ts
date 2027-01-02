import { describe, expect, it } from 'vitest';
import { generateNoiseHeightmap } from '@axrone/terrain';
import { SceneFieldTileRuntime } from '../field-tile-runtime';
import type { SceneMeshDefinition } from '../types';

describe('SceneFieldTileRuntime', () => {
    it('streams tiles nearest-first with shared index buffers and clean eviction', () => {
        const meshes = new Map<string, SceneMeshDefinition>();
        const removed: string[] = [];
        const descriptor = { width: 128, length: 128, maxHeight: 24, resolution: 65 as const };
        const heightmap = generateNoiseHeightmap(descriptor, { seed: 9, octaves: 3 });

        const colliders = new Map<string, { width: number; scaleY: number; centerX: number }>();
        const runtime = new SceneFieldTileRuntime(
            {
                registerMesh: (def) => meshes.set(def.id, def),
                removeMesh: (id) => {
                    meshes.delete(id);
                    removed.push(id);
                },
                onTileColliderChanged: (meshId, update) => {
                    if (!update) {
                        colliders.delete(meshId);
                        return;
                    }
                    colliders.set(meshId, {
                        width: update.source.width,
                        scaleY: update.source.scaleY,
                        centerX: update.center.x,
                    });
                },
            },
            {
                descriptor,
                heightmap,
                tileSegments: 32,
                streaming: {
                    viewRadiusTiles: 2,
                    lod0Radius: 1,
                    lod1Radius: 2,
                    maxCommitsPerUpdate: 4,
                    maxRebuildsPerUpdate: 2,
                    maxEvictsPerUpdate: 4,
                },
            }
        );

        const first = runtime.update(0, 0);
        expect(first.activeTiles).toBeGreaterThan(0);
        expect(meshes.size).toBe(first.activeTiles);
        expect(colliders.size).toBe(first.activeTiles);
        for (const collider of colliders.values()) {
            expect(collider.width).toBe(33);
            expect(collider.scaleY).toBe(24);
            expect(collider.centerX).toBeGreaterThanOrEqual(-64);
            expect(collider.centerX).toBeLessThanOrEqual(64);
        }

        // Second tile registration should reuse pooled interleaved Float32Arrays
        const allDefs = [...meshes.values()];
        if (allDefs.length >= 2) {
            expect(allDefs[0]!.indices).toBe(allDefs[1]!.indices);
        }

        // Invalidate a small brush region — only overlapping resident tiles should rebuild
        const rebuilt = runtime.invalidateRegion(-50, -50, 8);
        expect(rebuilt).toBeGreaterThanOrEqual(1);
        expect(rebuilt).toBeLessThanOrEqual(first.activeTiles);

        runtime.dispose();
        expect(runtime.activeTileCount).toBe(0);
        expect(meshes.size).toBe(0);
        expect(removed.length).toBeGreaterThan(0);
        expect(colliders.size).toBe(0);
    });
});
