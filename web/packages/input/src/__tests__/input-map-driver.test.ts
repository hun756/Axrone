import { describe, expect, it } from 'vitest';
import {
    createAIInputSource,
    createReplayInputSource,
    defineInputMap,
    InputDriver,
    type SerializedInputFrame,
} from '../index';

const GameplayInput = defineInputMap('gameplay', {
    move: { kind: 'vector2', normalize: true },
    throttle: { kind: 'axis', deadzone: 0.1 },
    jump: { kind: 'button', bufferMs: 120, cooldownMs: 200 },
    fire: { kind: 'button' },
});

describe('defineInputMap / InputFrame / InputDriver', () => {
    it('compiles actions into dense integer slot indices and bitmasks', () => {
        expect(GameplayInput.buttonCount).toBe(2);
        expect(GameplayInput.buttonWords).toBe(1);
        expect(GameplayInput.axisSlotCount).toBe(3);

        expect(GameplayInput.actions.jump.buttonIndex).toBe(0);
        expect(GameplayInput.actions.fire.buttonIndex).toBe(1);
        expect(GameplayInput.actions.move.axisOffset).toBe(0);
        expect(GameplayInput.actions.throttle.axisOffset).toBe(2);
    });

    it('supports buffered presses and cooldown gating without allocations', () => {
        const frame = GameplayInput.createFrame();
        const jump = GameplayInput.actions.jump;

        frame.setButton(jump, true);
        expect(frame.isPressed(jump)).toBe(true);
        expect(frame.hasBuffered(jump)).toBe(true);

        // Button released next frame, transient cleared, buffer still alive
        frame.clearTransients();
        frame.setButton(jump, false);
        frame.advanceTimers(60);
        expect(frame.isPressed(jump)).toBe(false);
        expect(frame.hasBuffered(jump)).toBe(true);

        // Consuming buffer succeeds and arms cooldown
        expect(frame.consumeBuffer(jump)).toBe(true);
        expect(frame.consumeBuffer(jump)).toBe(false);

        // Pressing again during cooldown cannot be consumed yet
        frame.setButton(jump, true);
        expect(frame.consumeBuffer(jump)).toBe(false);

        // Once cooldown expires, buffered press becomes consumable
        frame.advanceTimers(210);
        frame.setButton(jump, false);
        frame.setButton(jump, true);
        expect(frame.consumeBuffer(jump)).toBe(true);
    });

    it('normalizes vector2 and applies deadzone on axis', () => {
        const frame = GameplayInput.createFrame();
        const out = { x: 0, y: 0 };

        frame.setVector2(GameplayInput.actions.move, 3, 4);
        frame.readVector2Into(GameplayInput.actions.move, out);
        expect(out.x).toBeCloseTo(0.6, 5);
        expect(out.y).toBeCloseTo(0.8, 5);

        frame.setAxis(GameplayInput.actions.throttle, 0.05);
        expect(frame.readAxis(GameplayInput.actions.throttle)).toBe(0);

        frame.setAxis(GameplayInput.actions.throttle, 0.75);
        expect(frame.readAxis(GameplayInput.actions.throttle)).toBeCloseTo(0.75, 5);
    });

    it('runs identically across AI, replay, and suspended contexts', () => {
        const recorded: SerializedInputFrame[] = [];
        const ai = new InputDriver(
            GameplayInput,
            createAIInputSource((frame) => {
                frame.setVector2(GameplayInput.actions.move, 1, 0);
                frame.setButton(GameplayInput.actions.fire, frame.tick % 2 === 1);
            })
        );

        for (let i = 0; i < 4; i++) {
            const f = ai.step(16.67);
            recorded.push(f.serialize());
        }

        const replaySource = createReplayInputSource<typeof GameplayInput.schema>(recorded);
        const replay = new InputDriver(GameplayInput, replaySource);
        const out = { x: 0, y: 0 };

        const r1 = replay.step(16.67);
        expect(r1.isDown(GameplayInput.actions.fire)).toBe(true);
        r1.readVector2Into(GameplayInput.actions.move, out);
        expect(out.x).toBeCloseTo(1, 5);

        const r2 = replay.step(16.67);
        expect(r2.isDown(GameplayInput.actions.fire)).toBe(false);

        replay.suspend();
        const r3 = replay.step(16.67);
        expect(r3.isDown(GameplayInput.actions.fire)).toBe(false);
        expect(replaySource.cursor).toBe(2);
    });
});
