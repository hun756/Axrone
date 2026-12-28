export type InputDeviceFamily = 'keyboard' | 'xbox' | 'playstation' | 'switch' | 'touch';

export interface InputPromptGlyph {
    readonly device: InputDeviceFamily;
    readonly controlPath: string;
    readonly label: string;
    readonly icon: string;
}

const KEYBOARD_LABELS: Readonly<Record<string, string>> = {
    Space: 'Space',
    Enter: 'Enter',
    Escape: 'Esc',
    ShiftLeft: 'Shift',
    ShiftRight: 'Shift',
    ControlLeft: 'Ctrl',
    AltLeft: 'Alt',
    KeyW: 'W',
    KeyA: 'A',
    KeyS: 'S',
    KeyD: 'D',
    KeyE: 'E',
    KeyQ: 'Q',
    KeyR: 'R',
    KeyF: 'F',
};

const GAMEPAD_LABELS: Readonly<
    Record<string, Readonly<Record<'xbox' | 'playstation' | 'switch', { label: string; icon: string }>>>
> = {
    south: {
        xbox: { label: 'A', icon: 'xbox_a' },
        playstation: { label: 'Cross', icon: 'ps_cross' },
        switch: { label: 'B', icon: 'switch_b' },
    },
    east: {
        xbox: { label: 'B', icon: 'xbox_b' },
        playstation: { label: 'Circle', icon: 'ps_circle' },
        switch: { label: 'A', icon: 'switch_a' },
    },
    west: {
        xbox: { label: 'X', icon: 'xbox_x' },
        playstation: { label: 'Square', icon: 'ps_square' },
        switch: { label: 'Y', icon: 'switch_y' },
    },
    north: {
        xbox: { label: 'Y', icon: 'xbox_y' },
        playstation: { label: 'Triangle', icon: 'ps_triangle' },
        switch: { label: 'X', icon: 'switch_x' },
    },
    'left-shoulder': {
        xbox: { label: 'LB', icon: 'xbox_lb' },
        playstation: { label: 'L1', icon: 'ps_l1' },
        switch: { label: 'L', icon: 'switch_l' },
    },
    'right-shoulder': {
        xbox: { label: 'RB', icon: 'xbox_rb' },
        playstation: { label: 'R1', icon: 'ps_r1' },
        switch: { label: 'R', icon: 'switch_r' },
    },
    start: {
        xbox: { label: 'Menu', icon: 'xbox_menu' },
        playstation: { label: 'Options', icon: 'ps_options' },
        switch: { label: '+', icon: 'switch_plus' },
    },
};

/**
 * Resolves a human-readable label and icon key for an input control path
 * tailored to the player's currently active device family.
 */
export function resolveInputPrompt(
    controlPath: string,
    device: InputDeviceFamily = 'keyboard'
): InputPromptGlyph {
    if (controlPath.startsWith('keyboard/')) {
        const code = controlPath.slice('keyboard/'.length);
        const label = KEYBOARD_LABELS[code] ?? code.replace(/^Key/, '');
        return {
            device: 'keyboard',
            controlPath,
            label,
            icon: `key_${code.toLowerCase()}`,
        };
    }

    if (controlPath.startsWith('mouse/button/')) {
        const btn = controlPath.slice('mouse/button/'.length);
        const label = btn === '0' ? 'LMB' : btn === '2' ? 'RMB' : `M${btn}`;
        return {
            device: 'keyboard',
            controlPath,
            label,
            icon: `mouse_${btn}`,
        };
    }

    if (controlPath.startsWith('gamepad/')) {
        const parts = controlPath.split('/');
        const semantic = parts[parts.length - 1] ?? '';
        const family: 'xbox' | 'playstation' | 'switch' =
            device === 'playstation' || device === 'switch' ? device : 'xbox';
        const mapping = GAMEPAD_LABELS[semantic]?.[family];
        if (mapping) {
            return {
                device: family,
                controlPath,
                label: mapping.label,
                icon: mapping.icon,
            };
        }
        return {
            device: family,
            controlPath,
            label: semantic,
            icon: `${family}_${semantic.replace(/-/g, '_')}`,
        };
    }

    return {
        device,
        controlPath,
        label: controlPath,
        icon: 'input_unknown',
    };
}
