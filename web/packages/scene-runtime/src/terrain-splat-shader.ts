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
    [0, 1, 2, 3].flatMap((layerIndex) =>
        (
            [
                [`u_LayerMap${layerIndex}`, `Layer ${layerIndex + 1} Albedo`],
                [`u_NormalMap${layerIndex}`, `Layer ${layerIndex + 1} Normal`],
                [`u_OrmMap${layerIndex}`, `Layer ${layerIndex + 1} ORM`],
            ] as const
        ).map(([name, label]) => ({
            name,
            type: 'sampler2D' as const,
            stages: ['fragment'] as const,
            scope: 'material' as const,
            inspector: {
                label,
                group: 'Layers',
                control: 'texture' as const,
            },
        }))
    );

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
            name: 'u_MixContrast',
            type: 'float',
            stages: ['fragment'],
            scope: 'material',
            defaultValue: 0.22,
            inspector: HIDDEN_INSPECTOR,
        },
        {
            name: 'u_LayerRoughness',
            type: 'vec4',
            stages: ['fragment'],
            scope: 'material',
            defaultValue: [0.85, 0.85, 0.85, 0.85],
            inspector: HIDDEN_INSPECTOR,
        },
        {
            name: 'u_LayerNormalStrength',
            type: 'vec4',
            stages: ['fragment'],
            scope: 'material',
            defaultValue: [1, 1, 1, 1],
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
                'float terrainMacroNoise(vec2 p) {',
                '    float waveA = sin(p.x * 0.037 + p.y * 0.023);',
                '    float waveB = cos(p.x * 0.019 - p.y * 0.041);',
                '    float waveC = sin((p.x + p.y) * 0.011);',
                '    return 0.90 + 0.10 * ((waveA + waveB + waveC) / 3.0);',
                '}',
                '',
                'vec3 sampleTerrainLayer(sampler2D layerMap, float tiling, float layerSlot, float layerCount, vec3 worldNormal) {',
                '    if (layerSlot >= layerCount) {',
                '        return vec3(0.0);',
                '    }',
                '    // Fast path for flat/gentle terrain: single UV fetch.',
                '    if (worldNormal.y > 0.82) {',
                '        return texture(layerMap, v_UV * tiling).rgb;',
                '    }',
                '    // Triplanar cliff projection eliminates UV stretching on steep slopes.',
                '    vec3 blend = pow(abs(worldNormal), vec3(4.0));',
                '    blend /= max(blend.x + blend.y + blend.z, 0.0001);',
                '    float worldScale = max(tiling * 0.02, 0.001);',
                '    vec3 projX = texture(layerMap, v_WorldPos.zy * worldScale).rgb;',
                '    vec3 projY = texture(layerMap, v_UV * tiling).rgb;',
                '    vec3 projZ = texture(layerMap, v_WorldPos.xy * worldScale).rgb;',
                '    return projX * blend.x + projY * blend.y + projZ * blend.z;',
                '}',
                '',
                'float terrainLumaHeight(vec3 rgb) {',
                '    return dot(rgb, vec3(0.299, 0.587, 0.114));',
                '}',
                '',
                'vec3 applyTerrainNormalMap(sampler2D normalMap, float strength, vec3 worldNormal, vec2 uv) {',
                '    vec3 encoded = texture(normalMap, uv).xyz * 2.0 - 1.0;',
                '    encoded.xy *= strength;',
                '    vec3 up = abs(worldNormal.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);',
                '    vec3 tangent = normalize(cross(up, worldNormal));',
                '    vec3 bitangent = cross(worldNormal, tangent);',
                '    return normalize(tangent * encoded.x + bitangent * encoded.y + worldNormal * max(encoded.z, 0.0));',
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
            'vec3 surfaceNormal = normalize(v_Normal);',
            'vec4 splat = texture(u_SplatMap, v_UV);',
            'vec4 layerMask = vec4(',
            '    u_LayerCount > 0.5 ? 1.0 : 0.0,',
            '    u_LayerCount > 1.5 ? 1.0 : 0.0,',
            '    u_LayerCount > 2.5 ? 1.0 : 0.0,',
            '    u_LayerCount > 3.5 ? 1.0 : 0.0',
            ');',
            'vec4 baseWeights = max(splat * layerMask, vec4(0.0));',
            '',
            'vec3 layer0 = sampleTerrainLayer(u_LayerMap0, u_LayerTiling.x, 0.0, u_LayerCount, surfaceNormal);',
            'vec3 layer1 = sampleTerrainLayer(u_LayerMap1, u_LayerTiling.y, 1.0, u_LayerCount, surfaceNormal);',
            'vec3 layer2 = sampleTerrainLayer(u_LayerMap2, u_LayerTiling.z, 2.0, u_LayerCount, surfaceNormal);',
            'vec3 layer3 = sampleTerrainLayer(u_LayerMap3, u_LayerTiling.w, 3.0, u_LayerCount, surfaceNormal);',
            '',
            '// SurfaceMix height-aware blending driven by u_MixContrast (authorable per terrain).',
            'float mixContrast = max(u_MixContrast, 0.04);',
            'vec4 heightScores = baseWeights + vec4(',
            '    terrainLumaHeight(layer0),',
            '    terrainLumaHeight(layer1),',
            '    terrainLumaHeight(layer2),',
            '    terrainLumaHeight(layer3)',
            ') * baseWeights * 0.45;',
            'float maxScore = max(max(heightScores.r, heightScores.g), max(heightScores.b, heightScores.a));',
            'vec4 weights = max(heightScores - vec4(maxScore - mixContrast), vec4(0.0)) * layerMask;',
            'float weightTotal = max(weights.r + weights.g + weights.b + weights.a, 0.0001);',
            'weights /= weightTotal;',
            '',
            'vec3 albedo = layer0 * weights.r + layer1 * weights.g + layer2 * weights.b + layer3 * weights.a;',
            'vec4 orm0 = texture(u_OrmMap0, v_UV * u_LayerTiling.x);',
            'vec4 orm1 = texture(u_OrmMap1, v_UV * u_LayerTiling.y);',
            'vec4 orm2 = texture(u_OrmMap2, v_UV * u_LayerTiling.z);',
            'vec4 orm3 = texture(u_OrmMap3, v_UV * u_LayerTiling.w);',
            'float ormOcclusion = dot(weights, vec4(orm0.r, orm1.r, orm2.r, orm3.r));',
            'float ormRoughness = dot(weights, vec4(orm0.g, orm1.g, orm2.g, orm3.g));',
            '// World-space macro variation breaks visible texture tiling across large vistas.',
            'float macroVar = terrainMacroNoise(v_WorldPos.xz);',
            'albedo *= macroVar * ormOcclusion;',
            '// Subtle slope/horizon AO darkening inspired by CryEngine.',
            'float slopeAo = mix(0.82, 1.0, clamp(surfaceNormal.y, 0.0, 1.0));',
            'albedo *= slopeAo;',
            'vec3 mappedNormal = normalize(',
            '    applyTerrainNormalMap(u_NormalMap0, u_LayerNormalStrength.x, surfaceNormal, v_UV * u_LayerTiling.x) * weights.r +',
            '    applyTerrainNormalMap(u_NormalMap1, u_LayerNormalStrength.y, surfaceNormal, v_UV * u_LayerTiling.y) * weights.g +',
            '    applyTerrainNormalMap(u_NormalMap2, u_LayerNormalStrength.z, surfaceNormal, v_UV * u_LayerTiling.z) * weights.b +',
            '    applyTerrainNormalMap(u_NormalMap3, u_LayerNormalStrength.w, surfaceNormal, v_UV * u_LayerTiling.w) * weights.a',
            ');',
            '',
            'vec3 color = albedo;',
            'if (u_ReceiveLighting) {',
            '    vec3 n = mappedNormal;',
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
            '        float layerRough = clamp(dot(weights, u_LayerRoughness) * ormRoughness, 0.04, 1.0);',
            '        float shininess = mix(96.0, 6.0, layerRough);',
            '        float specGain = mix(0.22, 0.02, layerRough);',
            '        specular = lightRadiance * pow(max(dot(n, halfVec), 0.0), shininess) * specGain * incidence;',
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
