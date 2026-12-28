import { describe, expect, it } from 'vitest';
import { definePhysicsLayers } from '../index';

describe('definePhysicsLayers', () => {
    it('computes bits, masks, and symmetric collision matrix in O(1)', () => {
        const Layers = definePhysicsLayers({
            Default: 0,
            Player: 1,
            Enemy: 2,
            Ground: 3,
            Projectile: 4,
        });

        expect(Layers.bit('Player')).toBe(1 << 1);
        expect(Layers.mask('Ground', 'Enemy')).toBe((1 << 3) | (1 << 2));
        expect(Layers.canCollide('Player', 'Projectile')).toBe(true);

        Layers.setCollision('Player', 'Projectile', false);
        expect(Layers.canCollide('Player', 'Projectile')).toBe(false);
        expect(Layers.canCollide('Projectile', 'Player')).toBe(false);

        const filter = Layers.filterFor('Player');
        expect(filter.categoryBits).toBe(1 << 1);
        expect((filter.maskBits & Layers.bit('Projectile')) === 0).toBe(true);
        expect((filter.maskBits & Layers.bit('Ground')) !== 0).toBe(true);
    });
});
