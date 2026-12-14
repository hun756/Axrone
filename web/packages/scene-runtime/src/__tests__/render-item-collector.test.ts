import { Camera3D } from '@axrone/geometry';
import { describe, expect, it } from 'vitest';
import { Vec3 } from '@axrone/numeric';
import type { EntityId } from '@axrone/ecs-runtime';
import { Transform } from '@axrone/ecs-runtime';
import { MeshRenderer } from '../components/mesh-renderer';
import { SceneRenderItemCollector } from '../rendering/render-item-collector';

const createMockEntity = (transform: Transform, renderer: MeshRenderer): EntityId =>
	({
		active: true,
		getComponent(componentType: unknown) {
			if (componentType === Transform) {
				return transform;
			}
			if (componentType === MeshRenderer) {
				return renderer;
			}
			return undefined;
		},
	} as unknown as EntityId);

describe('SceneRenderItemCollector', () => {
	it('culls mesh renderers outside the active camera frustum before sorting', () => {
		const insideTransform = new Transform();
		insideTransform.position = new Vec3(0, 0, -4);
		const insideRenderer = new MeshRenderer({
			meshId: 'mesh',
			materialId: 'inside',
			renderOrder: 0,
			passId: 'main',
		});

		const outsideTransform = new Transform();
		outsideTransform.position = new Vec3(25, 0, -4);
		const outsideRenderer = new MeshRenderer({
			meshId: 'mesh',
			materialId: 'outside',
			renderOrder: 0,
			passId: 'main',
		});

		const camera = Camera3D.perspective({
			id: 'camera:collector',
			projection: {
				kind: 'perspective',
				verticalFieldOfView: Math.PI / 3,
				aspectRatio: 1,
				near: 0.1,
				far: 100,
			},
			pose: {
				position: [0, 0, 0],
				target: [0, 0, -1],
			},
		});

		const collector = new SceneRenderItemCollector();
		const renderItems = collector.collect(
			[
				createMockEntity(insideTransform, insideRenderer),
				createMockEntity(outsideTransform, outsideRenderer),
			],
			'main',
			{
				cameraPosition: new Vec3(0, 0, 0),
				cameraFrustum: camera.frustum,
				resolveBounds: () => ({
					kind: 'sphere',
					center: [0, 0, 0],
					radius: 1,
				}),
			}
		);

		expect(renderItems.map((item) => item.renderer.materialId)).toEqual(['inside']);
	});

	it('draws blended renderers back-to-front after opaque renderers at the same render order', () => {
		const opaqueTransform = new Transform();
		opaqueTransform.position = new Vec3(0, 0, 1);
		const opaqueRenderer = new MeshRenderer({
			materialId: 'opaque',
			renderOrder: 0,
			passId: 'main',
		});

		const farBlendTransform = new Transform();
		farBlendTransform.position = new Vec3(0, 0, 8);
		const farBlendRenderer = new MeshRenderer({
			materialId: 'blend-far',
			renderOrder: 0,
			passId: 'main',
		});

		const nearBlendTransform = new Transform();
		nearBlendTransform.position = new Vec3(0, 0, 2);
		const nearBlendRenderer = new MeshRenderer({
			materialId: 'blend-near',
			renderOrder: 0,
			passId: 'main',
		});

		const collector = new SceneRenderItemCollector();
		const renderItems = collector.collect(
			[
				createMockEntity(nearBlendTransform, nearBlendRenderer),
				createMockEntity(opaqueTransform, opaqueRenderer),
				createMockEntity(farBlendTransform, farBlendRenderer),
			],
			'main',
			{
				cameraPosition: new Vec3(0, 0, 0),
				isBlended: (renderer) => renderer.materialId?.startsWith('blend') ?? false,
			}
		);

		expect(renderItems.map((item) => item.renderer.materialId)).toEqual([
			'opaque',
			'blend-far',
			'blend-near',
		]);
	});

	it('returns fresh item snapshots and leaves earlier collections untouched across reorders', () => {
		const opaqueTransform = new Transform();
		const opaqueRenderer = new MeshRenderer({
			materialId: 'opaque',
			passId: 'main',
		});
		const blendTransform = new Transform();
		blendTransform.position = new Vec3(0, 0, 4);
		const blendRenderer = new MeshRenderer({
			materialId: 'blend',
			passId: 'main',
		});
		const entities = [
			createMockEntity(blendTransform, blendRenderer),
			createMockEntity(opaqueTransform, opaqueRenderer),
		];
		const collector = new SceneRenderItemCollector();
		const sortOptions = {
			cameraPosition: new Vec3(0, 0, 0),
			isBlended: (renderer: MeshRenderer) => renderer.materialId === 'blend',
		};

		const first = collector.collect(entities, 'main', sortOptions);
		const firstSnapshot = first.map((item) => ({
			item,
			materialId: item.renderer.materialId,
			renderer: item.renderer,
			transform: item.transform,
		}));
		expect(firstSnapshot.map((entry) => entry.materialId)).toEqual(['opaque', 'blend']);

		// Move the camera: the collector re-runs and re-sorts. Earlier snapshots
		// must keep describing the same entity even though the collector array
		// is reuse-owned by the next call.
		const second = collector.collect(entities, 'main', {
			...sortOptions,
			cameraPosition: new Vec3(0, 0, 1),
		});

		expect(second.map((item) => item.renderer.materialId)).toEqual(['opaque', 'blend']);
		for (const entry of firstSnapshot) {
			expect(entry.item.renderer).toBe(entry.renderer);
			expect(entry.item.transform).toBe(entry.transform);
			expect(entry.item.renderer.materialId).toBe(entry.materialId);
		}
		for (const entry of firstSnapshot) {
			expect(second).not.toContain(entry.item);
		}
	});
});