import { Mat4, Vec3 } from '@axrone/numeric';
import { describe, expect, it, vi } from 'vitest';
import { Transform } from '@axrone/ecs-runtime';
import type { RenderPrimitiveInstance } from '@axrone/render-core/types';
import { MeshRenderer } from '../components/mesh-renderer';
import { ScenePrimitiveCache } from '../rendering/render-cache';
import type { SceneRenderItem } from '../rendering/render-item-collector';

const createCacheSetup = () => {
    const transform = new Transform();
    const renderer = new MeshRenderer({ meshId: 'mesh:cube', materialId: 'material:cube' });
    let items: SceneRenderItem[] = [{ transform, renderer }];
    const renderPass = { id: 'main', rendererPassId: 'main' };
    const cache = new ScenePrimitiveCache();

    const build = vi.fn(
        (primitives: RenderPrimitiveInstance[], lookup: Map<string, SceneRenderItem>): void => {
            for (const item of items) {
                const id = `scene-primitive:${item.renderer.id}`;
                primitives.push({
                    id,
                    meshId: item.renderer.meshId,
                    material: { id: item.renderer.materialId },
                    worldMatrix: item.transform.worldMatrix,
                } as unknown as RenderPrimitiveInstance);
                lookup.set(id, item);
            }
        }
    );
    const update = vi.fn(
        (
            primitives: readonly RenderPrimitiveInstance[],
            renderItems: readonly SceneRenderItem[]
        ): void => {
            for (let index = 0; index < primitives.length; index += 1) {
                (primitives[index] as unknown as { worldMatrix: Mat4 }).worldMatrix =
                    renderItems[index]!.transform.worldMatrix;
            }
        }
    );

    const resolve = (
        overrides: {
            materialRevision?: number;
            meshRevision?: number;
            shaderRevision?: number;
            withUpdate?: boolean;
        } = {}
    ) =>
        cache.resolve({
            rendererPassId: 'main',
            renderPass,
            renderItems: items,
            viewportWidth: 800,
            viewportHeight: 600,
            materialRevision: overrides.materialRevision ?? 1,
            meshRevision: overrides.meshRevision ?? 1,
            shaderRevision: overrides.shaderRevision ?? 0,
            build,
            ...(overrides.withUpdate === false ? {} : { update }),
        });

    return {
        transform,
        renderer,
        get items() {
            return items;
        },
        setItems(next: SceneRenderItem[]) {
            items = next;
        },
        renderPass,
        build,
        update,
        resolve,
    };
};

const primitiveIdFor = (renderer: MeshRenderer): string => `scene-primitive:${renderer.id}`;

describe('ScenePrimitiveCache incremental update', () => {
    it('refreshes primitives in place when only transforms changed', () => {
        const { transform, build, update, resolve } = createCacheSetup();

        const first = resolve();
        const primitives = first.primitives;

        transform.position = new Vec3(2, 0, 0);
        const second = resolve();

        expect(build).toHaveBeenCalledTimes(1);
        expect(update).toHaveBeenCalledTimes(1);
        expect(second.hit).toBe(false);
        expect(second.primitives).toBe(primitives);
        expect(second.lookup).toBe(first.lookup);
        // Retained primitive points at the transform's live world matrix.
        expect(primitives[0]!.worldMatrix).toBe(transform.worldMatrix);
    });

    it('falls back to a full rebuild without an update callback', () => {
        const { transform, build, update, resolve } = createCacheSetup();

        resolve({ withUpdate: false });
        transform.position = new Vec3(1, 1, 0);
        resolve({ withUpdate: false });

        expect(update).not.toHaveBeenCalled();
        expect(build).toHaveBeenCalledTimes(2);
    });

    it('rebuilds when a renderer revision changes', () => {
        const { renderer, build, update, resolve } = createCacheSetup();

        resolve();
        renderer.visible = false;
        resolve();

        expect(update).not.toHaveBeenCalled();
        expect(build).toHaveBeenCalledTimes(2);
    });

    it('rebuilds when registry revisions change even if transforms did not', () => {
        const { build, update, resolve } = createCacheSetup();

        resolve();
        resolve({ materialRevision: 2 });
        resolve({ meshRevision: 2 });
        resolve({ shaderRevision: 1 });

        expect(update).not.toHaveBeenCalled();
        expect(build).toHaveBeenCalledTimes(4);
    });

    it('keeps hitting without rebuilds or updates while nothing changes', () => {
        const { build, update, resolve } = createCacheSetup();

        resolve();
        const second = resolve();

        expect(second.hit).toBe(true);
        expect(update).not.toHaveBeenCalled();
        expect(build).toHaveBeenCalledTimes(1);
    });

    it('rebinds the lookup to fresh item snapshots on a cache hit', () => {
        const { transform, renderer, resolve, setItems } = createCacheSetup();

        const first = resolve();
        const firstItem = first.lookup.get(primitiveIdFor(renderer));
        expect(firstItem).toBeDefined();

        // Simulate a camera-driven render-list miss: the collector allocates
        // new item snapshots for the same renderer/transform pair in the same
        // slot, so the primitive cache still hits.
        const freshItem: SceneRenderItem = { transform, renderer };
        setItems([freshItem]);
        const second = resolve();

        expect(second.hit).toBe(true);
        expect(second.lookup.get(primitiveIdFor(renderer))).toBe(freshItem);
        expect(second.lookup.get(primitiveIdFor(renderer))).not.toBe(firstItem);
    });

    it('forces a rebuild when two render items swap slots', () => {
        const transformA = new Transform();
        const transformB = new Transform();
        const rendererA = new MeshRenderer({ meshId: 'mesh:a', materialId: 'material:a' });
        const rendererB = new MeshRenderer({ meshId: 'mesh:b', materialId: 'material:b' });
        const setup = createCacheSetup();
        setup.setItems([
            { transform: transformA, renderer: rendererA },
            { transform: transformB, renderer: rendererB },
        ]);

        const first = setup.resolve();
        expect(setup.build).toHaveBeenCalledTimes(1);
        expect(first.primitives.map((primitive) => primitive.id)).toEqual([
            primitiveIdFor(rendererA),
            primitiveIdFor(rendererB),
        ]);

        // Swapping slot ownership must never take the positional in-place
        // update path: primitive A would keep A's material snapshot while
        // carrying B's transform and renderer binding.
        const swapped: SceneRenderItem[] = [
            { transform: transformB, renderer: rendererB },
            { transform: transformA, renderer: rendererA },
        ];
        setup.setItems(swapped);
        const second = setup.resolve();

        expect(setup.build).toHaveBeenCalledTimes(2);
        expect(setup.update).not.toHaveBeenCalled();
        expect(second.primitives.map((primitive) => primitive.id)).toEqual([
            primitiveIdFor(rendererB),
            primitiveIdFor(rendererA),
        ]);
        expect(second.lookup.get(primitiveIdFor(rendererB))).toBe(swapped[0]);
        expect(second.lookup.get(primitiveIdFor(rendererA))).toBe(swapped[1]);
    });
});
