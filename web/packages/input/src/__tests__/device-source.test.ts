import { describe, expect, it } from 'vitest';
import { createDeviceInputSource, defineInputMap, InputDriver } from '../index';

const MapDef = defineInputMap('device-test', {
    move: { kind: 'vector2', normalize: true },
    throttle: { kind: 'axis' },
    jump: { kind: 'button', bufferMs: 100 },
});

describe('createDeviceInputSource', () => {
    it('bridges InputSystem state into a zero-GC InputDriver frame', () => {
        const mockInputSystem = {
            isDown: (name: string) => name === 'jump',
            read: (name: string) => {
                if (name === 'move') return { x: 3, y: 4 };
                if (name === 'throttle') return 0.5;
                if (name === 'jump') return true;
                return false;
            },
        };

        const driver = new InputDriver(
            MapDef,
            createDeviceInputSource(mockInputSystem, {
                bindings: {
                    move: 'move',
                    throttle: 'throttle',
                    jump: 'jump',
                },
            })
        );

        const frame = driver.step(16.67);
        const out = { x: 0, y: 0 };
        frame.readVector2Into(MapDef.actions.move, out);
        expect(out.x).toBeCloseTo(0.6, 5);
        expect(out.y).toBeCloseTo(0.8, 5);
        expect(frame.readAxis(MapDef.actions.throttle)).toBeCloseTo(0.5, 5);
        expect(frame.isDown(MapDef.actions.jump)).toBe(true);
        expect(frame.hasBuffered(MapDef.actions.jump)).toBe(true);
    });
});
