import { describe, expect, it, vi } from 'vitest';
import { Entity, Transform, World } from '@axrone/ecs-runtime';
import { Mat4, Vec3 } from '@axrone/numeric';
import { MeshRenderer } from '../components/mesh-renderer';
import { SceneRenderFrameState } from '../rendering/render-frame-state';
import { SceneRenderItemCollector, type SceneRenderItem } from '../rendering/render-item-collector';
import { SceneRenderListCache } from '../rendering/render-cache';
import { SceneRenderPipeline } from '../rendering/scene-render-pipeline';

const createMockGL = (): WebGL2RenderingContext => {
    let nextId = 1;
    const next = (): unknown => ({ id: nextId++ });

    return {
        FRAMEBUFFER: 0x8d40,
        READ_FRAMEBUFFER: 0x8ca8,
        DRAW_FRAMEBUFFER: 0x8ca9,
        COLOR_ATTACHMENT0: 0x8ce0,
        FRAMEBUFFER_COMPLETE: 0x8cd5,
        DEPTH_ATTACHMENT: 0x8d00,
        COLOR_BUFFER_BIT: 0x4000,
        DEPTH_BUFFER_BIT: 0x0100,
        RGBA8: 0x8058,
        RGBA16F: 0x881a,
        RGBA: 0x1908,
        HALF_FLOAT: 0x140b,
        UNSIGNED_BYTE: 0x1401,
        FLOAT: 0x1406,
        TRIANGLES: 0x0004,
        VERTEX_SHADER: 0x8b31,
        FRAGMENT_SHADER: 0x8b30,
        COMPILE_STATUS: 0x8b81,
        LINK_STATUS: 0x8b82,
        DEPTH_COMPONENT24: 0x81a6,
        DEPTH_COMPONENT: 0x1902,
        UNSIGNED_INT: 0x1405,
        DEPTH_TEST: 0x0b71,
        CULL_FACE: 0x0b44,
        BLEND: 0x0be2,
        TEXTURE_2D: 0x0de1,
        TEXTURE0: 0x84c0,
        TEXTURE_MIN_FILTER: 0x2801,
        TEXTURE_MAG_FILTER: 0x2800,
        TEXTURE_WRAP_S: 0x2802,
        TEXTURE_WRAP_T: 0x2803,
        CLAMP_TO_EDGE: 0x812f,
        NEAREST: 0x2600,
        createShader: vi.fn(next),
        shaderSource: vi.fn(),
        compileShader: vi.fn(),
        getShaderParameter: vi.fn(() => true),
        getShaderInfoLog: vi.fn(() => ''),
        deleteShader: vi.fn(),
        createProgram: vi.fn(next),
        attachShader: vi.fn(),
        linkProgram: vi.fn(),
        getProgramParameter: vi.fn(() => true),
        getProgramInfoLog: vi.fn(() => ''),
        deleteProgram: vi.fn(),
        getUniformLocation: vi.fn((_program: unknown, name: string) => ({ name })),
        useProgram: vi.fn(),
        createVertexArray: vi.fn(next),
        bindVertexArray: vi.fn(),
        deleteVertexArray: vi.fn(),
        createTexture: vi.fn(next),
        deleteTexture: vi.fn(),
        bindTexture: vi.fn(),
        activeTexture: vi.fn(),
        texParameteri: vi.fn(),
        texStorage2D: vi.fn(),
        createFramebuffer: vi.fn(next),
        deleteFramebuffer: vi.fn(),
        bindFramebuffer: vi.fn(),
        framebufferTexture2D: vi.fn(),
        drawBuffers: vi.fn(),
        viewport: vi.fn(),
        clearColor: vi.fn(),
        clearDepth: vi.fn(),
        clear: vi.fn(),
        clearStencil: vi.fn(),
        blitFramebuffer: vi.fn(),
        disable: vi.fn(),
        enable: vi.fn(),
        depthMask: vi.fn(),
        colorMask: vi.fn(),
        uniform2f: vi.fn(),
        uniform3f: vi.fn(),
        uniform4f: vi.fn(),
        uniform1i: vi.fn(),
        uniform1f: vi.fn(),
        drawArrays: vi.fn(),
        checkFramebufferStatus: vi.fn(() => 0x8cd5),
        getParameter: vi.fn(() => null),
        isEnabled: vi.fn(() => false),
        pixelStorei: vi.fn(),
        getError: vi.fn(() => 0),
        bindRenderbuffer: vi.fn(),
        createRenderbuffer: vi.fn(next),
    } as unknown as WebGL2RenderingContext;
};

const renderPass = {
    id: 'main',
    rendererPassId: 'main',
    order: 0,
    clearFlags: ['color', 'depth'],
    clearColor: null,
    clearDepth: null,
} as any;

const createCameraFrame = (frame: number) => ({
    camera: {
        id: 'camera:main',
        clearFlags: ['color', 'depth'],
        clearColor: [0.1, 0.2, 0.3, 1],
        clearDepth: 1,
        near: 0.1,
        far: 100,
    },
    viewMatrix: new Mat4(),
    projectionMatrix: new Mat4(),
    viewProjectionMatrix: new Mat4(),
    camera3D: {
        frustum: {},
    },
    // Distinct position per frame forces a render-list cache miss via the
    // camera key while keeping the blended/opaque sort order stable.
    position: new Vec3(frame * 0.25, 0, 12),
}) as any;

const lighting = {
    stats: {
        selectedDirectionalCount: 0,
        selectedPointCount: 0,
        selectedSpotCount: 0,
    },
} as any;

const isBlended = (renderer: MeshRenderer): boolean =>
    renderer.materialId?.startsWith('blend') ?? false;

const resolveMaterial = (renderer: MeshRenderer) => {
    const blended = isBlended(renderer);
    return {
        materialId: renderer.materialId,
        shadingModel: 'pbr' as const,
        alphaMode: blended ? ('blend' as const) : ('opaque' as const),
        transparent: blended,
    };
};

const createScene = () => {
    const world = new World({ Transform, MeshRenderer } as any);
    // Entity order deliberately disagrees with the sorted render order:
    // the blended water is registered first, then the two opaque mountains.
    const water = new Entity(world);
    const waterTransform = water.requireComponent(Transform);
    waterTransform.position = new Vec3(0, 0, 0);
    const waterRenderer = water.addComponent(MeshRenderer, {
        meshId: 'mesh:water',
        materialId: 'blend:water',
        passId: 'main',
    });
    const mountainA = new Entity(world);
    const mountainATransform = mountainA.requireComponent(Transform);
    mountainATransform.position = new Vec3(-2, 0, 0);
    const mountainARenderer = mountainA.addComponent(MeshRenderer, {
        meshId: 'mesh:mountain-a',
        materialId: 'opaque:mountain-a',
        passId: 'main',
    });
    const mountainB = new Entity(world);
    const mountainBTransform = mountainB.requireComponent(Transform);
    mountainBTransform.position = new Vec3(2, 0, 0);
    const mountainBRenderer = mountainB.addComponent(MeshRenderer, {
        meshId: 'mesh:mountain-b',
        materialId: 'opaque:mountain-b',
        passId: 'main',
    });

    return {
        entities: world.getAllEntities(),
        water: { entity: water, transform: water.getComponent(Transform)!, renderer: waterRenderer },
        mountainA: {
            entity: mountainA,
            transform: mountainA.getComponent(Transform)!,
            renderer: mountainARenderer,
        },
        mountainB: {
            entity: mountainB,
            transform: mountainB.getComponent(Transform)!,
            renderer: mountainBRenderer,
        },
    };
};

describe('render cache identity contract', () => {
    it('keeps primitive ↔ render item bindings correct across camera moves with mixed opaque/transparent renderers', () => {
        const gl = createMockGL();
        const executed: SceneRenderItem[] = [];
        const pipeline = new SceneRenderPipeline({
            gl,
            drawExecutor: {
                execute: (item: SceneRenderItem) => {
                    executed.push(item);
                },
            },
        });
        const collector = new SceneRenderItemCollector();
        const listCache = new SceneRenderListCache();
        const scene = createScene();
        let materialRevision = 1;
        const meshRevision = 1;
        const shaderRevision = 0;

        const renderFrame = (frame: number) => {
            executed.length = 0;
            const cameraFrame = createCameraFrame(frame);
            const list = listCache.resolve({
                rendererPassId: 'main',
                renderPass,
                entities: scene.entities,
                cameraFrame,
                viewportWidth: 640,
                viewportHeight: 360,
                materialRevision,
                meshRevision,
                shaderRevision,
                collect: () =>
                    collector.collect(scene.entities, 'main', {
                        cameraPosition: cameraFrame.position,
                        isBlended,
                    }),
            });
            const stats = pipeline.render({
                entities: scene.entities,
                frame,
                deltaSeconds: 1 / 60,
                viewportWidth: 640,
                viewportHeight: 360,
                cameraFrame,
                lighting,
                renderPass,
                drawContext: {} as any,
                frameState: new SceneRenderFrameState().begin(frame),
                renderItems: list.items,
                materialRevision,
                meshRevision,
                shaderRevision,
                renderListCacheHit: list.hit,
                resolveBounds: () => null,
                resolveMaterial,
            });
            return {
                stats,
                items: [...list.items],
                listHit: list.hit,
                executed: [...executed],
            };
        };

        const expectedTransformByRenderer = new Map<MeshRenderer, unknown>([
            [scene.mountainA.renderer, scene.mountainA.transform],
            [scene.mountainB.renderer, scene.mountainB.transform],
            [scene.water.renderer, scene.water.transform],
        ]);
        const assertPassAssignment = (items: SceneRenderItem[]) => {
            expect(items).toHaveLength(3);
            // Opaque draws execute first, blended draws after the resolve.
            const opaqueMaterials = items
                .slice(0, 2)
                .map((item) => item.renderer.materialId)
                .sort();
            expect(opaqueMaterials).toEqual(['opaque:mountain-a', 'opaque:mountain-b']);
            expect(items[2]!.renderer).toBe(scene.water.renderer);
            expect(items[2]!.transform).toBe(scene.water.transform);
            for (const item of items) {
                expect(expectedTransformByRenderer.get(item.renderer)).toBe(item.transform);
            }
        };

        // Frame 1 builds both caches. Every later frame moves the camera, so
        // the render list misses and produces fresh item snapshots while the
        // primitive cache still hits on positional component identity.
        const first = renderFrame(1);
        expect(first.stats.primitiveCacheHit).toBe(false);
        assertPassAssignment(first.executed);

        for (let frame = 2; frame <= 6; frame += 1) {
            const result = renderFrame(frame);
            expect(result.listHit).toBe(false);
            expect(result.stats.primitiveCacheHit).toBe(true);

            // Every pass must keep drawing its own entities. The old pooled
            // collector rotated item objects through these slots on every
            // camera move, so the water item surfaced in an opaque slot and an
            // opaque entity was pushed into the transparent pass.
            assertPassAssignment(result.executed);
            // Internal shortcut must point at the live snapshots, not at a
            // discarded item object from an earlier collection.
            expect(result.items).toContain(result.executed[0]);
            expect(result.items).toContain(result.executed[1]);
            expect(result.items).toContain(result.executed[2]);
        }

        pipeline.dispose();
    });

    it('rebinds retained primitives to fresh render items on transform-only frames', () => {
        const gl = createMockGL();
        const executed: SceneRenderItem[] = [];
        const resolveMaterialSpy = vi.fn(resolveMaterial);
        const pipeline = new SceneRenderPipeline({
            gl,
            drawExecutor: {
                execute: (item: SceneRenderItem) => {
                    executed.push(item);
                },
            },
        });
        const collector = new SceneRenderItemCollector();
        const listCache = new SceneRenderListCache();
        const world = new World({ Transform, MeshRenderer } as any);
        const entity = new Entity(world);
        const transform = entity.requireComponent(Transform);
        transform.position = new Vec3(0, 0, 0);
        const renderer = entity.addComponent(MeshRenderer, {
            meshId: 'mesh:cube',
            materialId: 'opaque:cube',
            passId: 'main',
        });

        const renderFrame = (frame: number) => {
            executed.length = 0;
            const cameraFrame = createCameraFrame(1);
            const list = listCache.resolve({
                rendererPassId: 'main',
                renderPass,
                entities: world.getAllEntities(),
                cameraFrame,
                viewportWidth: 640,
                viewportHeight: 360,
                materialRevision: 1,
                meshRevision: 1,
                shaderRevision: 0,
                collect: () =>
                    collector.collect(world.getAllEntities(), 'main', {
                        cameraPosition: cameraFrame.position,
                        isBlended,
                    }),
            });
            pipeline.render({
                entities: world.getAllEntities(),
                frame,
                deltaSeconds: 1 / 60,
                viewportWidth: 640,
                viewportHeight: 360,
                cameraFrame,
                lighting,
                renderPass,
                drawContext: {} as any,
                frameState: new SceneRenderFrameState().begin(frame),
                renderItems: list.items,
                materialRevision: 1,
                meshRevision: 1,
                shaderRevision: 0,
                renderListCacheHit: list.hit,
                resolveBounds: () => null,
                resolveMaterial: resolveMaterialSpy,
            });
            return { items: [...list.items], executed: [...executed] };
        };

        const first = renderFrame(1);
        expect(first.executed).toHaveLength(1);
        expect(first.executed[0]).toBe(first.items[0]);
        expect(resolveMaterialSpy).toHaveBeenCalledTimes(1);

        // Transform-only change: render list misses and allocates new item
        // snapshots; the primitive cache takes the in-place update path.
        transform.position = new Vec3(4, 0, 0);
        const second = renderFrame(2);
        expect(second.items[0]).not.toBe(first.items[0]);
        expect(second.executed[0]).toBe(second.items[0]);
        expect(second.executed[0]!.renderer).toBe(renderer);
        expect(resolveMaterialSpy).toHaveBeenCalledTimes(1);

        pipeline.dispose();
    });
});
