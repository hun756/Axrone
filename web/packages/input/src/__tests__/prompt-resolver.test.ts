import { describe, expect, it } from 'vitest';
import { resolveInputPrompt } from '../index';

describe('resolveInputPrompt', () => {
    it('returns keyboard and mouse labels', () => {
        expect(resolveInputPrompt('keyboard/Space', 'keyboard')).toMatchObject({
            device: 'keyboard',
            label: 'Space',
            icon: 'key_space',
        });
        expect(resolveInputPrompt('mouse/button/0', 'keyboard')).toMatchObject({
            label: 'LMB',
            icon: 'mouse_0',
        });
    });

    it('returns family-specific gamepad glyphs for xbox, playstation, and switch', () => {
        expect(resolveInputPrompt('gamepad/any/south', 'xbox')).toMatchObject({
            label: 'A',
            icon: 'xbox_a',
        });
        expect(resolveInputPrompt('gamepad/any/south', 'playstation')).toMatchObject({
            label: 'Cross',
            icon: 'ps_cross',
        });
        expect(resolveInputPrompt('gamepad/any/south', 'switch')).toMatchObject({
            label: 'B',
            icon: 'switch_b',
        });
    });
});
