import { Transform, type Entity, type EntityConfig, type World } from '@axrone/ecs-runtime';
import {
    TerrainHeightmap,
    buildTerrainFoliageInstanceChunks,
    buildTerrainMesh,
    buildTerrainMeshWithHoles,
    createTerrainFoliageCardMesh,
    createTerrainFoliageDensityBuffer,
    createTerrainHeightfieldSource,
    createTerrainSplatBuffer,
    decodeTerrainFoliageDensity,
    decodeTerrainHeights,
    decodeTerrainHoleMask,
    decodeTerrainSplat,
    generateNoiseHeightmap,
    isTerrainFoliageDensityPayload,
    isTerrainHeightDataPayload,
    isTerrainHoleDataPayload,
    isTerrainSplatDataPayload,
    scatterTerrainFoliage,
    type TerrainDataDocument,
    type TerrainDescriptor,
    type TerrainFoliageInstance,
    type TerrainFoliageSourceMesh,
    type TerrainHeightfieldSource,
    type TerrainMeshData,
    type TerrainResolution,
    type TerrainSplatResolution,
} from '@axrone/terrain';
import { MeshRenderer } from './components/mesh-renderer';
import { Terrain } from './components/terrain';
import type { SceneAssetRuntime } from './scene-asset-runtime';
import {
    DEFAULT_TERRAIN_FOLIAGE_SHADER_ID,
    createTerrainFoliageShaderDefinition,
} from './terrain-foliage-shader';
import {
    DEFAULT_TERRAIN_SPLAT_SHADER_ID,
    createTerrainSplatShaderDefinition,
} from './terrain-splat-shader';
import type {
    SceneMaterialDefinition,
    SceneMeshDefinition,
    SceneShaderDefinition,
    SceneTextureDefinition,
} from './types';

/**
 * First-class terrain runtime: turns active ECS entities that carry a
 * `Terrain` component into registered GPU meshes/materials and determines the
 * foliage batch entities automatically.
 *
 * Surfaces are generated with the deterministic `@axrone/terrain` builders
 * (heightmap → mesh → `SceneMeshDefinition`) and bound to a `MeshRenderer` on
 * the terrain entity. Foliage layers with painted density payloads are
 * scattered deterministically, chunked into instanced draws and attached as
 * child entities of the terrain entity, so moving/rotating/deactivating the
 * terrain propagates to its vegetation through the normal hierarchy.
 *
 * The runtime is host-driven (`SceneTerrainRuntimeHost`) so it can run against
 * a `SceneAssetRuntime` in the scene kernel or against a minimal test double.
 */

const VERTEX_FLOAT_STRIDE = 8;
const VERTEX_BYTE_STRIDE = VERTEX_FLOAT_STRIDE * 4;
const DEFAULT_FOLIAGE_SEED_STRIDE = 7919;
const DEFAULT_FOLIAGE_CHUNK_SIZE = 25;
const FOLIAGE_RENDER_ORDER = 14;

const FOLIAGE_WHITE_TEXTURE_ID = 'axrone/terrain/foliage/white';
const FOLIAGE_CARD_MESH_ID = 'axrone/terrain/foliage/card';
const FOLIAGE_MATERIAL_PREFIX = 'axrone/terrain/foliage/material';

export const TERRAIN_SURFACE_MESH_PREFIX = 'axrone/terrain/surface';
export const TERRAIN_SURFACE_MATERIAL_PREFIX = 'axrone/terrain/material';
export const TERRAIN_SPLAT_TEXTURE_PREFIX = 'axrone/terrain/splat';
export const TERRAIN_LAYER_TEXTURE_PREFIX = 'axrone/terrain/layer';
export const TERRAIN_NORMAL_TEXTURE_PREFIX = 'axrone/terrain/normal';
export const TERRAIN_ORM_TEXTURE_PREFIX = 'axrone/terrain/orm';
export const TERRAIN_FOLIAGE_MESH_PREFIX = 'axrone/terrain/foliage/mesh';

/** Placeholder albedo colours per layer until real textures are supplied. */
const TERRAIN_LAYER_PLACEHOLDER_COLORS: readonly [number, number, number, number][] = [
    [0.42, 0.55, 0.32, 1],
    [0.52, 0.45, 0.34, 1],
    [0.5, 0.5, 0.52, 1],
    [0.9, 0.9, 0.88, 1],
];

/** Deterministic green-weighted tints per foliage layer. */
const FOLIAGE_LAYER_TINTS: readonly [number, number, number, number][] = [
    [0.32, 0.6, 0.28, 1],
    [0.24, 0.46, 0.22, 1],
    [0.62, 0.58, 0.3, 1],
    [0.66, 0.42, 0.56, 1],
];

export const createTerrainSurfaceMeshId = (entityId: string): string =>
    `${TERRAIN_SURFACE_MESH_PREFIX}/${entityId}`;
export const createTerrainSurfaceMaterialId = (entityId: string): string =>
    `${TERRAIN_SURFACE_MATERIAL_PREFIX}/${entityId}`;
export const createTerrainSplatTextureId = (entityId: string): string =>
    `${TERRAIN_SPLAT_TEXTURE_PREFIX}/${entityId}`;
export const createTerrainLayerTextureId = (entityId: string, layerIndex: number): string =>
    `${TERRAIN_LAYER_TEXTURE_PREFIX}/${entityId}/${layerIndex}`;
export const createTerrainNormalTextureId = (entityId: string, layerIndex: number): string =>
    `${TERRAIN_NORMAL_TEXTURE_PREFIX}/${entityId}/${layerIndex}`;
export const createTerrainOrmTextureId = (entityId: string, layerIndex: number): string =>
    `${TERRAIN_ORM_TEXTURE_PREFIX}/${entityId}/${layerIndex}`;
export const createTerrainFoliageMeshId = (entityId: string, layerIndex: number): string =>
    `${TERRAIN_FOLIAGE_MESH_PREFIX}/${entityId}/${layerIndex}`;
export const createTerrainFoliageMaterialId = (layerIndex: number): string =>
    `${FOLIAGE_MATERIAL_PREFIX}/${layerIndex % FOLIAGE_LAYER_TINTS.length}`;

export const resolveTerrainFoliageLayerSeed = (foliageSeed: number, layerIndex: number): number =>
    foliageSeed + layerIndex * DEFAULT_FOLIAGE_SEED_STRIDE;

export interface ResolvedTerrainHeightmap {
    readonly heightmap: TerrainHeightmap;
    readonly pending: boolean;
}

export interface ResolveTerrainHeightmapOptions {
    /**
     * Optional hook for `source: 'heightmap'` assets. Return a decoded
     * heightmap once the asset is available; while it returns null the runtime
     * renders a flat placeholder and retries on later syncs.
     */
    readonly resolveHeightmapAsset?: (
        assetPath: string,
        resolution: TerrainResolution
    ) => TerrainHeightmap | null;
    /**
     * Optional synchronous provider for external `TerrainData` asset documents
     * referenced by `terrain.terrainAsset`.
     */
    readonly resolveTerrainDataAsset?: (
        assetPath: string
    ) => TerrainDataDocument | null;
    /**
     * Optional hook notified whenever a terrain entity's heightfield collider
     * source should be created, updated, or removed (`source === null`).
     */
    readonly onHeightfieldChanged?: (
        entityId: string,
        entity: Entity,
        source: TerrainHeightfieldSource | null
    ) => void;
    readonly onWarning?: (message: string) => void;
}

/** Resolves the terrain component's height source into a live heightmap. */
export const resolveTerrainHeightmap = (
    terrain: Terrain,
    options: ResolveTerrainHeightmapOptions = {}
): ResolvedTerrainHeightmap => {
    const resolution = terrain.resolution;
    const descriptor = terrain.descriptor;

    if (terrain.source === 'sculpted' && isTerrainHeightDataPayload(terrain.heightData)) {
        try {
            const heights = decodeTerrainHeights(terrain.heightData, resolution);
            return {
                heightmap: TerrainHeightmap.fromRawHeights(resolution, heights),
                pending: false,
            };
        } catch (error) {
            options.onWarning?.(
                `Failed to decode sculpted terrain heights, using flat fallback: ${String(error)}`
            );
        }
    }

    if (terrain.source === 'noise') {
        return {
            heightmap: generateNoiseHeightmap(descriptor, terrain.noise),
            pending: false,
        };
    }

    if (terrain.source === 'heightmap' && terrain.heightmapAsset && options.resolveHeightmapAsset) {
        const resolved = options.resolveHeightmapAsset(terrain.heightmapAsset, resolution);
        if (resolved) {
            return { heightmap: resolved, pending: false };
        }
        return {
            heightmap: TerrainHeightmap.createFlat(resolution, 0),
            pending: true,
        };
    }

    return {
        heightmap: TerrainHeightmap.createFlat(resolution, 0),
        pending: false,
    };
};

/** Interleaves builder output into the single-buffer `SceneMeshDefinition` layout. */
export const buildTerrainMeshDefinition = (
    meshId: string,
    meshData: TerrainMeshData
): SceneMeshDefinition => {
    const vertices = new Float32Array(meshData.vertexCount * VERTEX_FLOAT_STRIDE);
    for (let vertexIndex = 0; vertexIndex < meshData.vertexCount; vertexIndex += 1) {
        const vertexOffset = vertexIndex * VERTEX_FLOAT_STRIDE;
        const tripleOffset = vertexIndex * 3;
        const pairOffset = vertexIndex * 2;
        vertices[vertexOffset] = meshData.positions[tripleOffset]!;
        vertices[vertexOffset + 1] = meshData.positions[tripleOffset + 1]!;
        vertices[vertexOffset + 2] = meshData.positions[tripleOffset + 2]!;
        vertices[vertexOffset + 3] = meshData.normals[tripleOffset]!;
        vertices[vertexOffset + 4] = meshData.normals[tripleOffset + 1]!;
        vertices[vertexOffset + 5] = meshData.normals[tripleOffset + 2]!;
        vertices[vertexOffset + 6] = meshData.uvs[pairOffset]!;
        vertices[vertexOffset + 7] = meshData.uvs[pairOffset + 1]!;
    }

    return {
        id: meshId,
        vertices,
        attributes: [
            { semantic: 'position', componentCount: 3, offset: 0, stride: VERTEX_BYTE_STRIDE },
            { semantic: 'normal', componentCount: 3, offset: 12, stride: VERTEX_BYTE_STRIDE },
            { semantic: 'uv0', componentCount: 2, offset: 24, stride: VERTEX_BYTE_STRIDE },
        ],
        indices: meshData.indices,
        vertexCount: meshData.vertexCount,
        topology: 'triangles',
    };
};

export const buildTerrainSurfaceMeshDefinition = (
    meshId: string,
    heightmap: TerrainHeightmap,
    descriptor: TerrainDescriptor,
    holes?: Uint8Array | null
): SceneMeshDefinition =>
    buildTerrainMeshDefinition(
        meshId,
        holes
            ? buildTerrainMeshWithHoles(heightmap, descriptor, holes)
            : buildTerrainMesh(heightmap, descriptor)
    );

export const resolveTerrainHoleMask = (
    terrain: Terrain,
    onWarning?: (message: string) => void
): Uint8Array | null => {
    if (!terrain.holeData || !isTerrainHoleDataPayload(terrain.holeData)) {
        return null;
    }
    try {
        return decodeTerrainHoleMask(terrain.holeData, terrain.resolution);
    } catch (error) {
        onWarning?.(`Failed to decode terrain holeData, ignoring holes: ${String(error)}`);
        return null;
    }
};

export const resolveTerrainSplatBuffer = (
    terrain: Terrain,
    onWarning?: (message: string) => void
): Uint8Array => {
    if (isTerrainSplatDataPayload(terrain.splatData)) {
        try {
            return decodeTerrainSplat(terrain.splatData, terrain.splatResolution);
        } catch (error) {
            onWarning?.(
                `Failed to decode terrain splat data, falling back to first layer: ${String(error)}`
            );
        }
    }

    return createTerrainSplatBuffer(terrain.splatResolution);
};

export const resolveTerrainFoliageDensityBuffer = (
    payload: string | undefined,
    resolution: TerrainSplatResolution,
    onWarning?: (message: string) => void
): Uint8Array => {
    if (payload && isTerrainFoliageDensityPayload(payload)) {
        try {
            return decodeTerrainFoliageDensity(payload, resolution);
        } catch (error) {
            onWarning?.(
                `Failed to decode terrain foliage density, using an empty layer: ${String(error)}`
            );
        }
    }

    return createTerrainFoliageDensityBuffer(resolution);
};

/** Deterministic scatter for one foliage layer; empty when unpainted. */
export const resolveTerrainFoliageInstances = (
    terrain: Terrain,
    heightmap: TerrainHeightmap,
    layerIndex: number,
    onWarning?: (message: string) => void
): readonly TerrainFoliageInstance[] => {
    const layer = terrain.foliageLayers[layerIndex];
    if (!layer) {
        return Object.freeze([]);
    }

    const payload = terrain.foliageData[layerIndex];
    if (!payload || !isTerrainFoliageDensityPayload(payload)) {
        return Object.freeze([]);
    }

    const density = resolveTerrainFoliageDensityBuffer(
        payload,
        terrain.splatResolution,
        onWarning
    );
    return scatterTerrainFoliage({
        heightmap,
        descriptor: terrain.descriptor,
        density,
        densityResolution: terrain.splatResolution,
        layer,
        seed: resolveTerrainFoliageLayerSeed(terrain.foliageSeed, layerIndex),
    });
};

const sourceMeshToTerrainMeshData = (source: TerrainFoliageSourceMesh): TerrainMeshData => ({
    positions: source.positions,
    normals: source.normals,
    uvs: source.uvs,
    indices: source.indices,
    vertexCount: source.positions.length / 3,
    triangleCount: source.indices.length / 3,
});

/** Host surface the terrain runtime uses to publish GPU resources and entities. */
export interface SceneTerrainRuntimeHost {
    readonly getEntitys: () => readonly Entity[];
    readonly createEntity: (name: string) => Entity;
    readonly hasShader: (id: string) => boolean;
    readonly registerShader: (definition: SceneShaderDefinition) => void;
    readonly hasMaterial: (id: string) => boolean;
    readonly createMaterial: (definition: SceneMaterialDefinition) => void;
    readonly hasMesh: (id: string) => boolean;
    readonly registerMesh: (definition: SceneMeshDefinition) => void;
    /** Must support synchronous texture sources (`color`, `checker`, `data`). */
    readonly registerTexture: (definition: SceneTextureDefinition) => void;
    readonly resolveHeightmapAsset?: (
        assetPath: string,
        resolution: TerrainResolution
    ) => TerrainHeightmap | null;
    /**
     * Optional synchronous provider for external `TerrainData` asset documents
     * referenced by `terrain.terrainAsset`.
     */
    readonly resolveTerrainDataAsset?: (
        assetPath: string
    ) => TerrainDataDocument | null;
    /**
     * Optional hook notified whenever a terrain entity's heightfield collider
     * source should be created, updated, or removed (`source === null`).
     */
    readonly onHeightfieldChanged?: (
        entityId: string,
        entity: Entity,
        source: TerrainHeightfieldSource | null
    ) => void;
    /**
     * Optional synchronous provider for real layer albedo textures (preloaded
     * `data` / `color` / `checker` sources). Returning null keeps the
     * deterministic placeholder colour for that layer.
     */
    readonly resolveLayerTextureSource?: (
        assetPath: string
    ) => SceneTextureDefinition['source'] | null;
    readonly resolveFoliageSourceMesh?: (
        assetPath: string
    ) => TerrainFoliageSourceMesh | null;
    readonly onWarning?: (message: string) => void;
}

export interface SceneTerrainRuntimeStats {
    readonly terrains: number;
    readonly surfacesBuilt: number;
    readonly materialsResolved: number;
    readonly foliageRebuilds: number;
    readonly foliageEntities: number;
    readonly collidersSynced: number;
}

export interface SceneTerrainRuntimeLike {
    sync(entities?: readonly Entity[]): SceneTerrainRuntimeStats;
}

/** Context injected by the scene composition (root scene entries). */
export interface SceneTerrainRuntimeFactoryContext {
    readonly world: World<any>;
    readonly assets: SceneAssetRuntime;
    readonly createEntity: (config?: EntityConfig) => Entity;
}

/** Default factory wiring the runtime to a scene kernel (`world` + assets). */
export const createSceneTerrainRuntime = (
    context: SceneTerrainRuntimeFactoryContext
): SceneTerrainRuntime =>
    new SceneTerrainRuntime({
        getEntitys: () => context.world.getAllEntities() as readonly Entity[],
        createEntity: (name) => context.createEntity({ name }),
        hasShader: (id) => context.assets.getShader(id) !== null,
        registerShader: (definition) => {
            context.assets.registerShader(definition);
        },
        hasMaterial: (id) => context.assets.hasMaterial(id),
        createMaterial: (definition) => {
            context.assets.createMaterial(definition);
        },
        hasMesh: (id) => context.assets.getMesh(id) !== null,
        registerMesh: (definition) => {
            context.assets.registerMesh(definition);
        },
        registerTexture: (definition) => {
            context.assets.registerTextureSync(definition);
        },
        onWarning: (message) => console.warn(`[axrone/terrain] ${message}`),
    });

interface TerrainEntityState {
    readonly entity: Entity;
    readonly entityId: string;
    geometryKey: string;
    materialKey: string;
    colliderKey: string;
    appliedTerrainAsset: string;
    lastHeightmap: TerrainHeightmap | null;
    lastHoleMask: Uint8Array | null;
    meshId: string;
    materialId: string | null;
    rendersSurface: boolean;
    createdRenderer: boolean;
    hasCollider: boolean;
    foliageEntities: Entity[];
}

const DEFAULT_CARD_SOURCE_MESH = createTerrainFoliageCardMesh();

export class SceneTerrainRuntime implements SceneTerrainRuntimeLike {
    private readonly _states = new Map<string, TerrainEntityState>();
    private _foliageBaseReady = false;
    private _lastStats: SceneTerrainRuntimeStats = Object.freeze({
        terrains: 0,
        surfacesBuilt: 0,
        materialsResolved: 0,
        foliageRebuilds: 0,
        foliageEntities: 0,
        collidersSynced: 0,
    });

    constructor(private readonly _host: SceneTerrainRuntimeHost) {}

    get stats(): SceneTerrainRuntimeStats {
        return this._lastStats;
    }

    /** Synchronizes every Terrain entity; safe to call once per frame. */
    sync(entities: readonly Entity[] = this._host.getEntitys()): SceneTerrainRuntimeStats {
        const seenEntityIds = new Set<string>();
        let terrains = 0;
        let surfacesBuilt = 0;
        let materialsResolved = 0;
        let foliageRebuilds = 0;
        let foliageEntities = 0;
        let collidersSynced = 0;

        for (const entity of entities) {
            if (entity.isDestroyed) {
                continue;
            }
            const terrain = entity.getComponent(Terrain);
            if (!terrain) {
                continue;
            }

            terrains += 1;
            const entityId = String(entity.id);
            seenEntityIds.add(entityId);
            let state = this._states.get(entityId);

            if (!entity.active) {
                if (state) {
                    for (const child of state.foliageEntities) {
                        if (!child.isDestroyed) {
                            child.active = false;
                        }
                    }
                    if (state.hasCollider) {
                        this._releaseHeightfieldCollider(state);
                        collidersSynced += 1;
                    }
                    foliageEntities += state.foliageEntities.length;
                }
                continue;
            }

            try {
                if (
                    terrain.terrainAsset &&
                    this._host.resolveTerrainDataAsset &&
                    (!state || state.appliedTerrainAsset !== terrain.terrainAsset)
                ) {
                    const terrainData = this._host.resolveTerrainDataAsset(terrain.terrainAsset);
                    if (terrainData) {
                        terrain.applyTerrainData(terrainData);
                        if (state) {
                            state.appliedTerrainAsset = terrain.terrainAsset;
                        }
                    }
                }

                const assetHeightmap = this._resolveHeightmapAsset(terrain);
                const pending =
                    terrain.source === 'heightmap' &&
                    Boolean(terrain.heightmapAsset) &&
                    Boolean(this._host.resolveHeightmapAsset) &&
                    assetHeightmap === null;
                const geometryKey = JSON.stringify([
                    terrain.dataVersion,
                    terrain.source,
                    terrain.width,
                    terrain.length,
                    terrain.maxHeight,
                    terrain.resolution,
                    terrain.splatResolution,
                    terrain.holeData.length,
                    terrain.foliageWindStrength,
                    pending ? 'pending' : 'ready',
                    assetHeightmap ? 'asset' : 'none',
                ]);
                const overrideMaterialId =
                    terrain.materialId && this._host.hasMaterial(terrain.materialId)
                        ? terrain.materialId
                        : null;
                const materialKey = JSON.stringify([geometryKey, overrideMaterialId ?? '']);

                const meshExists = state ? this._host.hasMesh(state.meshId) : false;
                const needsGeometry = !state || state.geometryKey !== geometryKey || !meshExists;
                const needsMaterial = !state || state.materialKey !== materialKey;

                if (needsGeometry) {
                    const heightmap =
                        terrain.source === 'heightmap' && terrain.heightmapAsset
                            ? assetHeightmap ??
                              TerrainHeightmap.createFlat(terrain.resolution, 0)
                            : resolveTerrainHeightmap(terrain).heightmap;
                    const holeMask = resolveTerrainHoleMask(terrain, this._host.onWarning);
                    const meshId = state?.meshId ?? createTerrainSurfaceMeshId(entityId);
                    this._host.registerMesh(
                        buildTerrainSurfaceMeshDefinition(meshId, heightmap, terrain.descriptor, holeMask)
                    );
                    surfacesBuilt += 1;

                    if (!state) {
                        state = {
                            entity,
                            entityId,
                            geometryKey,
                            materialKey: '',
                            colliderKey: '',
                            appliedTerrainAsset: terrain.terrainAsset,
                            lastHeightmap: null,
                            lastHoleMask: null,
                            meshId,
                            materialId: null,
                            rendersSurface: false,
                            createdRenderer: false,
                            hasCollider: false,
                            foliageEntities: [],
                        };
                        this._states.set(entityId, state);
                    }
                    state.meshId = meshId;
                    state.lastHeightmap = heightmap;
                    state.lastHoleMask = holeMask;

                    // Foliage derives from the same heightmap + density data;
                    // rebuild only when the geometry/foliage inputs changed.
                    this._destroyFoliageEntities(state);
                    foliageRebuilds += this._syncFoliage(entity, terrain, heightmap, entityId, state);
                    // Only record the key after every derived artifact
                    // succeeded, so a transient failure is retried next sync.
                    state.geometryKey = geometryKey;
                }
                if (!state) {
                    continue;
                }

                if (needsGeometry || needsMaterial) {
                    const materialId = this._resolveSurfaceMaterial(entityId, terrain);
                    materialsResolved += 1;
                    this._bindSurfaceRenderer(entity, state, materialId);
                    state.materialKey = materialKey;
                } else if (state) {
                    this._syncFoliageActivity(entity, state);
                }

                if (this._syncHeightfieldCollider(state, terrain)) {
                    collidersSynced += 1;
                }

                if (state) {
                    foliageEntities += state.foliageEntities.length;
                }
            } catch (error) {
                this._host.onWarning?.(
                    `Failed to sync terrain entity '${entityId}': ${String(error)}`
                );
            }
        }

        // Clean up state for entities that lost their Terrain component or
        // were destroyed.
        for (const [entityId, state] of [...this._states]) {
            if (seenEntityIds.has(entityId)) {
                continue;
            }
            this._destroyFoliageEntities(state);
            this._releaseHeightfieldCollider(state);
            this._detachSurfaceRenderer(state);
            this._states.delete(entityId);
        }

        this._lastStats = Object.freeze({
            terrains,
            surfacesBuilt,
            materialsResolved,
            foliageRebuilds,
            foliageEntities,
            collidersSynced,
        });
        return this._lastStats;
    }

    /** Destroys generated foliage entities and releases runtime bookkeeping. */
    dispose(): void {
        for (const [, state] of this._states) {
            this._destroyFoliageEntities(state);
            this._releaseHeightfieldCollider(state);
            this._detachSurfaceRenderer(state);
        }
        this._states.clear();
    }

    private _resolveHeightmapAsset(terrain: Terrain): TerrainHeightmap | null {
        if (
            terrain.source !== 'heightmap' ||
            !terrain.heightmapAsset ||
            !this._host.resolveHeightmapAsset
        ) {
            return null;
        }
        return this._host.resolveHeightmapAsset(terrain.heightmapAsset, terrain.resolution);
    }

    private _resolveSurfaceMaterial(entityId: string, terrain: Terrain): string {
        if (terrain.materialId && this._host.hasMaterial(terrain.materialId)) {
            return terrain.materialId;
        }

        if (!this._host.hasShader(DEFAULT_TERRAIN_SPLAT_SHADER_ID)) {
            this._host.registerShader(createTerrainSplatShaderDefinition());
        }

        const splatResolution = terrain.splatResolution;
        const splat = resolveTerrainSplatBuffer(terrain, this._host.onWarning);
        const splatTextureId = createTerrainSplatTextureId(entityId);
        this._host.registerTexture({
            id: splatTextureId,
            source: {
                kind: 'data',
                width: splatResolution,
                height: splatResolution,
                data: Array.from(splat),
                channels: 4,
            },
            generateMipmaps: false,
        });

        const tiling: [number, number, number, number] = [8, 8, 8, 8];
        const roughness: [number, number, number, number] = [0.85, 0.85, 0.85, 0.85];
        const normalStrength: [number, number, number, number] = [1, 1, 1, 1];
        let blendContrastSum = 0;
        let blendContrastCount = 0;
        const layerTextureIds: string[] = [];
        const normalTextureIds: string[] = [];
        const ormTextureIds: string[] = [];
        for (let layerIndex = 0; layerIndex < 4; layerIndex += 1) {
            const layer = terrain.layers[layerIndex];
            tiling[layerIndex] = layer?.tiling ?? 8;
            if (layer?.roughness !== undefined && Number.isFinite(layer.roughness)) {
                roughness[layerIndex] = Math.max(0.04, Math.min(1, layer.roughness));
            }
            if (layer?.normalStrength !== undefined && Number.isFinite(layer.normalStrength)) {
                normalStrength[layerIndex] = Math.max(0, Math.min(2, layer.normalStrength));
            }
            if (layer?.blendContrast !== undefined && Number.isFinite(layer.blendContrast)) {
                blendContrastSum += layer.blendContrast;
                blendContrastCount += 1;
            }
            const textureId = createTerrainLayerTextureId(entityId, layerIndex);
            let source: SceneTextureDefinition['source'] = {
                kind: 'color',
                color: TERRAIN_LAYER_PLACEHOLDER_COLORS[layerIndex]!,
            };
            if (layer?.textureAsset && this._host.resolveLayerTextureSource) {
                const resolved = this._host.resolveLayerTextureSource(layer.textureAsset);
                if (resolved) {
                    source = resolved;
                }
            }
            try {
                this._host.registerTexture({ id: textureId, source });
            } catch (error) {
                this._host.onWarning?.(
                    `Layer texture '${layer?.textureAsset ?? textureId}' is not synchronously uploadable, using placeholder: ${String(error)}`
                );
                this._host.registerTexture({
                    id: textureId,
                    source: {
                        kind: 'color',
                        color: TERRAIN_LAYER_PLACEHOLDER_COLORS[layerIndex]!,
                    },
                });
            }
            layerTextureIds.push(textureId);

            const registerAuxTexture = (
                textureId: string,
                asset: string | undefined,
                fallbackData: readonly number[],
                label: string
            ): void => {
                const fallbackSource: SceneTextureDefinition['source'] = {
                    kind: 'data',
                    width: 1,
                    height: 1,
                    data: [...fallbackData],
                    channels: 4,
                };
                let source: SceneTextureDefinition['source'] = fallbackSource;
                if (asset && this._host.resolveLayerTextureSource) {
                    const resolved = this._host.resolveLayerTextureSource(asset);
                    if (resolved) {
                        source = resolved;
                    }
                }
                try {
                    this._host.registerTexture({ id: textureId, source });
                } catch (error) {
                    this._host.onWarning?.(
                        `${label} texture '${asset ?? textureId}' is not synchronously uploadable, using placeholder: ${String(error)}`
                    );
                    this._host.registerTexture({ id: textureId, source: fallbackSource, generateMipmaps: false });
                }
            };

            const normalTextureId = createTerrainNormalTextureId(entityId, layerIndex);
            registerAuxTexture(
                normalTextureId,
                layer?.normalTextureAsset,
                [128, 128, 255, 255],
                'Layer normal'
            );
            normalTextureIds.push(normalTextureId);

            const ormTextureId = createTerrainOrmTextureId(entityId, layerIndex);
            registerAuxTexture(ormTextureId, layer?.ormTextureAsset, [255, 255, 0, 255], 'Layer ORM');
            ormTextureIds.push(ormTextureId);
        }

        const mixContrast =
            blendContrastCount > 0
                ? Math.max(0.04, Math.min(0.8, blendContrastSum / blendContrastCount))
                : 0.22;
        const materialId = createTerrainSurfaceMaterialId(entityId);
        this._host.createMaterial({
            id: materialId,
            shaderId: DEFAULT_TERRAIN_SPLAT_SHADER_ID,
            uniforms: {
                u_LayerTiling: tiling,
                u_LayerCount: Math.max(terrain.layers.length, 1),
                u_MixContrast: mixContrast,
                u_LayerRoughness: roughness,
                u_LayerNormalStrength: normalStrength,
            },
            textures: {
                u_SplatMap: splatTextureId,
                u_LayerMap0: layerTextureIds[0]!,
                u_LayerMap1: layerTextureIds[1]!,
                u_LayerMap2: layerTextureIds[2]!,
                u_LayerMap3: layerTextureIds[3]!,
                u_NormalMap0: normalTextureIds[0]!,
                u_NormalMap1: normalTextureIds[1]!,
                u_NormalMap2: normalTextureIds[2]!,
                u_NormalMap3: normalTextureIds[3]!,
                u_OrmMap0: ormTextureIds[0]!,
                u_OrmMap1: ormTextureIds[1]!,
                u_OrmMap2: ormTextureIds[2]!,
                u_OrmMap3: ormTextureIds[3]!,
            },
        });
        return materialId;
    }

    private _bindSurfaceRenderer(
        entity: Entity,
        state: TerrainEntityState,
        materialId: string
    ): void {
        const existing = entity.getComponent(MeshRenderer);
        if (existing) {
            const isManaged =
                state.createdRenderer ||
                existing.meshId === state.meshId ||
                existing.meshId === null;
            if (!isManaged) {
                // Respect an explicitly authored renderer that already points
                // at a different mesh; the generated terrain resources remain
                // available by id for manual binding.
                state.rendersSurface = false;
                state.materialId = materialId;
                return;
            }
            existing.meshId = state.meshId;
            existing.materialId = materialId;
            state.rendersSurface = true;
            state.materialId = materialId;
            return;
        }

        entity.addComponent(MeshRenderer, {
            meshId: state.meshId,
            materialId,
            receiveLighting: true,
            visible: true,
        });
        state.createdRenderer = true;
        state.rendersSurface = true;
        state.materialId = materialId;
    }

    private _detachSurfaceRenderer(state: TerrainEntityState): void {
        if (!state.createdRenderer || state.entity.isDestroyed) {
            return;
        }
        const renderer = state.entity.getComponent(MeshRenderer);
        if (renderer && renderer.meshId === state.meshId) {
            state.entity.removeComponent(MeshRenderer);
        }
    }

    private _syncHeightfieldCollider(state: TerrainEntityState, terrain: Terrain): boolean {
        if (!this._host.onHeightfieldChanged) {
            return false;
        }

        const nextKey = terrain.generateCollider ? state.geometryKey : 'disabled';
        if (state.colliderKey === nextKey && state.hasCollider === terrain.generateCollider) {
            return false;
        }

        if (!terrain.generateCollider) {
            this._releaseHeightfieldCollider(state);
            state.colliderKey = nextKey;
            return true;
        }

        if (!state.lastHeightmap) {
            return false;
        }

        const source = createTerrainHeightfieldSource(
            state.lastHeightmap,
            terrain.descriptor,
            state.lastHoleMask
        );
        this._host.onHeightfieldChanged(state.entityId, state.entity, source);
        state.colliderKey = nextKey;
        state.hasCollider = true;
        return true;
    }

    private _releaseHeightfieldCollider(state: TerrainEntityState): void {
        if (!this._host.onHeightfieldChanged || !state.hasCollider) {
            return;
        }
        this._host.onHeightfieldChanged(state.entityId, state.entity, null);
        state.hasCollider = false;
        state.colliderKey = 'disabled';
    }

    private _destroyFoliageEntities(state: TerrainEntityState): void {
        for (const child of state.foliageEntities) {
            if (!child.isDestroyed) {
                try {
                    child.destroy();
                } catch {
                    // World teardown may already be destroying the hierarchy.
                }
            }
        }
        state.foliageEntities.length = 0;
    }

    private _syncFoliageActivity(entity: Entity, state: TerrainEntityState): void {
        for (const child of state.foliageEntities) {
            if (child.isDestroyed) {
                continue;
            }
            if (child.parent !== entity) {
                child.setParent(entity);
            }
            if (child.active !== entity.active) {
                child.active = entity.active;
            }
        }
    }

    private _ensureFoliageResources(): void {
        if (!this._host.hasShader(DEFAULT_TERRAIN_FOLIAGE_SHADER_ID)) {
            this._host.registerShader(createTerrainFoliageShaderDefinition());
        }
        if (this._foliageBaseReady) {
            return;
        }

        this._host.registerTexture({
            id: FOLIAGE_WHITE_TEXTURE_ID,
            source: {
                kind: 'data',
                width: 1,
                height: 1,
                channels: 4,
                data: [255, 255, 255, 255],
            },
            generateMipmaps: false,
        });
        if (!this._host.hasMesh(FOLIAGE_CARD_MESH_ID)) {
            this._host.registerMesh(
                buildTerrainMeshDefinition(
                    FOLIAGE_CARD_MESH_ID,
                    sourceMeshToTerrainMeshData(DEFAULT_CARD_SOURCE_MESH)
                )
            );
        }
        for (let layerIndex = 0; layerIndex < FOLIAGE_LAYER_TINTS.length; layerIndex += 1) {
            const materialId = createTerrainFoliageMaterialId(layerIndex);
            if (!this._host.hasMaterial(materialId)) {
                this._host.createMaterial({
                    id: materialId,
                    shaderId: DEFAULT_TERRAIN_FOLIAGE_SHADER_ID,
                    uniforms: {
                        u_TintColor: FOLIAGE_LAYER_TINTS[layerIndex]!,
                        u_UseAlbedo: false,
                    },
                    textures: { u_Albedo: FOLIAGE_WHITE_TEXTURE_ID },
                });
            }
        }
        this._foliageBaseReady = true;
    }

    private _syncFoliage(
        entity: Entity,
        terrain: Terrain,
        heightmap: TerrainHeightmap,
        entityId: string,
        state: TerrainEntityState
    ): number {
        if (terrain.foliageLayers.length === 0) {
            return 0;
        }

        this._ensureFoliageResources();
        let rebuilds = 0;

        for (
            let layerIndex = 0;
            layerIndex < terrain.foliageLayers.length;
            layerIndex += 1
        ) {
            const layer = terrain.foliageLayers[layerIndex]!;
            const instances = resolveTerrainFoliageInstances(
                terrain,
                heightmap,
                layerIndex,
                this._host.onWarning
            );
            if (instances.length === 0) {
                continue;
            }

            let meshId = FOLIAGE_CARD_MESH_ID;
            if (layer.meshAsset && this._host.resolveFoliageSourceMesh) {
                const sourceMesh = this._host.resolveFoliageSourceMesh(layer.meshAsset);
                if (sourceMesh) {
                    meshId = createTerrainFoliageMeshId(entityId, layerIndex);
                    this._host.registerMesh(
                        buildTerrainMeshDefinition(
                            meshId,
                            sourceMeshToTerrainMeshData(sourceMesh)
                        )
                    );
                }
            }

            const chunks = buildTerrainFoliageInstanceChunks(instances, {
                chunkSize: DEFAULT_FOLIAGE_CHUNK_SIZE,
                alignToNormal: layer.alignToNormal,
                rowMajor: true,
            });
            const lod0 = Math.max(5, layer.lod0Distance ?? 45);
            const lod1 = Math.max(lod0 + 5, layer.lod1Distance ?? 110);
            const cullDist = Math.max(lod1 + 10, layer.cullDistance ?? 220);
            const materialId = `${FOLIAGE_MATERIAL_PREFIX}/${entityId}/${layerIndex}`;
            const defaultTint =
                FOLIAGE_LAYER_TINTS[layerIndex % FOLIAGE_LAYER_TINTS.length]!;
            this._host.createMaterial({
                id: materialId,
                shaderId: DEFAULT_TERRAIN_FOLIAGE_SHADER_ID,
                uniforms: {
                    u_TintColor: defaultTint,
                    u_UseAlbedo: false,
                    u_WindStrength: terrain.foliageWindStrength,
                    u_FoliageLodRange: [lod0, lod1, cullDist],
                },
                textures: { u_Albedo: FOLIAGE_WHITE_TEXTURE_ID },
            });

            for (const chunk of chunks) {
                const child = this._host.createEntity(
                    `axrone:terrain-foliage:${entityId}:${layerIndex}:${chunk.chunkX}:${chunk.chunkZ}`
                );
                try {
                    if (!child.hasComponent(Transform)) {
                        child.addComponent(Transform);
                    }
                    child.addComponent(MeshRenderer, {
                        meshId,
                        materialId,
                        receiveLighting: true,
                        visible: true,
                        renderOrder: FOLIAGE_RENDER_ORDER,
                        instanceMatrices: chunk.matrices,
                    });
                    child.setParent(entity);
                    child.active = entity.active;
                } catch (error) {
                    if (!child.isDestroyed) {
                        child.destroy();
                    }
                    throw error;
                }
                state.foliageEntities.push(child);
            }
            rebuilds += 1;
        }

        return rebuilds;
    }
}
