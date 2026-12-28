import { type Entity, type Transform } from '@axrone/ecs-runtime';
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

interface LodSlot {
    readonly rendererId: string;
    readonly meshRenderer: MeshRenderer;
    originalVisible: boolean;
    tracked: boolean;
    ownerCount: number;
    refEpoch: number;
    activeEpoch: number;
}

interface LodGroupEntry {
    readonly entity: Entity;
    readonly group: LODGroup;
    transform: Transform | undefined;
    levelsRevision: number;
    levelSlots: number[][];
    allSlots: number[];
    lastActive: boolean;
    lastLevel: number;
    hasSharedSlot: boolean;
}

const DEG_TO_RAD = Math.PI / 180;

const resolveVerticalFieldOfViewRadians = (cameraFrame: SceneCameraFrameState): number => {
    const projection = cameraFrame.camera3D.projection;
    if (projection.kind === 'perspective') {
        return projection.verticalFieldOfView;
    }

    return cameraFrame.camera.fieldOfView * DEG_TO_RAD;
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
 * Renderer ids are resolved once into a dense slot table indexed by integer id
 * so per-frame evaluation performs zero heap allocations, zero string hashing,
 * and skips visibility writes entirely for exclusive groups whose selected LOD
 * level did not change.
 */
export class SceneLodEvaluator {
    private _cachedEntities: readonly Entity[] | null = null;
    private _cachedEntityCount = -1;
    private _cachedGroups: LodGroupEntry[] = [];
    private _cachedRendererById = new Map<string, MeshRenderer>();
    private _slots: LodSlot[] = [];
    private _slotIndexById = new Map<string, number>();
    private _sharedSlotIndices: number[] = [];
    private _epoch = 0;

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
        const invTwoTanHalfFov = tanHalfFov < 1e-6 ? 0 : 1 / (tanHalfFov * 2);

        const camPos = cameraFrame.camera3D.position;
        const camX = camPos.x;
        const camY = camPos.y;
        const camZ = camPos.z;

        const groups = this._cachedGroups;
        const slots = this._slots;
        const sharedEpoch = this._sharedSlotIndices.length > 0 ? ++this._epoch : 0;

        let evaluatedGroupCount = 0;
        let controlledRendererCount = 0;

        for (let i = 0, len = groups.length; i < len; i += 1) {
            const entry = groups[i]!;
            const { entity, group } = entry;

            if (!entity.active || !group.enabled || !group.lodEnabled || group.lodCount === 0) {
                if (entry.lastActive) {
                    if (!entry.hasSharedSlot) {
                        const allSlots = entry.allSlots;
                        for (let s = 0, slen = allSlots.length; s < slen; s += 1) {
                            const slot = slots[allSlots[s]!]!;
                            if (slot.tracked) {
                                if (slot.meshRenderer.visible !== slot.originalVisible) {
                                    slot.meshRenderer.visible = slot.originalVisible;
                                }
                                slot.tracked = false;
                            }
                        }
                    }
                    entry.lastActive = false;
                    entry.lastLevel = -2;
                }
                continue;
            }

            if (entry.levelsRevision !== group.levelsRevision) {
                this._rebuildGroupSlots(entry);
            }

            let transform = entry.transform;
            if (!transform) {
                transform = group.transform as Transform | undefined;
                entry.transform = transform;
            }

            const ref = group.localReferencePoint;
            let wx = ref.x;
            let wy = ref.y;
            let wz = ref.z;
            if (transform) {
                const wp = transform.worldPosition;
                wx += wp.x;
                wy += wp.y;
                wz += wp.z;
            }

            const dx = camX - wx;
            const dy = camY - wy;
            const dz = camZ - wz;
            const distSq = dx * dx + dy * dy + dz * dz;

            let screenRelativeHeight: number;
            if (distSq < 1e-12 || invTwoTanHalfFov === 0) {
                screenRelativeHeight = 1;
            } else {
                screenRelativeHeight = (group.size * invTwoTanHalfFov) / Math.sqrt(distSq);
                if (screenRelativeHeight > 1) {
                    screenRelativeHeight = 1;
                } else if (screenRelativeHeight < 0) {
                    screenRelativeHeight = 0;
                }
            }

            const nextLevel = group.evaluateLOD(screenRelativeHeight);
            evaluatedGroupCount += 1;

            if (!entry.hasSharedSlot) {
                const allSlots = entry.allSlots;
                controlledRendererCount += allSlots.length;

                if (entry.lastActive && entry.lastLevel === nextLevel) {
                    continue;
                }

                const nextSlots =
                    nextLevel >= 0 && nextLevel < entry.levelSlots.length
                        ? entry.levelSlots[nextLevel]!
                        : null;

                if (!entry.lastActive) {
                    const activeStamp = ++this._epoch;
                    if (nextSlots) {
                        for (let s = 0, slen = nextSlots.length; s < slen; s += 1) {
                            slots[nextSlots[s]!]!.activeEpoch = activeStamp;
                        }
                    }
                    for (let s = 0, slen = allSlots.length; s < slen; s += 1) {
                        const slot = slots[allSlots[s]!]!;
                        if (!slot.tracked) {
                            slot.originalVisible = slot.meshRenderer.visible;
                            slot.tracked = true;
                        }
                        const shouldBeVisible = slot.activeEpoch === activeStamp;
                        if (slot.meshRenderer.visible !== shouldBeVisible) {
                            slot.meshRenderer.visible = shouldBeVisible;
                        }
                    }
                } else {
                    const prevLevel = entry.lastLevel;
                    const prevSlots =
                        prevLevel >= 0 && prevLevel < entry.levelSlots.length
                            ? entry.levelSlots[prevLevel]!
                            : null;

                    if (
                        prevSlots &&
                        nextSlots &&
                        prevSlots.length === 1 &&
                        nextSlots.length === 1
                    ) {
                        const prevIdx = prevSlots[0]!;
                        const nextIdx = nextSlots[0]!;
                        if (prevIdx !== nextIdx) {
                            const prevRenderer = slots[prevIdx]!.meshRenderer;
                            if (prevRenderer.visible) {
                                prevRenderer.visible = false;
                            }
                            const nextRenderer = slots[nextIdx]!.meshRenderer;
                            if (!nextRenderer.visible) {
                                nextRenderer.visible = true;
                            }
                        }
                    } else {
                        const activeStamp = ++this._epoch;
                        if (nextSlots) {
                            for (let s = 0, slen = nextSlots.length; s < slen; s += 1) {
                                const slot = slots[nextSlots[s]!]!;
                                slot.activeEpoch = activeStamp;
                                if (!slot.meshRenderer.visible) {
                                    slot.meshRenderer.visible = true;
                                }
                            }
                        }
                        if (prevSlots) {
                            for (let s = 0, slen = prevSlots.length; s < slen; s += 1) {
                                const slot = slots[prevSlots[s]!]!;
                                if (slot.activeEpoch !== activeStamp && slot.meshRenderer.visible) {
                                    slot.meshRenderer.visible = false;
                                }
                            }
                        }
                    }
                }

                entry.lastActive = true;
                entry.lastLevel = nextLevel;
            } else {
                const stamp = sharedEpoch || ++this._epoch;
                const allSlots = entry.allSlots;
                for (let s = 0, slen = allSlots.length; s < slen; s += 1) {
                    slots[allSlots[s]!]!.refEpoch = stamp;
                }
                const nextSlots =
                    nextLevel >= 0 && nextLevel < entry.levelSlots.length
                        ? entry.levelSlots[nextLevel]!
                        : null;
                if (nextSlots) {
                    for (let s = 0, slen = nextSlots.length; s < slen; s += 1) {
                        slots[nextSlots[s]!]!.activeEpoch = stamp;
                    }
                }
                entry.lastActive = true;
                entry.lastLevel = nextLevel;
            }
        }

        const sharedIndices = this._sharedSlotIndices;
        if (sharedIndices.length > 0) {
            for (let i = 0, len = sharedIndices.length; i < len; i += 1) {
                const slot = slots[sharedIndices[i]!]!;
                if (slot.refEpoch !== sharedEpoch) {
                    if (slot.tracked) {
                        if (slot.meshRenderer.visible !== slot.originalVisible) {
                            slot.meshRenderer.visible = slot.originalVisible;
                        }
                        slot.tracked = false;
                    }
                    continue;
                }

                if (!slot.tracked) {
                    slot.originalVisible = slot.meshRenderer.visible;
                    slot.tracked = true;
                }
                controlledRendererCount += 1;
                const shouldBeVisible = slot.activeEpoch === sharedEpoch;
                if (slot.meshRenderer.visible !== shouldBeVisible) {
                    slot.meshRenderer.visible = shouldBeVisible;
                }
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
        const slots = this._slots;
        for (let i = 0, len = slots.length; i < len; i += 1) {
            const slot = slots[i]!;
            if (slot.tracked && slot.meshRenderer.visible !== slot.originalVisible) {
                slot.meshRenderer.visible = slot.originalVisible;
            }
        }

        this._slots = [];
        this._slotIndexById.clear();
        this._sharedSlotIndices = [];
        this._cachedEntities = null;
        this._cachedEntityCount = -1;
        this._cachedGroups = [];
        this._cachedRendererById.clear();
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

        for (let i = 0, len = entities.length; i < len; i += 1) {
            const entity = entities[i]!;
            const group = entity.getComponent(LODGroup);
            if (group) {
                groups.push({
                    entity,
                    group,
                    transform: group.transform as Transform | undefined,
                    levelsRevision: -1,
                    levelSlots: [],
                    allSlots: [],
                    lastActive: false,
                    lastLevel: -2,
                    hasSharedSlot: false,
                });
            }
        }

        if (groups.length > 0) {
            for (let i = 0, len = entities.length; i < len; i += 1) {
                const meshRenderer = entities[i]!.getComponent(MeshRenderer);
                if (meshRenderer) {
                    rendererById.set(meshRenderer.id as string, meshRenderer);
                }
            }
        }

        this._cachedEntities = entities;
        this._cachedEntityCount = entities.length;
        this._cachedGroups = groups;
        this._cachedRendererById = rendererById;

        for (let i = 0, len = this._slots.length; i < len; i += 1) {
            this._slots[i]!.ownerCount = 0;
        }

        for (let i = 0, len = groups.length; i < len; i += 1) {
            this._populateGroupSlots(groups[i]!);
        }

        this._recomputeSharedSlots();
    }

    private _getOrCreateSlot(rendererId: string): number {
        const existing = this._slotIndexById.get(rendererId);
        if (existing !== undefined) {
            return existing;
        }
        const meshRenderer = this._cachedRendererById.get(rendererId);
        if (!meshRenderer) {
            return -1;
        }
        const slotIndex = this._slots.length;
        this._slots.push({
            rendererId,
            meshRenderer,
            originalVisible: meshRenderer.visible,
            tracked: false,
            ownerCount: 0,
            refEpoch: 0,
            activeEpoch: 0,
        });
        this._slotIndexById.set(rendererId, slotIndex);
        return slotIndex;
    }

    private _populateGroupSlots(entry: LodGroupEntry): void {
        const levels = entry.group.getLODLevels();
        const levelSlots: number[][] = new Array(levels.length);
        const allSlots: number[] = [];
        const seen = new Set<number>();

        for (let l = 0; l < levels.length; l += 1) {
            const renderers = levels[l]!.renderers;
            const resolved: number[] = [];
            for (let r = 0; r < renderers.length; r += 1) {
                const slotIndex = this._getOrCreateSlot(renderers[r]!);
                if (slotIndex !== -1) {
                    resolved.push(slotIndex);
                    if (!seen.has(slotIndex)) {
                        seen.add(slotIndex);
                        allSlots.push(slotIndex);
                        this._slots[slotIndex]!.ownerCount += 1;
                    }
                }
            }
            levelSlots[l] = resolved;
        }

        entry.levelSlots = levelSlots;
        entry.allSlots = allSlots;
        entry.levelsRevision = entry.group.levelsRevision;
    }

    private _rebuildGroupSlots(entry: LodGroupEntry): void {
        const oldAll = entry.allSlots;
        for (let i = 0, len = oldAll.length; i < len; i += 1) {
            const slot = this._slots[oldAll[i]!]!;
            slot.ownerCount = Math.max(0, slot.ownerCount - 1);
            if (slot.ownerCount === 0 && slot.tracked) {
                if (slot.meshRenderer.visible !== slot.originalVisible) {
                    slot.meshRenderer.visible = slot.originalVisible;
                }
                slot.tracked = false;
            }
        }
        this._populateGroupSlots(entry);
        entry.lastActive = false;
        entry.lastLevel = -2;
        this._recomputeSharedSlots();
    }

    private _recomputeSharedSlots(): void {
        const slots = this._slots;
        let hasAnyMultiOwner = false;
        for (let i = 0, len = slots.length; i < len; i += 1) {
            if (slots[i]!.ownerCount > 1) {
                hasAnyMultiOwner = true;
                break;
            }
        }

        const groups = this._cachedGroups;
        if (!hasAnyMultiOwner) {
            this._sharedSlotIndices = [];
            for (let i = 0, len = groups.length; i < len; i += 1) {
                groups[i]!.hasSharedSlot = false;
            }
            return;
        }

        const sharedSet = new Set<number>();
        for (let i = 0, len = groups.length; i < len; i += 1) {
            const entry = groups[i]!;
            const allSlots = entry.allSlots;
            let isShared = false;
            for (let s = 0, slen = allSlots.length; s < slen; s += 1) {
                if (slots[allSlots[s]!]!.ownerCount > 1) {
                    isShared = true;
                    break;
                }
            }
            entry.hasSharedSlot = isShared;
            if (isShared) {
                for (let s = 0, slen = allSlots.length; s < slen; s += 1) {
                    sharedSet.add(allSlots[s]!);
                }
            }
        }
        this._sharedSlotIndices = Array.from(sharedSet);
    }
}
