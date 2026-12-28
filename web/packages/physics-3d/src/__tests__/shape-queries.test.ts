import { describe, expect, it } from 'vitest';
import { PhysicsWorld3D } from '../index';
import { BodyType } from '../types';

describe('PhysicsWorld3D shape queries', () => {
    it('supports overlapSphere, overlapBox, and sphereCast with filtering', () => {
        const world = new PhysicsWorld3D({ gravity: { x: 0, y: 0, z: 0 } });

        const groundBody = world.createBody({
            type: BodyType.Static,
            position: { x: 0, y: -1, z: 0 },
        });
        const groundShape = world.createBoxShape(
            groundBody,
            {
                halfExtents: { x: 5, y: 0.5, z: 5 },
                center: { x: 0, y: 0, z: 0 },
            },
            undefined,
            { categoryBits: 1 << 0, maskBits: 0xffff, groupIndex: 0 }
        );

        const enemyBody = world.createBody({
            type: BodyType.Static,
            position: { x: 3, y: 1, z: 0 },
        });
        const enemyShape = world.createSphereShape(
            enemyBody,
            {
                radius: 0.5,
                center: { x: 0, y: 0, z: 0 },
            },
            undefined,
            { categoryBits: 1 << 1, maskBits: 0xffff, groupIndex: 0 }
        );

        world.step(1 / 60);

        const hitsAll = world.overlapSphere({ x: 3, y: 1, z: 0 }, 1.0);
        expect(hitsAll).toContain(enemyShape);
        expect(hitsAll).not.toContain(groundShape);

        const boxHits = world.overlapBox(
            { x: 0, y: -1, z: 0 },
            { x: 1, y: 1, z: 1 },
            { categoryBits: 0xffff, maskBits: 1 << 0 }
        );
        expect(boxHits).toEqual([groundShape]);

        const castHit = world.sphereCast(
            { x: 0, y: 2, z: 0 },
            { x: 0, y: -1, z: 0 },
            0.5,
            10,
            { categoryBits: 0xffff, maskBits: 1 << 0 }
        );
        expect(castHit).not.toBeNull();
        expect(castHit!.shapeId).toBe(groundShape);
        expect(castHit!.normal.y).toBe(1);
        expect(castHit!.point.y).toBeCloseTo(0, 4);

        world[Symbol.dispose]();
    });
});
