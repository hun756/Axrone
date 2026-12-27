import { describe, expect, it } from 'vitest';
import { Entity, World } from '@axrone/ecs-runtime';
import type { SceneCameraFrameState } from '../camera-frame-state';
import { LODGroup } from '../components/lod-group';
import { MeshRenderer } from '../components/mesh-renderer';
import { SceneLodEvaluator } from '../rendering/lod-evaluator';
import { createSceneRegistry } from '../scene-registry';

const LEVELS = [
    { screenRelativeTransitionHeight: 0.6 },
    { screenRelativeTransitionHeight: 0.3 },
    { screenRelativeTransitionHeight: 0.1 },
];

const cameraAt = (z: number): SceneCameraFrameState =>
    ({
        camera3D: {
            position: { x: 0, y: 0, z },
            projection: { kind: 'perspective', verticalFieldOfView: Math.PI / 3 },
            frustum: {},
        },
        camera: { fieldOfView: 60 },
    }) as unknown as SceneCameraFrameState;

const createScene = () => {
    const world = new World(createSceneRegistry());
    const renderers = LEVELS.map((_, index) => {
        const entity = new Entity(world);
        const renderer = entity.addComponent(MeshRenderer, { meshId: `mesh-${index}` });
        return { entity, renderer };
    });
    const groupEntity = new Entity(world);
    const group = groupEntity.addComponent(LODGroup, {
        lodLevels: LEVELS.map((level, index) => ({
            ...level,
            renderers: [renderers[index]!.renderer.id as string],
        })),
    });
    return {
        entities: [...renderers.map((entry) => entry.entity), groupEntity],
        group,
        renderers: renderers.map((entry) => entry.renderer),
    };
};

const visibility = (renderers: readonly MeshRenderer[]) => renderers.map((renderer) => renderer.visible);

describe('SceneLodEvaluator', () => {
    it('selects the level by screen-relative height and updates visibility', () => {
        const { entities, renderers } = createScene();
        const evaluator = new SceneLodEvaluator();

        evaluator.evaluate({ entities, cameraFrame: cameraAt(1) });
        expect(visibility(renderers)).toEqual([true, false, false]);

        evaluator.evaluate({ entities, cameraFrame: cameraAt(2) });
        expect(visibility(renderers)).toEqual([false, true, false]);

        evaluator.evaluate({ entities, cameraFrame: cameraAt(4) });
        expect(visibility(renderers)).toEqual([false, false, true]);
    });

    it('keeps working when the same entity array is evaluated again', () => {
        const { entities, renderers, group } = createScene();
        const evaluator = new SceneLodEvaluator();

        evaluator.evaluate({ entities, cameraFrame: cameraAt(1) });
        group.forceLOD(2);
        evaluator.evaluate({ entities, cameraFrame: cameraAt(1) });
        expect(visibility(renderers)).toEqual([false, false, true]);
    });

    it('restores original visibility when the group is disabled and on clear', () => {
        const { entities, renderers, group } = createScene();
        const evaluator = new SceneLodEvaluator();

        evaluator.evaluate({ entities, cameraFrame: cameraAt(4) });
        expect(visibility(renderers)).toEqual([false, false, true]);

        group.enabled = false;
        evaluator.evaluate({ entities, cameraFrame: cameraAt(4) });
        expect(visibility(renderers)).toEqual([true, true, true]);

        evaluator.evaluate({ entities, cameraFrame: cameraAt(4) });
        evaluator.clear();
        expect(visibility(renderers)).toEqual([true, true, true]);
    });

    it('updates visibility when lodLevels are mutated at runtime and restores removed renderers', () => {
        const { entities, renderers, group } = createScene();
        const evaluator = new SceneLodEvaluator();

        evaluator.evaluate({ entities, cameraFrame: cameraAt(1) });
        expect(visibility(renderers)).toEqual([true, false, false]);

        group.setLODLevels([
            { screenRelativeTransitionHeight: 0.6, renderers: [renderers[1]!.id as string] },
            { screenRelativeTransitionHeight: 0.1, renderers: [renderers[2]!.id as string] },
        ]);
        evaluator.evaluate({ entities, cameraFrame: cameraAt(1) });
        expect(visibility(renderers)).toEqual([true, true, false]);
    });

    it('reconciles renderers shared across multiple LODGroups without breaking exclusive slots', () => {
        const world = new World(createSceneRegistry());
        const r0 = new Entity(world).addComponent(MeshRenderer, { meshId: 'm0' });
        const r1 = new Entity(world).addComponent(MeshRenderer, { meshId: 'm1' });
        const r2 = new Entity(world).addComponent(MeshRenderer, { meshId: 'm2' });

        const g1Entity = new Entity(world);
        const g1 = g1Entity.addComponent(LODGroup, {
            lodLevels: [
                { screenRelativeTransitionHeight: 0.5, renderers: [r0.id as string] },
                { screenRelativeTransitionHeight: 0.1, renderers: [r1.id as string] },
            ],
        });
        const g2Entity = new Entity(world);
        const g2 = g2Entity.addComponent(LODGroup, {
            lodLevels: [
                { screenRelativeTransitionHeight: 0.5, renderers: [r1.id as string] },
                { screenRelativeTransitionHeight: 0.1, renderers: [r2.id as string] },
            ],
        });

        const entities = [r0.entity!, r1.entity!, r2.entity!, g1Entity, g2Entity];
        const evaluator = new SceneLodEvaluator();

        g1.forceLOD(0); // r0 active, r1 inactive
        g2.forceLOD(0); // r1 active, r2 inactive
        const stats = evaluator.evaluate({ entities, cameraFrame: cameraAt(1) });
        expect(stats).toEqual({ evaluatedGroupCount: 2, controlledRendererCount: 3 });
        expect([r0.visible, r1.visible, r2.visible]).toEqual([true, true, false]);

        g2.enabled = false;
        evaluator.evaluate({ entities, cameraFrame: cameraAt(1) });
        expect([r0.visible, r1.visible, r2.visible]).toEqual([true, false, true]);
    });
});
