import { createLightingUniformLayout } from '@axrone/lighting';
import type {
    RenderShaderEffectDefinition,
    RenderShaderPropertyDefinition,
} from '@axrone/render-core/shader-effect';
import { createSceneShaderDefinitionFromEffect } from './shader-effect';
import {
    SCENE_SHADER_FOG_APPLY_LINES,
    SCENE_SHADER_FOG_DECLARATIONS,
    SCENE_SHADER_FOG_PROPERTIES,
} from './shader-fog';
import type { SceneShaderDefinition } from './types';

/**
 * Built-in water shader matching the core `water` material shading model and
 * its contract binding keys (`_WaterDeepColor`, `_WaterFresnelPower`, ...).
 *
 * Renders as a blended, depth-tested surface without depth writes: animated
 * vertex waves, fresnel/deep-colour blend, ripple foam and standard scene
 * lighting, plus the shared `#ifdef FOG` scene fog contract.
 */
export const DEFAULT_SCENE_WATER_SHADER_ID = 'Scene/Water';

const WATER_LIGHTING_LAYOUT = createLightingUniformLayout({
    maxDirectionalLights: 1,
    maxPointLights: 0,
    maxSpotLights: 0,
    maxLocalLights: 0,
});

const WATER_LIGHTING_UNIFORM_NAMES = new Set([
    'u_AmbientLight',
    'u_SkyLight',
    'u_GroundLight',
    'u_DirectionalLightCount',
    'u_DirectionalLightDirection',
    'u_DirectionalLightColor',
    'u_DirectionalLightAmbientColor',
    'u_DirectionalLightIntensity',
]);

const HIDDEN_INSPECTOR = Object.freeze({ hidden: true } as const);

const createWaterLightingProperties = (): readonly RenderShaderPropertyDefinition[] =>
    WATER_LIGHTING_LAYOUT.properties
        .filter((property) => WATER_LIGHTING_UNIFORM_NAMES.has(property.name))
        .map((property) => ({
            name: property.name,
            type: property.type,
            ...(property.arrayLength !== undefined ? { arrayLength: property.arrayLength } : {}),
            stages: ['fragment'] as const,
            scope: property.scope,
            inspector: HIDDEN_INSPECTOR,
        }));

const createWaterShaderEffect = (id: string): RenderShaderEffectDefinition => ({
    format: 'axrone.shader/effect',
    version: 1,
    id,
    attributes: [
        { name: 'a_Position', type: 'vec3', location: 0 },
        { name: 'a_Normal', type: 'vec3', location: 1 },
        { name: 'a_UV', type: 'vec2', location: 2 },
    ],
    properties: [
        { name: 'u_Model', type: 'mat4', stages: ['vertex'], scope: 'object' },
        { name: 'u_View', type: 'mat4', stages: ['vertex'], scope: 'camera' },
        { name: 'u_Projection', type: 'mat4', stages: ['vertex'], scope: 'camera' },
        {
            name: 'u_Time',
            type: 'float',
            stages: ['vertex', 'fragment'],
            scope: 'frame',
            defaultValue: 0,
            inspector: HIDDEN_INSPECTOR,
        },
        {
            name: 'u_ReceiveLighting',
            type: 'bool',
            stages: ['fragment'],
            scope: 'object',
            defaultValue: true,
            inspector: HIDDEN_INSPECTOR,
        },
        {
            name: '_BaseColorFactor',
            type: 'vec4',
            stages: ['fragment'],
            scope: 'material',
            defaultValue: [1, 1, 1, 1],
            inspector: { label: 'Surface Color', group: 'Water', control: 'color' },
        },
        {
            name: '_WaterWaveAmplitude',
            type: 'float',
            stages: ['vertex'],
            scope: 'material',
            defaultValue: 0.12,
            inspector: { label: 'Wave Amplitude', group: 'Waves' },
        },
        {
            name: '_WaterWaveFrequency',
            type: 'float',
            stages: ['vertex'],
            scope: 'material',
            defaultValue: 1.8,
            inspector: { label: 'Wave Frequency', group: 'Waves' },
        },
        {
            name: '_WaterWaveSpeed',
            type: 'float',
            stages: ['vertex'],
            scope: 'material',
            defaultValue: 1.4,
            inspector: { label: 'Wave Speed', group: 'Waves' },
        },
        {
            name: '_WaterDeepColor',
            type: 'vec3',
            stages: ['fragment'],
            scope: 'material',
            defaultValue: [0.03, 0.16, 0.28],
            inspector: { label: 'Deep Color', group: 'Water', control: 'color' },
        },
        {
            name: '_WaterFresnelPower',
            type: 'float',
            stages: ['fragment'],
            scope: 'material',
            defaultValue: 4,
            inspector: { label: 'Fresnel Power', group: 'Water' },
        },
        {
            name: '_WaterRippleScale',
            type: 'float',
            stages: ['fragment'],
            scope: 'material',
            defaultValue: 4,
            inspector: { label: 'Ripple Scale', group: 'Water' },
        },
        {
            name: '_WaterRippleSpeed',
            type: 'float',
            stages: ['fragment'],
            scope: 'material',
            defaultValue: 0.6,
            inspector: { label: 'Ripple Speed', group: 'Water' },
        },
        {
            name: '_WaterFoamColor',
            type: 'vec3',
            stages: ['fragment'],
            scope: 'material',
            defaultValue: [0.95, 0.98, 1],
            inspector: { label: 'Foam Color', group: 'Foam', control: 'color' },
        },
        {
            name: '_WaterFoamThreshold',
            type: 'float',
            stages: ['fragment'],
            scope: 'material',
            defaultValue: 0.72,
            inspector: { label: 'Foam Threshold', group: 'Foam' },
        },
        {
            name: '_WaterOpacity',
            type: 'float',
            stages: ['fragment'],
            scope: 'material',
            defaultValue: 0.82,
            inspector: { label: 'Opacity', group: 'Water' },
        },
        ...createWaterLightingProperties(),
        ...SCENE_SHADER_FOG_PROPERTIES,
    ],
    vertex: {
        outputs: [
            { name: 'v_Normal', type: 'vec3' },
            { name: 'v_UV', type: 'vec2' },
            { name: 'v_WorldPos', type: 'vec3' },
        ],
        main: [
            'vec4 localPos = vec4(a_Position, 1.0);',
            'float wavePhase = localPos.x * _WaterWaveFrequency + localPos.z * (_WaterWaveFrequency * 0.8) + u_Time * _WaterWaveSpeed;',
            'localPos.y += sin(wavePhase) * _WaterWaveAmplitude + cos(wavePhase * 0.73) * (_WaterWaveAmplitude * 0.5);',
            'vec4 worldPos = u_Model * localPos;',
            'v_WorldPos = worldPos.xyz;',
            'v_Normal = normalize(mat3(u_Model) * a_Normal);',
            'v_UV = a_UV;',
            'gl_Position = u_Projection * u_View * worldPos;',
        ],
    },
    fragment: {
        precision: 'highp',
        inputs: [
            { name: 'v_Normal', type: 'vec3' },
            { name: 'v_UV', type: 'vec2' },
            { name: 'v_WorldPos', type: 'vec3' },
        ],
        outputs: [{ name: 'o_Color', type: 'vec4' }],
        declarations: [
            [
                'vec3 acesFilmWater(vec3 x) {',
                '    const float a = 2.51;',
                '    const float b = 0.03;',
                '    const float c = 2.43;',
                '    const float d = 0.59;',
                '    const float e = 0.14;',
                '    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);',
                '}',
            ],
            SCENE_SHADER_FOG_DECLARATIONS,
        ],
        main: [
            'float ripplePhaseX = v_UV.x * _WaterRippleScale + u_Time * _WaterRippleSpeed;',
            'float ripplePhaseY = v_UV.y * _WaterRippleScale - u_Time * _WaterRippleSpeed;',
            'vec3 N = normalize(v_Normal + vec3(sin(ripplePhaseX) * 0.08, 0.0, cos(ripplePhaseY) * 0.08));',
            'vec3 V = normalize(u_CameraPosition - v_WorldPos);',
            'float fresnel = pow(1.0 - max(dot(N, V), 0.0), max(_WaterFresnelPower, 0.5));',
            'vec3 waterColor = mix(_WaterDeepColor, _BaseColorFactor.rgb, clamp(1.0 - fresnel * 0.65, 0.0, 1.0));',
            'float ripplePeak = abs(sin(ripplePhaseX) * cos(ripplePhaseY));',
            'float foamMask = smoothstep(_WaterFoamThreshold, 1.0, ripplePeak + fresnel * 0.25);',
            'vec3 color = mix(waterColor, _WaterFoamColor, clamp(foamMask, 0.0, 1.0));',
            'if (u_ReceiveLighting) {',
            '    float hemiFactor = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);',
            '    vec3 ambient = mix(u_GroundLight, u_SkyLight, hemiFactor) * 0.65 + u_AmbientLight * 0.35;',
            '    vec3 direct = vec3(0.0);',
            '    if (u_DirectionalLightCount > 0) {',
            '        vec3 lightDirection = normalize(-u_DirectionalLightDirection[0]);',
            '        float incidence = max(dot(N, lightDirection), 0.0);',
            '        ambient = max(ambient, u_DirectionalLightAmbientColor[0]);',
            '        direct = u_DirectionalLightColor[0] * u_DirectionalLightIntensity[0] * incidence;',
            '    }',
            '    color *= ambient + direct;',
            '}',
            'vec3 tonemapped = acesFilmWater(color);',
            ...SCENE_SHADER_FOG_APPLY_LINES,
            'vec3 mapped = pow(tonemapped, vec3(1.0 / 2.2));',
            'o_Color = vec4(mapped, clamp(_BaseColorFactor.a * _WaterOpacity + foamMask * 0.2, 0.0, 1.0));',
        ],
    },
    renderState: {
        depthTest: true,
        depthWrite: false,
        cull: false,
        blend: true,
    },
});

export const createWaterShaderDefinition = (
    id: string = DEFAULT_SCENE_WATER_SHADER_ID
): SceneShaderDefinition =>
    createSceneShaderDefinitionFromEffect(createWaterShaderEffect(id), {
        attributes: {
            position: 'a_Position',
            normal: 'a_Normal',
            uv0: 'a_UV',
        },
    });
