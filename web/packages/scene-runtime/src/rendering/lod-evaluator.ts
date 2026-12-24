import { Vec3 } from '@axrone/numeric';
import { type Entity } from '@axrone/ecs-runtime';
import type { SceneCameraFrameState } from '../camera-frame-state';
import { LODGroup } from '../components/lod-group';
import { MeshRenderer } from '../components/mesh-renderer';

export interface SceneLodEvaluateParams {
    readonly entities: readonly Entity[];
    readonly cameraFrame: SceneCameraFrameState;
}

export interface SceneLodEvaluateStats {
    readonly evaluatedGroupCount: number;
    readonly controlledRendererCount: number;
}

interface LodControlledRenderer {
    readonly rendererId: string;
    readonly meshRenderer: MeshRenderer;
    originalVisible: boolean;
    tracked: boolean;
}

interface LodGroupEntry {
    readonly entity: Entity;
    readonly group: LODGroup;
}

const DEG_TO_RAD = Math.PI / 180;

const resolveVerticalFieldOfViewRadians = (cameraFrame: SceneCameraFrameState): number => {
    const projection = cameraFrame.camera3D.projection;
    if (projection.kind === 'perspective') {
        return projection.verticalFieldOfView;
    }

    return cameraFrame.camera.fieldOfView * DEG_TO_RAD;
};

const computeDistanceSquared = (
    cameraPosition: Vec3,
    worldRefPoint: Vec3
): number => {
    const dx = cameraPosition.x - worldRefPoint.x;
    const dy = cameraPosition.y - worldRefPoint.y;
    const dz = cameraPosition.z - worldRefPoint.z;
    return dx * dx + dy * dy + dz * dz;
};

const clamp01 = (value: number): number => {
    if (value <= 0) {
        return 0;
    }
    if (value >= 1) {
        return 1;
    }
    return value;
};

/**
 * Evaluates LODGroup components each frame and toggles MeshRenderer visibility
 * based on screen-relative height.
 *
 * The evaluator runs before the render pipeline. For each active LODGroup it
 * calculates the object's projected screen size, selects the appropriate LOD
 * level, and shows/hides the MeshRenderer components registered in that level.
 *
 * Original visibility states are preserved so they can be restored when a
 * LODGroup is disabled or removed.
 *
 * The entity list is walked once to build a cache of LOD groups and mesh
 * renderers; a frame then only touches those cached entries. The old
 * implementation made three full entity passes per frame and used
 * string-keyed Maps/Sets for every bookkeeping step, which dominated the
 * update span at 5,000 objects.
 */
export class SceneLodEvaluator {
    private readonly _controlledRenderers = new Map<string, LodControlledRenderer>();
    private readonly _activeRendererIdSet = new Set<string>();
    private readonly _referencedRendererIdSet = new Set<string>();
    private readonly _tempCameraPos = new Vec3();

    private _cachedEntities: readonly Entity[] | null = null;
    private _cachedEntityCount = -1;
    private _cachedGroups: LodGroupEntry[] = [];
    private _cachedRendererById = new Map<string, MeshRenderer>();

    /**
     * Evaluates all active LODGroup components and updates MeshRenderer visibility.
     *
     * @param params - The entities to evaluate and the current camera frame state.
     * @returns Statistics about the evaluation pass.
     */
    evaluate(params: SceneLodEvaluateParams): SceneLodEvaluateStats {
        const { entities, cameraFrame } = params;
        this._ensureCache(entities);

        const fovRadians = resolveVerticalFieldOfViewRadians(cameraFrame);
        const tanHalfFov = Math.tan(fovRadians * 0.5);

        this._tempCameraPos.x = cameraFrame.camera3D.position.x;
        this._tempCameraPos.y = cameraFrame.camera3D.position.y;
        this._tempCameraPos.z = cameraFrame.camera3D.position.z;

        const cameraPosition = this._tempCameraPos;

        // One pass over the cached groups: evaluate each group and collect both
        // the active renderer ids and every renderer id the enabled groups own.
        this._activeRendererIdSet.clear();
        this._referencedRendererIdSet.clear();

        let evaluatedGroupCount = 0;

        for (const entry of this._cachedGroups) {
            const { entity, group } = entry;
            if (!entity.active || !group.enabled || !group.lodEnabled || group.lodCount === 0) {
                continue;
            }

            for (const level of group.getLODLevels()) {
                for (const rendererId of level.renderers) {
                    this._referencedRendererIdSet.add(rendererId);
                }
            }

            const worldRefPoint = group.getWorldReferencePoint();
            const distanceSquared = computeDistanceSquared(cameraPosition, worldRefPoint);
            const distance = Math.sqrt(distanceSquared);

            let screenRelativeHeight: number;
            if (distance < 1e-6 || tanHalfFov < 1e-6) {
                screenRelativeHeight = 1;
            } else {
                screenRelativeHeight = group.size / (distance * tanHalfFov * 2);
                screenRelativeHeight = clamp01(screenRelativeHeight);
            }

            group.evaluateLOD(screenRelativeHeight);
            for (const rendererId of group.getActiveRenderers()) {
                this._activeRendererIdSet.add(rendererId);
            }

            evaluatedGroupCount += 1;
        }

        // Apply visibility to the persistent controlled set. Entries no longer
        // referenced by an enabled group are restored and marked untracked.
        let controlledRendererCount = 0;
        for (const entry of this._controlledRenderers.values()) {
            if (!this._referencedRendererIdSet.has(entry.rendererId)) {
                if (entry.tracked) {
                    if (entry.meshRenderer.visible !== entry.originalVisible) {
                        entry.meshRenderer.visible = entry.originalVisible;
                    }
                    entry.tracked = false;
                }
                continue;
            }

            entry.tracked = true;
            controlledRendererCount += 1;
            const shouldBeVisible = this._activeRendererIdSet.has(entry.rendererId);
            if (entry.meshRenderer.visible !== shouldBeVisible) {
                entry.meshRenderer.visible = shouldBeVisible;
            }
        }

        // Renderers referenced for the first time (or after a cache rebuild)
        // are resolved from the cached id map and adopted. Every referenced
        // renderer is adopted, not only the active level: inactive levels must
        // be hidden on the first frame too.
        for (const rendererId of this._referencedRendererIdSet) {
            if (this._controlledRenderers.has(rendererId)) {
                continue;
            }
            const meshRenderer = this._cachedRendererById.get(rendererId);
            if (!meshRenderer) {
                continue;
            }
            const shouldBeVisible = this._activeRendererIdSet.has(rendererId);
            this._controlledRenderers.set(rendererId, {
                rendererId,
                meshRenderer,
                originalVisible: meshRenderer.visible,
                tracked: true,
            });
            controlledRendererCount += 1;
            if (meshRenderer.visible !== shouldBeVisible) {
                meshRenderer.visible = shouldBeVisible;
            }
        }

        return {
            evaluatedGroupCount,
            controlledRendererCount,
        };
    }

    /**
     * Resets all tracked state, restoring original visibility on any
     * LOD-controlled MeshRenderers.
     */
    clear(): void {
        for (const entry of this._controlledRenderers.values()) {
            if (entry.tracked && entry.meshRenderer.visible !== entry.originalVisible) {
                entry.meshRenderer.visible = entry.originalVisible;
            }
        }

        this._controlledRenderers.clear();
        this._activeRendererIdSet.clear();
        this._referencedRendererIdSet.clear();
        this._cachedEntities = null;
        this._cachedEntityCount = -1;
        this._cachedGroups = [];
        this._cachedRendererById = new Map();
    }

    /**
     * Rebuilds the entity cache when the caller supplies a different array.
     * The render pipeline passes the same list every frame; mutating the array
     * in place is not detected, so a caller that does that must call clear().
     */
    private _ensureCache(entities: readonly Entity[]): void {
        if (this._cachedEntities === entities && this._cachedEntityCount === entities.length) {
            return;
        }

        const groups: LodGroupEntry[] = [];
        const rendererById = new Map<string, MeshRenderer>();

        for (const entity of entities) {
            const group = entity.getComponent(LODGroup);
            if (group) {
                groups.push({ entity, group });
            }

            const meshRenderer = entity.getComponent(MeshRenderer);
            if (meshRenderer) {
                rendererById.set(meshRenderer.id as string, meshRenderer);
            }
        }

        this._cachedEntities = entities;
        this._cachedEntityCount = entities.length;
        this._cachedGroups = groups;
        this._cachedRendererById = rendererById;
    }
}
