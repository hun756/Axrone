import { describe, expect, it } from 'vitest';
import {
    Component,
    Entity,
    input,
    onInput,
    scheduledTask,
    script,
    useInputMap,
    World,
} from '@axrone/ecs-runtime';
import { ScriptRuntimeBinder, type BindableInputDriverLike } from '../scripting/script-runtime-binder';

const MockMap = {
    id: 'binder-gameplay',
    actions: {
        move: { mapId: 'binder-gameplay', name: 'move', kind: 'vector2' as const },
        jump: { mapId: 'binder-gameplay', name: 'jump', kind: 'button' as const },
    },
};

@script({ scriptName: 'BinderPlayer' })
@useInputMap(MockMap, { priority: 10, capture: 'used' })
class BinderPlayer extends Component {
    @input(MockMap.actions.move)
    public move: { x: number; y: number } = { x: 0, y: 0 };

    public jumps = 0;
    public cooldownPayloads: number[] = [];

    @onInput(MockMap.actions.jump, { phase: 'started', consumeBuffer: true })
    public handleJump(): void {
        this.jumps += 1;
    }

    @scheduledTask(1)
    public onCooldownReady(payload: number): void {
        this.cooldownPayloads.push(payload);
    }
}

describe('ScriptRuntimeBinder', () => {
    it('syncs @input fields, dispatches @onInput, schedules zero-closure tasks, and cancels on unbind', () => {
        let buffered = true;
        const driver: BindableInputDriverLike = {
            map: MockMap,
            suspended: false,
            frame: {
                isDown: () => false,
                isPressed: () => false,
                isReleased: () => false,
                hasBuffered: () => buffered,
                consumeBuffer: () => {
                    if (!buffered) return false;
                    buffered = false;
                    return true;
                },
                readAxis: () => 0,
                readVector2Into: (_a, out) => {
                    out.x = 0.75;
                    out.y = -0.25;
                    return out;
                },
            },
            step() {
                return this.frame;
            },
        };

        const world = new World({ BinderPlayer });
        const entity = new Entity(world, { name: 'hero' });
        const player = entity.addComponent(BinderPlayer);

        const binder = new ScriptRuntimeBinder({ tickMs: 4, wheelSize: 32 });
        binder.registerDriver(driver);
        binder.bind(player);

        // First step: syncs @input move & consumes buffered jump
        binder.step(16);
        expect(player.move.x).toBeCloseTo(0.75, 5);
        expect(player.move.y).toBeCloseTo(-0.25, 5);
        expect(player.jumps).toBe(1);

        // Second step: buffer already consumed, does not fire again
        binder.step(16);
        expect(player.jumps).toBe(1);

        // Zero-closure scheduled task fires with payload
        binder.scheduleTask(player, 1, 12, { payload: 99 });
        binder.step(16);
        expect(player.cooldownPayloads).toEqual([99]);

        // Unbind cancels pending scope tasks cleanly
        binder.scheduleTask(player, 1, 12, { payload: 123 });
        binder.unbind(player);
        binder.step(20);
        expect(player.cooldownPayloads).toEqual([99]);

        binder.dispose();
    });
});
