import type { RenderShaderPropertyDefinition } from '@axrone/render-core/shader-effect';

/**
 * Shared fog uniform contract for built-in scene shaders (terrain, foliage).
 *
 * Mirrors `SceneFogUniformBinder` and the glTF `gltf.fog` library:
 *   u_FogEnabled  : int   (0/1)
 *   u_FogColor    : vec3  (linear RGB)
 *   u_FogMode     : int   (0=Linear, 1=Exp, 2=Exp2)
 *   u_FogDensity  : float
 *   u_FogStartEnd : vec2  (start, end)
 *
 * The uniforms are always declared by the shader-effect compiler from the
 * property list, while the `applyFog` helper and its call site sit behind
 * `#ifdef FOG`. The draw executor requests the `FOG` variant whenever scene
 * fog is enabled, so the base (non-fog) variant compiles and runs unchanged.
 */
export const SCENE_SHADER_FOG_PROPERTIES: readonly RenderShaderPropertyDefinition[] =
    Object.freeze([
        {
            name: 'u_CameraPosition',
            type: 'vec3',
            stages: ['fragment'],
            scope: 'camera',
            inspector: { hidden: true },
        },
        {
            name: 'u_FogEnabled',
            type: 'int',
            stages: ['fragment'],
            scope: 'system',
            defaultValue: 0,
            inspector: { hidden: true },
        },
        {
            name: 'u_FogColor',
            type: 'vec3',
            stages: ['fragment'],
            scope: 'system',
            defaultValue: [0.5, 0.5, 0.5],
            inspector: { hidden: true },
        },
        {
            name: 'u_FogMode',
            type: 'int',
            stages: ['fragment'],
            scope: 'system',
            defaultValue: 0,
            inspector: { hidden: true },
        },
        {
            name: 'u_FogDensity',
            type: 'float',
            stages: ['fragment'],
            scope: 'system',
            defaultValue: 0.015,
            inspector: { hidden: true },
        },
        {
            name: 'u_FogStartEnd',
            type: 'vec2',
            stages: ['fragment'],
            scope: 'system',
            defaultValue: [0, 300],
            inspector: { hidden: true },
        },
    ]);

/** Fragment-stage helper matching the glTF `applyFog` implementation. */
export const SCENE_SHADER_FOG_DECLARATIONS: readonly string[] = Object.freeze([
    '#ifdef FOG',
    'vec3 applyFog(vec3 color, vec3 worldPos, vec3 cameraPos) {',
    '    if (u_FogEnabled == 0) return color;',
    '    float dist = length(worldPos - cameraPos);',
    '    float fogFactor = 0.0;',
    '    if (u_FogMode == 0) {',
    '        fogFactor = clamp((u_FogStartEnd.y - dist) / max(u_FogStartEnd.y - u_FogStartEnd.x, 0.001), 0.0, 1.0);',
    '    } else if (u_FogMode == 1) {',
    '        fogFactor = exp(-u_FogDensity * dist);',
    '    } else {',
    '        fogFactor = exp(-u_FogDensity * u_FogDensity * dist * dist);',
    '    }',
    '    return mix(u_FogColor, color, fogFactor);',
    '}',
    '#endif',
]);

/**
 * Applies scene fog to a tone-mapped linear colour right before gamma
 * encoding, matching the glTF pipeline's linear-space fog blend.
 */
export const SCENE_SHADER_FOG_APPLY_LINES: readonly string[] = Object.freeze([
    '#ifdef FOG',
    'tonemapped = applyFog(tonemapped, v_WorldPos, u_CameraPosition);',
    '#endif',
]);
