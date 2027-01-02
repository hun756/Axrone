import { describe, expect, it } from 'vitest';
import { Entity, Transform, World } from '@axrone/ecs-runtime';
import {
    createTerrainDataDocument,
    encodeTerrainFoliageDensity,
    encodeTerrainHeights,
    TerrainHeightmap,
    buildTerrainMesh,
    type TerrainHeightfieldSource,
} from '@axrone/terrain';
import { MeshRenderer } from '../components/mesh-renderer';
import { Terrain } from '../components/terrain';
import { DEFAULT_TERRAIN_FOLIAGE_SHADER_ID } from '../terrain-foliage-shader';
import { DEFAULT_TERRAIN_SPLAT_SHADER_ID } from '../terrain-splat-shader';
import {
    SceneTerrainRuntime,
    buildTerrainSurfaceMeshDefinition,
    createTerrainFoliageMaterialId,
    createTerrainLayerTextureId,
    createTerrainNormalTextureId,
    createTerrainOrmTextureId,
    createTerrainSplatTextureId,
    createTerrainSurfaceMaterialId,
    createTerrainSurfaceMeshId,
    type SceneTerrainRuntimeHost,
} from '../terrain-runtime';
import type {
    SceneMaterialDefinition,
    SceneMeshDefinition,
    SceneShaderDefinition,
    SceneTextureDefinition,
} from '../types';

const createHarness = () => {
    const world = new World({ Transform, Terrain, MeshRenderer } as any);
    const shaders = new Map<string, SceneShaderDefinition>();
    const materials = new Map<string, SceneMaterialDefinition>();
    const meshes = new Map<string, SceneMeshDefinition>();
    const textures = new Map<string, SceneTextureDefinition>();
    const warnings: string[] = [];
    const host: SceneTerrainRuntimeHost = {
        getEntitys: () => world.getAllEntities(),
        createEntity: (name) => new Entity(world, { name }),
        hasShader: (id) => shaders.has(id),
        registerShader: (definition) => {
            shaders.set(definition.id, definition);
        },
        hasMaterial: (id) => materials.has(id),
        createMaterial: (definition) => {
            materials.set(definition.id, definition);
        },
        hasMesh: (id) => meshes.has(id),
        registerMesh: (definition) => {
            meshes.set(definition.id, definition);
        },
        registerTexture: (definition) => {
            textures.set(definition.id, definition);
        },
        onWarning: (message) => warnings.push(message),
    };
    return {
        world,
        shaders,
        materials,
        meshes,
        textures,
        warnings,
        runtime: new SceneTerrainRuntime(host),
    };
};

const createTerrainEntity = (
    world: World<any>,
    config: ConstructorParameters<typeof Terrain>[0] = {}
) => {
    const entity = new Entity(world, { name: 'terrain' });
    const terrain = entity.addComponent(Terrain, {
        source: 'noise',
        resolution: 33,
        width: 20,
        length: 20,
        maxHeight: 4,
        noise: { seed: 7, octaves: 2 },
        ...config,
    });
    return { entity, terrain };
};

describe('SceneTerrainRuntime', () => {
    it('builds and registers a surface mesh, default material and renderer from a Terrain component', () => {
        const harness = createHarness();
        const { entity } = createTerrainEntity(harness.world);
        const entityId = String(entity.id);

        const stats = harness.runtime.sync();

        expect(stats).toEqual({
            terrains: 1,
            surfacesBuilt: 1,
            materialsResolved: 1,
            foliageRebuilds: 0,
            foliageEntities: 0,
            collidersSynced: 0,
        });
        expect(harness.warnings).toEqual([]);

        const meshId = createTerrainSurfaceMeshId(entityId);
        const mesh = harness.meshes.get(meshId);
        expect(mesh).toBeDefined();
        expect(mesh!.vertexCount).toBe(33 * 33);
        expect(mesh!.indices).toHaveLength(32 * 32 * 6);
        expect(mesh!.attributes).toEqual([
            { semantic: 'position', componentCount: 3, offset: 0, stride: 32 },
            { semantic: 'normal', componentCount: 3, offset: 12, stride: 32 },
            { semantic: 'uv0', componentCount: 2, offset: 24, stride: 32 },
        ]);

        expect(harness.shaders.has(DEFAULT_TERRAIN_SPLAT_SHADER_ID)).toBe(true);
        const materialId = createTerrainSurfaceMaterialId(entityId);
        const material = harness.materials.get(materialId);
        expect(material).toBeDefined();
        expect(material!.shaderId).toBe(DEFAULT_TERRAIN_SPLAT_SHADER_ID);
        expect(material!.uniforms).toEqual({
            u_LayerTiling: [8, 8, 8, 8],
            u_LayerCount: 1,
            u_MixContrast: 0.22,
            u_LayerRoughness: [0.85, 0.85, 0.85, 0.85],
            u_LayerNormalStrength: [1, 1, 1, 1],
        });
        expect(material!.textures).toEqual({
            u_SplatMap: createTerrainSplatTextureId(entityId),
            u_LayerMap0: createTerrainLayerTextureId(entityId, 0),
            u_LayerMap1: createTerrainLayerTextureId(entityId, 1),
            u_LayerMap2: createTerrainLayerTextureId(entityId, 2),
            u_LayerMap3: createTerrainLayerTextureId(entityId, 3),
            u_NormalMap0: createTerrainNormalTextureId(entityId, 0),
            u_NormalMap1: createTerrainNormalTextureId(entityId, 1),
            u_NormalMap2: createTerrainNormalTextureId(entityId, 2),
            u_NormalMap3: createTerrainNormalTextureId(entityId, 3),
            u_OrmMap0: createTerrainOrmTextureId(entityId, 0),
            u_OrmMap1: createTerrainOrmTextureId(entityId, 1),
            u_OrmMap2: createTerrainOrmTextureId(entityId, 2),
            u_OrmMap3: createTerrainOrmTextureId(entityId, 3),
        });

        const splat = harness.textures.get(createTerrainSplatTextureId(entityId));
        expect(splat).toBeDefined();
        expect(splat!.source).toMatchObject({ kind: 'data', width: 128, height: 128, channels: 4 });
        expect(harness.textures.get(createTerrainLayerTextureId(entityId, 0))!.source.kind).toBe(
            'color'
        );
        expect(harness.textures.get(createTerrainNormalTextureId(entityId, 0))).toBeDefined();
        expect(harness.textures.get(createTerrainOrmTextureId(entityId, 0))).toBeDefined();
        expect(harness.textures.get(createTerrainNormalTextureId(entityId, 0))!.source.kind).toBe(
            'data'
        );
        expect(harness.textures.get(createTerrainOrmTextureId(entityId, 0))!.source.kind).toBe(
            'data'
        );

        const renderer = entity.getComponent(MeshRenderer);
        expect(renderer).toBeDefined();
        expect(renderer!.meshId).toBe(meshId);
        expect(renderer!.materialId).toBe(materialId);
        expect(renderer!.receiveLighting).toBe(true);
        expect(renderer!.visible).toBe(true);
    });

    it('is idempotent when nothing changed and rebuilds on terrain data changes', () => {
        const harness = createHarness();
        const { entity, terrain } = createTerrainEntity(harness.world);
        const entityId = String(entity.id);
        const meshId = createTerrainSurfaceMeshId(entityId);

        harness.runtime.sync();
        const firstMesh = harness.meshes.get(meshId);

        const second = harness.runtime.sync();
        expect(second).toEqual({
            terrains: 1,
            surfacesBuilt: 0,
            materialsResolved: 0,
            foliageRebuilds: 0,
            foliageEntities: 0,
            collidersSynced: 0,
        });
        expect(harness.meshes.get(meshId)).toBe(firstMesh);

        terrain.noise = { seed: 99, octaves: 2 };
        const third = harness.runtime.sync();
        expect(third.surfacesBuilt).toBe(1);
        expect(third.materialsResolved).toBe(1);
        expect(harness.meshes.get(meshId)).not.toBe(firstMesh);
        expect(harness.meshes.get(meshId)!.vertices).not.toEqual(firstMesh!.vertices);
        expect(harness.warnings).toEqual([]);
    });

    it('respects an existing material override and updates the managed renderer', () => {
        const harness = createHarness();
        const { entity, terrain } = createTerrainEntity(harness.world);
        const entityId = String(entity.id);

        harness.runtime.sync();
        harness.materials.set('custom/terrain-material', {
            id: 'custom/terrain-material',
            shaderId: 'custom/shader',
        });
        terrain.materialId = 'custom/terrain-material';

        const stats = harness.runtime.sync();
        expect(stats.surfacesBuilt).toBe(0);
        expect(stats.materialsResolved).toBe(1);
        expect(entity.getComponent(MeshRenderer)!.materialId).toBe('custom/terrain-material');
        // Default generated material stays available for later fallback.
        expect(harness.materials.has(createTerrainSurfaceMaterialId(entityId))).toBe(true);
    });

    it('decodes sculpted height payloads into the terrain surface', () => {
        const harness = createHarness();
        const flatHalf = new Float32Array(33 * 33).fill(0.5);
        const { entity } = createTerrainEntity(harness.world, {
            source: 'sculpted',
            heightData: encodeTerrainHeights(flatHalf),
            maxHeight: 6,
        });
        const entityId = String(entity.id);

        harness.runtime.sync();
        const mesh = harness.meshes.get(createTerrainSurfaceMeshId(entityId))!;
        const vertices = mesh.vertices as Float32Array;
        for (let index = 0; index < mesh.vertexCount; index += 1) {
            expect(vertices[index * 8 + 1]).toBeCloseTo(3, 3);
        }
    });

    it('builds deterministic instanced foliage child entities from painted density layers', () => {
        const harness = createHarness();
        const resolution = 64;
        const density = new Uint8Array(resolution * resolution).fill(255);
        const { entity } = createTerrainEntity(harness.world, {
            splatResolution: resolution,
            foliageSeed: 123,
            foliageLayers: [
                {
                    id: 'grass',
                    density: 0.5,
                    minScale: 0.5,
                    maxScale: 1,
                    alignToNormal: false,
                    maxSlopeDeg: 90,
                },
            ],
            foliageData: [encodeTerrainFoliageDensity(density)],
        });
        const entityId = String(entity.id);

        const stats = harness.runtime.sync();
        expect(stats.foliageRebuilds).toBe(1);
        expect(stats.foliageEntities).toBeGreaterThan(0);
        expect(harness.warnings).toEqual([]);
        expect(harness.shaders.has(DEFAULT_TERRAIN_FOLIAGE_SHADER_ID)).toBe(true);
        const foliageMatId = `axrone/terrain/foliage/material/${entityId}/0`;
        expect(harness.materials.has(foliageMatId)).toBe(true);
        expect(harness.materials.get(foliageMatId)?.uniforms).toMatchObject({
            u_WindStrength: 0.08,
            u_FoliageLodRange: [45, 110, 220],
        });

        const foliageEntities = harness.world
            .getAllEntities()
            .filter((candidate) => candidate.id !== entity.id);
        expect(foliageEntities).toHaveLength(stats.foliageEntities);
        for (const child of foliageEntities) {
            expect(child.parent).toBe(entity);
            expect(child.active).toBe(true);
            const renderer = child.getComponent(MeshRenderer);
            expect(renderer).toBeDefined();
            expect(renderer!.materialId).toBe(foliageMatId);
            expect(renderer!.meshId).toBe('axrone/terrain/foliage/card');
            expect(renderer!.instanceMatrices).toBeInstanceOf(Float32Array);
            expect(renderer!.instanceMatrices!.length % 16).toBe(0);
        }
        const totalInstances = foliageEntities.reduce(
            (total, child) => total + child.getComponent(MeshRenderer)!.instanceMatrices!.length / 16,
            0
        );
        expect(totalInstances).toBeGreaterThan(0);

        // Deactivating the terrain propagates to its foliage without rebuilding.
        entity.active = false;
        const inactive = harness.runtime.sync();
        expect(inactive.foliageRebuilds).toBe(0);
        expect(foliageEntities.every((child) => child.active === false)).toBe(true);

        entity.active = true;
        harness.runtime.sync();
        expect(foliageEntities.every((child) => child.active === true)).toBe(true);
    });

    it('cleans up generated foliage entities and owned renderers when Terrain is removed', () => {
        const harness = createHarness();
        const resolution = 64;
        const density = new Uint8Array(resolution * resolution).fill(255);
        const { entity } = createTerrainEntity(harness.world, {
            splatResolution: resolution,
            foliageLayers: [{ id: 'grass', density: 1, maxSlopeDeg: 90 }],
            foliageData: [encodeTerrainFoliageDensity(density)],
        });

        harness.runtime.sync();
        const foliageEntities = harness.world
            .getAllEntities()
            .filter((candidate) => candidate.id !== entity.id);
        expect(foliageEntities.length).toBeGreaterThan(0);
        expect(entity.getComponent(MeshRenderer)).toBeDefined();

        entity.removeComponent(Terrain);
        harness.runtime.sync();

        expect(foliageEntities.every((child) => child.isDestroyed)).toBe(true);
        expect(entity.getComponent(MeshRenderer)).toBeUndefined();
    });

    it('leaves an explicitly authored foreign MeshRenderer untouched', () => {
        const harness = createHarness();
        const entity = new Entity(harness.world, { name: 'terrain-with-manual-renderer' });
        entity.addComponent(Terrain, { source: 'noise', resolution: 33 });
        const customRenderer = entity.addComponent(MeshRenderer, {
            meshId: 'custom/manual-mesh',
            materialId: 'custom/manual-material',
        });

        harness.runtime.sync();

        expect(entity.getComponent(MeshRenderer)).toBe(customRenderer);
        expect(customRenderer.meshId).toBe('custom/manual-mesh');
        expect(customRenderer.materialId).toBe('custom/manual-material');
        // Generated resources are still registered for manual consumption.
        expect(harness.meshes.has(createTerrainSurfaceMeshId(String(entity.id)))).toBe(true);
        expect(harness.materials.has(createTerrainSurfaceMaterialId(String(entity.id)))).toBe(true);
    });

    it('builds the same surface mesh definition as the direct @axrone/terrain pipeline', () => {
        const descriptor = { width: 10, length: 6, maxHeight: 2, resolution: 33 as const };
        const heightmap = TerrainHeightmap.createFlat(33, 0.25);
        const definition = buildTerrainSurfaceMeshDefinition('mesh:test', heightmap, descriptor);
        const expected = buildTerrainMesh(heightmap, descriptor);

        expect(definition.vertexCount).toBe(expected.vertexCount);
        expect(definition.indices).toEqual(expected.indices);
        const vertices = definition.vertices as Float32Array;
        for (let index = 0; index < expected.vertexCount; index += 1) {
            expect(vertices[index * 8]).toBeCloseTo(expected.positions[index * 3]!);
            expect(vertices[index * 8 + 1]).toBeCloseTo(expected.positions[index * 3 + 1]!);
            expect(vertices[index * 8 + 2]).toBeCloseTo(expected.positions[index * 3 + 2]!);
            expect(vertices[index * 8 + 3]).toBeCloseTo(expected.normals[index * 3]!);
            expect(vertices[index * 8 + 6]).toBeCloseTo(expected.uvs[index * 2]!);
            expect(vertices[index * 8 + 7]).toBeCloseTo(expected.uvs[index * 2 + 1]!);
        }
    });

    it('hydrates from external TerrainData assets and syncs heightfield collider lifecycle', () => {
        const world = new World({ Transform, Terrain, MeshRenderer } as any);
        const terrainData = createTerrainDataDocument({
            source: 'flat',
            width: 64,
            length: 48,
            maxHeight: 12,
            resolution: 33,
        });
        const colliderEvents: Array<TerrainHeightfieldSource | null> = [];
        const runtime = new SceneTerrainRuntime({
            getEntitys: () => world.getAllEntities() as readonly Entity[],
            createEntity: (name) => new Entity(world, { name }),
            hasShader: () => true,
            registerShader: () => {},
            hasMaterial: () => true,
            createMaterial: () => {},
            hasMesh: () => true,
            registerMesh: () => {},
            registerTexture: () => {},
            resolveTerrainDataAsset: (path) =>
                path === 'Terrains/main.terrain.json' ? terrainData : null,
            onHeightfieldChanged: (_entityId, _entity, source) => {
                colliderEvents.push(source);
            },
        });

        const entity = new Entity(world, { name: 'asset-terrain' });
        const terrain = entity.addComponent(Terrain, {
            terrainAsset: 'Terrains/main.terrain.json',
            generateCollider: true,
        });

        const first = runtime.sync();
        expect(first.collidersSynced).toBe(1);
        expect(terrain.width).toBe(64);
        expect(terrain.length).toBe(48);
        expect(terrain.maxHeight).toBe(12);
        expect(terrain.resolution).toBe(33);
        expect(colliderEvents).toHaveLength(1);
        expect(colliderEvents[0]).not.toBeNull();
        expect(colliderEvents[0]!.width).toBe(33);

        // Second sync without changes should not churn collider
        const second = runtime.sync();
        expect(second.collidersSynced).toBe(0);

        // Disabling generateCollider releases collider
        terrain.generateCollider = false;
        const disabled = runtime.sync();
        expect(disabled.collidersSynced).toBe(1);
        expect(colliderEvents[colliderEvents.length - 1]).toBeNull();

        // Re-enabling and disposing releases collider cleanly
        terrain.generateCollider = true;
        runtime.sync();
        expect(colliderEvents[colliderEvents.length - 1]).not.toBeNull();
        runtime.dispose();
        expect(colliderEvents[colliderEvents.length - 1]).toBeNull();
    });
});
