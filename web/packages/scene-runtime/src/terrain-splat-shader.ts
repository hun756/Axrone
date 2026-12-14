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
 * Splat-blended terrain shader: up to four albedo layers weighted by an RGBA
 * splat map, lit by the scene's ambient + directional lighting through the
 * standard lighting uniform contract (`SceneLightingUniformBinder`).
 */
export const DEFAULT_TERRAIN_SPLAT_SHADER_ID = 'Scene/TerrainSplat';

const TERRAIN_LIGHTING_LAYOUT = createLightingUniformLayout({
    maxDirectionalLights: 1,
    maxPointLights: 0,
    maxSpotLights: 0,
    maxLocalLights: 0,
});

const TERRAIN_LIGHTING_UNIFORM_NAMES = new Set([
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

const createTerrainLightingProperties = (): readonly RenderShaderPropertyDefinition[] =>
    TERRAIN_LIGHTING_LAYOUT.properties
        .filter((property) => TERRAIN_LIGHTING_UNIFORM_NAMES.has(property.name))
        .map((property) => ({
            name: property.name,
            type: property.type,
            ...(property.arrayLength !== undefined ? { arrayLength: property.arrayLength } : {}),
            stages: ['fragment'] as const,
            scope: property.scope,
            inspector: HIDDEN_INSPECTOR,
        }));

const createTerrainLayerMapProperties = (): readonly RenderShaderPropertyDefinition[] =>
    [0, 1, 2, 3].map((layerIndex) => ({
        name: `u_LayerMap${layerIndex}`,
        type: 'sampler2D' as const,
        stages: ['fragment'] as const,
        scope: 'material' as const,
        inspector: {
            label: `Layer ${layerIndex + 1} Albedo`,
            group: 'Layers',
            control: 'texture' as const,
        },
    }));

const createTerrainSplatShaderEffect = (id: string): RenderShaderEffectDefinition => ({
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
        { name: 'u_View', type: 'mat4', stages: ['vertex', 'fragment'], scope: 'camera' },
        { name: 'u_Projection', type: 'mat4', stages: ['vertex'], scope: 'camera' },
        {
            name: 'u_SplatMap',
            type: 'sampler2D',
            stages: ['fragment'],
            scope: 'material',
            inspector: { label: 'Splat Map', group: 'Layers', control: 'texture' },
        },
        ...createTerrainLayerMapProperties(),
        {
            name: 'u_LayerTiling',
            type: 'vec4',
            stages: ['fragment'],
            scope: 'material',
            defaultValue: [8, 8, 8, 8],
            inspector: HIDDEN_INSPECTOR,
        },
        {
            name: 'u_LayerCount',
            type: 'float',
            stages: ['fragment'],
            scope: 'material',
            defaultValue: 1,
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
        ...createTerrainLightingProperties(),
        ...SCENE_SHADER_FOG_PROPERTIES,
    ],
    vertex: {
        outputs: [
            { name: 'v_Normal', type: 'vec3' },
            { name: 'v_UV', type: 'vec2' },
            { name: 'v_WorldPos', type: 'vec3' },
        ],
        main: [
            'vec4 worldPos = u_Model * vec4(a_Position, 1.0);',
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
                'vec3 sampleTerrainLayer(sampler2D layerMap, float tiling, float layerSlot, float layerCount) {',
                '    if (layerSlot >= layerCount) {',
                '        return vec3(0.0);',
                '    }',
                '    return texture(layerMap, v_UV * tiling).rgb;',
                '}',
                '',
                'vec3 acesFilmTerrain(vec3 x) {',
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
            'vec4 splat = texture(u_SplatMap, v_UV);',
            '// Kullanilmayan katman kanallarini sifirla ve gecisleri keskinlestir.',
            'vec4 layerMask = vec4(',
            '    u_LayerCount > 0.5 ? 1.0 : 0.0,',
            '    u_LayerCount > 1.5 ? 1.0 : 0.0,',
            '    u_LayerCount > 2.5 ? 1.0 : 0.0,',
            '    u_LayerCount > 3.5 ? 1.0 : 0.0',
            ');',
            'vec4 weights = pow(max(splat * layerMask, vec4(0.0)), vec4(1.35));',
            'float weightTotal = max(weights.r + weights.g + weights.b + weights.a, 0.0001);',
            'weights /= weightTotal;',
            '',
            'vec3 albedo =',
            '    sampleTerrainLayer(u_LayerMap0, u_LayerTiling.x, 0.0, u_LayerCount) * weights.r +',
            '    sampleTerrainLayer(u_LayerMap1, u_LayerTiling.y, 1.0, u_LayerCount) * weights.g +',
            '    sampleTerrainLayer(u_LayerMap2, u_LayerTiling.z, 2.0, u_LayerCount) * weights.b +',
            '    sampleTerrainLayer(u_LayerMap3, u_LayerTiling.w, 3.0, u_LayerCount) * weights.a;',
            '',
            'vec3 color = albedo;',
            'if (u_ReceiveLighting) {',
            '    vec3 n = normalize(v_Normal);',
            '    float hemiFactor = clamp(n.y * 0.5 + 0.5, 0.0, 1.0);',
            '    vec3 ambient = mix(u_GroundLight, u_SkyLight, hemiFactor) * 0.65 + u_AmbientLight * 0.35;',
            '    vec3 direct = vec3(0.0);',
            '    vec3 specular = vec3(0.0);',
            '    if (u_DirectionalLightCount > 0) {',
            '        vec3 lightDirection = normalize(-u_DirectionalLightDirection[0]);',
            '        float incidence = max(dot(n, lightDirection), 0.0);',
            '        ambient = max(ambient, u_DirectionalLightAmbientColor[0]);',
            '        vec3 lightRadiance = u_DirectionalLightColor[0] * u_DirectionalLightIntensity[0];',
            '        direct = lightRadiance * incidence;',
            '        vec3 camPos = -(transpose(mat3(u_View)) * u_View[3].xyz);',
            '        vec3 viewDir = normalize(camPos - v_WorldPos);',
            '        vec3 halfVec = normalize(lightDirection + viewDir);',
            '        specular = lightRadiance * pow(max(dot(n, halfVec), 0.0), 16.0) * 0.04 * incidence;',
            '    }',
            '    color = albedo * (ambient + direct) + specular;',
            '}',
            '',
            'vec3 tonemapped = acesFilmTerrain(color);',
            ...SCENE_SHADER_FOG_APPLY_LINES,
            'vec3 mapped = pow(tonemapped, vec3(1.0 / 2.2));',
            'o_Color = vec4(mapped, 1.0);',
        ],
    },
    renderState: {
        depthTest: true,
        cull: true,
        blend: false,
    },
});

export const createTerrainSplatShaderDefinition = (
    id: string = DEFAULT_TERRAIN_SPLAT_SHADER_ID
): SceneShaderDefinition =>
    createSceneShaderDefinitionFromEffect(createTerrainSplatShaderEffect(id), {
        attributes: {
            position: 'a_Position',
            normal: 'a_Normal',
            uv0: 'a_UV',
        },
    });
