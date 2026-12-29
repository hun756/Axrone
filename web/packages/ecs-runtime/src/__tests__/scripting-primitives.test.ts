import { describe, expect, it } from 'vitest';
import {
    Component,
    Entity,
    getInputActionBindings,
    getInputFieldBindings,
    getScheduledTaskBindings,
    getUseInputMaps,
    input,
    onInput,
    scheduledTask,
    script,
    Signal,
    useInputMap,
    World,
} from '../index';

const FakeMap = {
    id: 'test-gameplay',
    actions: {
        move: { mapId: 'test-gameplay', name: 'move' },
        jump: { mapId: 'test-gameplay', name: 'jump' },
    },
};

@script({ scriptName: 'TestWeapon', allowMultiple: true })
class TestWeapon extends Component {}

@script({ scriptName: 'TestArmor' })
class TestArmor extends Component {}

@script({ scriptName: 'TestPlayer' })
@useInputMap(FakeMap, { priority: 10, capture: 'used' })
class TestPlayer extends Component {
    @input(FakeMap.actions.move)
    public move: unknown = null;

    @onInput(FakeMap.actions.jump, { phase: 'started', consumeBuffer: true })
    public handleJump(): void {}

    @scheduledTask(7)
    public onCooldownDone(): void {}

    public findWeaponInChildren(): TestWeapon | undefined {
        return this.getComponentInChildren(TestWeapon);
    }

    public findAllWeaponsInChildren(includeInactive = false): TestWeapon[] {
        return this.getComponentsInChildren(TestWeapon, includeInactive);
    }

    public findOwnWeapons(): TestWeapon[] {
        return this.getComponents(TestWeapon);
    }

    public findArmorInParent(): TestArmor | undefined {
        return this.getComponentInParent(TestArmor);
    }

    public autoListen<T>(
        signal: Signal<T>,
        fn: (v: T) => void,
        scope?: 'enabled' | 'destroy'
    ): void {
        this.listen(signal, fn, scope ? { scope } : undefined);
    }

    public getLifecycleSignal(): AbortSignal {
        return this.lifecycleSignal;
    }
}

describe('ECS scripting primitives (Signal, decorators, hierarchy helpers)', () => {
    it('supports Signal single-listener fast path, multi-listener, and deferred emit', () => {
        const sig = new Signal<number>();
        const received: number[] = [];

        const unsub1 = sig.subscribe((v) => received.push(v));
        sig.emit(1);
        expect(received).toEqual([1]);

        const unsub2 = sig.subscribe((v) => received.push(v * 10));
        sig.emit(2);
        expect(received).toEqual([1, 2, 20]);

        sig.emitDeferred(3);
        expect(received).toEqual([1, 2, 20]);
        expect(sig.flushDeferred()).toBe(1);
        expect(received).toEqual([1, 2, 20, 3, 30]);

        unsub1();
        unsub2();
        expect(sig.listenerCount).toBe(0);
    });

    it('records load-time metadata for @useInputMap, @input, @onInput, and @scheduledTask', () => {
        expect(getUseInputMaps(TestPlayer)).toEqual([
            { mapId: 'test-gameplay', priority: 10, capture: 'used' },
        ]);
        expect(getInputFieldBindings(TestPlayer)).toEqual([
            { propertyKey: 'move', mapId: 'test-gameplay', actionName: 'move' },
        ]);
        expect(getInputActionBindings(TestPlayer)).toEqual([
            {
                methodKey: 'handleJump',
                mapId: 'test-gameplay',
                actionName: 'jump',
                phase: 'started',
                consumeBuffer: true,
            },
        ]);
        expect(getScheduledTaskBindings(TestPlayer)).toEqual([
            { methodKey: 'onCooldownDone', taskId: 7 },
        ]);
    });

    it('resolves hierarchy queries and auto-cleans signal listeners on destroy', async () => {
        const world = new World({
            TestWeapon,
            TestArmor,
            TestPlayer,
        });
        const root = new Entity(world, { name: 'root' });
        const armor = root.addComponent(TestArmor);

        const playerEntity = new Entity(world, { name: 'player' });
        playerEntity.setParent(root);
        const player = playerEntity.addComponent(TestPlayer);

        const hand = new Entity(world, { name: 'hand' });
        hand.setParent(playerEntity);
        const w1 = hand.addComponent(TestWeapon);

        const hidden = new Entity(world, { name: 'hidden' });
        hidden.setParent(playerEntity);
        hidden.active = false;
        const w2 = hidden.addComponent(TestWeapon);

        expect(player.findArmorInParent()).toBe(armor);
        expect(player.findWeaponInChildren()).toBe(w1);
        expect(player.findAllWeaponsInChildren(false)).toEqual([w1]);
        expect(player.findAllWeaponsInChildren(true)).toEqual([w1, w2]);

        const sig = new Signal<number>();
        const abortSignal = player.getLifecycleSignal();
        expect(abortSignal.aborted).toBe(false);

        let hits = 0;
        player.autoListen(sig, () => {
            hits += 1;
        });
        sig.emit(1);
        expect(hits).toBe(1);

        await player._internalDestroy();
        expect(abortSignal.aborted).toBe(true);
        sig.emit(2);
        expect(hits).toBe(1);
    });
});
