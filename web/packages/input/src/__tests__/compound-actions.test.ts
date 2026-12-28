import { describe, expect, it } from 'vitest';
import { CompoundInputEvaluator, defineInputMap } from '../index';

const CombatMap = defineInputMap('combat', {
    shift: { kind: 'button' },
    down: { kind: 'button' },
    right: { kind: 'button' },
    attack: { kind: 'button' },
});

describe('CompoundInputEvaluator (chord & sequence)', () => {
    it('detects chord activation within windowMs', () => {
        const frame = CombatMap.createFrame();
        const evaluator = new CompoundInputEvaluator(CombatMap, {
            chords: {
                heavyAttack: { actions: ['shift', 'attack'], windowMs: 100 },
            },
        });

        frame.setButton(CombatMap.actions.shift, true);
        evaluator.evaluate(frame, 16);
        expect(evaluator.isChordTriggered('heavyAttack')).toBe(false);

        frame.clearTransients();
        frame.setButton(CombatMap.actions.attack, true);
        evaluator.evaluate(frame, 40);
        expect(evaluator.isChordTriggered('heavyAttack')).toBe(true);
        expect(evaluator.isChordActive('heavyAttack')).toBe(true);
    });

    it('detects fighting-game style input sequence within windowMs', () => {
        const frame = CombatMap.createFrame();
        const evaluator = new CompoundInputEvaluator(CombatMap, {
            sequences: {
                hadouken: { steps: ['down', 'right', 'attack'], windowMs: 300 },
            },
        });

        frame.setButton(CombatMap.actions.down, true);
        evaluator.evaluate(frame, 16);
        expect(evaluator.isSequenceTriggered('hadouken')).toBe(false);

        frame.clearTransients();
        frame.setButton(CombatMap.actions.down, false);
        frame.setButton(CombatMap.actions.right, true);
        evaluator.evaluate(frame, 50);
        expect(evaluator.isSequenceTriggered('hadouken')).toBe(false);

        frame.clearTransients();
        frame.setButton(CombatMap.actions.right, false);
        frame.setButton(CombatMap.actions.attack, true);
        evaluator.evaluate(frame, 50);
        expect(evaluator.isSequenceTriggered('hadouken')).toBe(true);
    });
});
