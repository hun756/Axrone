import type { CameraFrustum } from '@axrone/geometry';
import type { Entity } from '@axrone/ecs-runtime';
import { Transform } from '@axrone/ecs-runtime';
import { Vec3 } from '@axrone/numeric';
import { SpriteRenderer } from '../components/sprite-renderer';

export interface SceneSpriteRenderItem {
    entity: Entity;
    transform: Transform;
    renderer: SpriteRenderer;
    sequence: number;
    depth: number;
}

export interface SceneSpriteRenderItemCollectOptions {
    readonly cameraFrustum?: Readonly<CameraFrustum>;
}

export class SceneSpriteRenderItemCollector {
    private readonly _items: SceneSpriteRenderItem[] = [];
    private readonly _itemPool: SceneSpriteRenderItem[] = [];
    private readonly _cullingSphereCenter = new Vec3();
    private readonly _cullingSphereOffset = new Vec3();
    private readonly _cullingSphere = {
        kind: 'sphere' as const,
        center: this._cullingSphereCenter,
        radius: 0,
    };
    private _cachedEntitiesRef: readonly Entity[] | null = null;
    private _cachedEntityCount = -1;
    private _cachedEntityRefs: Entity[] = [];
    private _cachedEntityRevisions = new Uint32Array(0);
    private _cachedTransforms: (Transform | null)[] = [];
    private _cachedRenderers: (SpriteRenderer | null)[] = [];

    collect(
        entities: readonly Entity[],
        passId: string,
        options: SceneSpriteRenderItemCollectOptions = {}
    ): readonly SceneSpriteRenderItem[] {
        const entityCount = entities.length;
        const sameEntities =
            this._cachedEntitiesRef === entities && this._cachedEntityCount === entityCount;
        if (!sameEntities) {
            if (this._cachedEntityRevisions.length < entityCount) {
                this._cachedEntityRevisions = new Uint32Array(
                    Math.max(entityCount, this._cachedEntityRevisions.length * 2)
                );
            }
            this._cachedEntityRefs.length = entityCount;
            this._cachedTransforms.length = entityCount;
            this._cachedRenderers.length = entityCount;
            this._cachedEntitiesRef = entities;
            this._cachedEntityCount = entityCount;
        }

        const cachedRefs = this._cachedEntityRefs;
        const cachedRevisions = this._cachedEntityRevisions;
        const cachedTransforms = this._cachedTransforms;
        const cachedRenderers = this._cachedRenderers;
        const items = this._items;
        const pool = this._itemPool;

        let count = 0;
        let needsSort = false;
        let prevSortingLayer = 0;
        let prevRenderOrder = 0;
        let prevDepth = 0;

        for (let i = 0; i < entityCount; i += 1) {
            const entity = entities[i]!;
            const entityRevision = entity.revision;
            let transform: Transform | null;
            let renderer: SpriteRenderer | null;

            if (
                sameEntities &&
                cachedRefs[i] === entity &&
                cachedRevisions[i] === entityRevision
            ) {
                transform = cachedTransforms[i] ?? null;
                renderer = cachedRenderers[i] ?? null;
            } else {
                transform = entity.getComponent(Transform) ?? null;
                renderer = entity.getComponent(SpriteRenderer) ?? null;
                cachedRefs[i] = entity;
                cachedRevisions[i] = entityRevision;
                cachedTransforms[i] = transform;
                cachedRenderers[i] = renderer;
            }

            if (
                !entity.active ||
                !transform ||
                !renderer ||
                !renderer.enabled ||
                !renderer.visible ||
                !renderer.hasRenderableSource ||
                renderer.passId !== passId
            ) {
                continue;
            }

            if (
                options.cameraFrustum &&
                !this._intersectsCameraFrustum(transform, renderer, options.cameraFrustum)
            ) {
                continue;
            }

            const depth = transform.worldPosition.z;
            const sortingLayer = renderer.sortingLayer;
            const renderOrder = renderer.renderOrder;
            if (count > 0 && !needsSort) {
                if (
                    sortingLayer < prevSortingLayer ||
                    (sortingLayer === prevSortingLayer &&
                        (renderOrder < prevRenderOrder ||
                            (renderOrder === prevRenderOrder && depth < prevDepth)))
                ) {
                    needsSort = true;
                }
            }
            prevSortingLayer = sortingLayer;
            prevRenderOrder = renderOrder;
            prevDepth = depth;

            let item = pool[count];
            if (!item) {
                item = {
                    entity,
                    transform,
                    renderer,
                    sequence: count,
                    depth,
                };
                pool[count] = item;
            } else {
                item.entity = entity;
                item.transform = transform;
                item.renderer = renderer;
                item.sequence = count;
                item.depth = depth;
            }
            items[count] = item;
            count += 1;
        }

        items.length = count;
        if (needsSort && count > 1) {
            items.sort((left, right) => {
                const sortingLayerDelta = left.renderer.sortingLayer - right.renderer.sortingLayer;
                if (sortingLayerDelta !== 0) {
                    return sortingLayerDelta;
                }

                const renderOrderDelta = left.renderer.renderOrder - right.renderer.renderOrder;
                if (renderOrderDelta !== 0) {
                    return renderOrderDelta;
                }

                const depthDelta = left.depth - right.depth;
                if (depthDelta !== 0) {
                    return depthDelta;
                }

                return left.sequence - right.sequence;
            });
        }
        return items;
    }

    private _intersectsCameraFrustum(
        transform: Transform,
        renderer: SpriteRenderer,
        frustum: Readonly<CameraFrustum>
    ): boolean {
        const size = renderer.getRenderSize();
        const anchor = renderer.getRenderAnchor();
        const localCenterX = (0.5 - anchor.x) * size.x;
        const localCenterY = (0.5 - anchor.y) * size.y;
        const localRadius = 0.5 * Math.hypot(size.x, size.y);
        const worldScale = transform.worldScale;

        this._cullingSphereOffset.x = localCenterX * worldScale.x;
        this._cullingSphereOffset.y = localCenterY * worldScale.y;
        this._cullingSphereOffset.z = 0;
        transform.worldRotation.rotateVector(this._cullingSphereOffset, this._cullingSphereOffset);
        Vec3.add(transform.worldPosition, this._cullingSphereOffset, this._cullingSphereCenter);
        this._cullingSphere.radius =
            localRadius *
            Math.max(Math.abs(worldScale.x), Math.abs(worldScale.y), Math.abs(worldScale.z));

        return frustum.intersectsSphere(this._cullingSphere);
    }
}
