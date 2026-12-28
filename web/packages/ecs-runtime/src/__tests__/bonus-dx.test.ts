import { describe, expect, it } from 'vitest';
import {
    applyInjections,
    Component,
    inject,
    SeededRng,
    ServiceContainer,
    state,
    StateMachine,
} from '../index';

const AUDIO_TOKEN = Symbol('AudioService');

class FakeEnemy extends Component {
    @inject(AUDIO_TOKEN)
    public audio!: { play(name: string): void };

    public log: string[] = [];

    @state('patrol', 'enter')
    public enterPatrol(): void {
        this.log.push('enter:patrol');
    }

    @state('patrol', 'update')
    public updatePatrol(dt: number): void {
        this.log.push(`update:patrol:${dt}`);
    }

    @state('patrol', 'exit')
    public exitPatrol(): void {
        this.log.push('exit:patrol');
    }

    @state('chase', 'enter')
    public enterChase(): void {
        this.log.push('enter:chase');
    }
}

describe('Bonus DX (SeededRng, @inject/ServiceContainer, @state/StateMachine)', () => {
    it('produces identical deterministic sequences for identical seeds', () => {
        const a = new SeededRng(42);
        const b = new SeededRng(42);
        expect([a.next(), a.int(1, 10), a.range(-5, 5)]).toEqual([
            b.next(),
            b.int(1, 10),
            b.range(-5, 5),
        ]);
    });

    it('resolves @inject services via ServiceContainer', () => {
        const container = new ServiceContainer();
        const audio = { play: () => {} };
        container.register(AUDIO_TOKEN, audio);

        const enemy = new FakeEnemy();
        expect(applyInjections(enemy, container)).toBe(1);
        expect(enemy.audio).toBe(audio);
    });

    it('drives @state FSM enter/update/exit transitions', () => {
        const enemy = new FakeEnemy();
        const fsm = new StateMachine(enemy, 'patrol');
        fsm.update(0.5);
        fsm.transitionTo('chase');

        expect(fsm.currentState).toBe('chase');
        expect(enemy.log).toEqual([
            'enter:patrol',
            'update:patrol:0.5',
            'exit:patrol',
            'enter:chase',
        ]);
    });
});
