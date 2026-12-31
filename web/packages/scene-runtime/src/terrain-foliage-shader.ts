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
 * Double-sided foliage shader for batched terrain vegetation: a flat tint
 * color modulated by ambient + directional lighting through the standard
 * lighting uniform contract (`SceneLightingUniformBinder`). Culling is
 * disabled so cross-quad grass cards stay visible from both sides.
 */
export const DEFAULT_TERRAIN_FOLIAGE_SHADER_ID = 'Scene/TerrainFoliage';

const FOLIAGE_LIGHTING_LAYOUT = createLightingUniformLayout({
    maxDirectionalLights: 1,
    maxPointLights: 0,
    maxSpotLights: 0,
    maxLocalLights: 0,
});

const FOLIAGE_LIGHTING_UNIFORM_NAMES = new Set([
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

const createFoliageLightingProperties = (): readonly RenderShaderPropertyDefinition[] =>
    FOLIAGE_LIGHTING_LAYOUT.properties
        .filter((property) => FOLIAGE_LIGHTING_UNIFORM_NAMES.has(property.name))
        .map((property) => ({
            name: property.name,
            type: property.type,
            ...(property.arrayLength !== undefined ? { arrayLength: property.arrayLength } : {}),
            stages: ['fragment'] as const,
            scope: property.scope,
            inspector: HIDDEN_INSPECTOR,
        }));

const createTerrainFoliageShaderEffect = (id: string): RenderShaderEffectDefinition => ({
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
            name: 'u_TintColor',
            type: 'vec4',
            stages: ['fragment'],
            scope: 'material',
            defaultValue: [0.35, 0.62, 0.3, 1],
            inspector: { label: 'Tint Color', group: 'Foliage', control: 'color' },
        },
        {
            name: 'u_Albedo',
            type: 'sampler2D',
            stages: ['fragment'],
            scope: 'material',
            inspector: { label: 'Albedo', group: 'Foliage', control: 'texture' },
        },
        {
            name: 'u_UseAlbedo',
            type: 'bool',
            stages: ['fragment'],
            scope: 'material',
            defaultValue: false,
            inspector: HIDDEN_INSPECTOR,
        },
        {
            name: 'u_AlphaCutoff',
            type: 'float',
            stages: ['fragment'],
            scope: 'material',
            defaultValue: 0.35,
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
            name: 'u_Time',
            type: 'float',
            stages: ['vertex'],
            scope: 'frame',
            defaultValue: 0,
            inspector: HIDDEN_INSPECTOR,
        },
        {
            name: 'u_WindStrength',
            type: 'float',
            stages: ['vertex'],
            scope: 'material',
            defaultValue: 0.08,
            inspector: HIDDEN_INSPECTOR,
        },
        {
            name: 'u_WindSpeed',
            type: 'float',
            stages: ['vertex'],
            scope: 'material',
            defaultValue: 1.6,
            inspector: HIDDEN_INSPECTOR,
        },
        {
            name: 'u_FoliageLodRange',
            type: 'vec3',
            stages: ['vertex'],
            scope: 'material',
            defaultValue: [45, 110, 220],
            inspector: HIDDEN_INSPECTOR,
        },
        ...createFoliageLightingProperties(),
        ...SCENE_SHADER_FOG_PROPERTIES,
    ],
    vertex: {
        outputs: [
            { name: 'v_Normal', type: 'vec3' },
            { name: 'v_UV', type: 'vec2' },
            { name: 'v_WorldPos', type: 'vec3' },
        ],
        main: [
            'vec3 instOrigin = u_Model[3].xyz;',
            'vec3 camPos = -(transpose(mat3(u_View)) * u_View[3].xyz);',
            'float camDist = length(instOrigin - camPos);',
            'if (camDist >= u_FoliageLodRange.z) {',
            '    v_Normal = vec3(0.0, 1.0, 0.0);',
            '    v_UV = a_UV;',
            '    v_WorldPos = instOrigin;',
            '    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);',
            '    return;',
            '}',
            'float lodScale = 1.0 - smoothstep(u_FoliageLodRange.y, u_FoliageLodRange.z, camDist);',
            'vec4 worldPos = u_Model * vec4(a_Position * lodScale, 1.0);',
            'float swayMask = clamp(a_Position.y, 0.0, 1.0);',
            'float phase = worldPos.x * 0.45 + worldPos.z * 0.35 + u_Time * u_WindSpeed;',
            'worldPos.x += sin(phase) * u_WindStrength * swayMask * swayMask * lodScale;',
            'worldPos.z += cos(phase * 0.77) * u_WindStrength * 0.6 * swayMask * swayMask * lodScale;',
            'v_Normal = normalize(mat3(u_Model) * a_Normal);',
            'v_UV = a_UV;',
            'v_WorldPos = worldPos.xyz;',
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
                'vec3 acesFilmFoliage(vec3 x) {',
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
            '// Ozel model dokusu varsa onu ornekle; yoksa karta kok AO + dikey degrade uygula.',
            'vec4 sampled = texture(u_Albedo, v_UV);',
            'float tipFactor = clamp(1.0 - v_UV.y, 0.0, 1.0);',
            'float rootAO = mix(0.45, 1.0, tipFactor);',
            'vec3 base = u_UseAlbedo ? sampled.rgb : vec3(rootAO);',
            'float alpha = u_UseAlbedo ? sampled.a : 1.0;',
            'if (u_UseAlbedo && alpha < u_AlphaCutoff) {',
            '    discard;',
            '}',
            'vec3 albedo = u_TintColor.rgb * base * (u_UseAlbedo ? mix(0.7, 1.0, tipFactor) : 1.0);',
            '',
            'vec3 color = albedo;',
            'if (u_ReceiveLighting) {',
            '    vec3 n = normalize(v_Normal);',
            '    if (!gl_FrontFacing) {',
            '        n = -n;',
            '    }',
            '    float hemiFactor = clamp(n.y * 0.5 + 0.5, 0.0, 1.0);',
            '    vec3 ambient = mix(u_GroundLight, u_SkyLight, hemiFactor) * 0.65 + u_AmbientLight * 0.35;',
            '    vec3 direct = vec3(0.0);',
            '    if (u_DirectionalLightCount > 0) {',
            '        vec3 lightDirection = normalize(-u_DirectionalLightDirection[0]);',
            '        // Cift tarafli yaprak/cim icin wrap-diffuse + translucency yaklasikligi.',
            '        float wrapIncidence = max(0.0, (dot(n, lightDirection) + 0.35) / 1.35);',
            '        ambient = max(ambient, u_DirectionalLightAmbientColor[0]);',
            '        direct = u_DirectionalLightColor[0] * u_DirectionalLightIntensity[0] * wrapIncidence;',
            '    }',
            '    color = albedo * (ambient + direct);',
            '}',
            '',
            'vec3 tonemapped = acesFilmFoliage(color);',
            ...SCENE_SHADER_FOG_APPLY_LINES,
            'vec3 mapped = pow(tonemapped, vec3(1.0 / 2.2));',
            'o_Color = vec4(mapped, u_TintColor.a * alpha);',
        ],
    },
    renderState: {
        depthTest: true,
        cull: false,
        blend: false,
    },
});

export const createTerrainFoliageShaderDefinition = (
    id: string = DEFAULT_TERRAIN_FOLIAGE_SHADER_ID
): SceneShaderDefinition =>
    createSceneShaderDefinitionFromEffect(createTerrainFoliageShaderEffect(id), {
        attributes: {
            position: 'a_Position',
            normal: 'a_Normal',
            uv0: 'a_UV',
        },
    });
