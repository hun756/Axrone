import { describe, expect, it } from 'vitest';
import {
    DEFAULT_TERRAIN_SPLAT_SHADER_ID,
    createTerrainSplatShaderDefinition,
} from '../terrain-splat-shader';

describe('createTerrainSplatShaderDefinition', () => {
    it('compiles a shader definition with splat and lighting uniforms', () => {
        const definition = createTerrainSplatShaderDefinition();

        expect(definition.id).toBe(DEFAULT_TERRAIN_SPLAT_SHADER_ID);
        expect(definition.vertexSource).toContain('uniform mat4 u_Model;');
        expect(definition.fragmentSource).toContain('uniform mat4 u_View;');
        expect(definition.fragmentSource).toContain('uniform sampler2D u_SplatMap;');
        expect(definition.fragmentSource).toContain('uniform sampler2D u_LayerMap0;');
        expect(definition.fragmentSource).toContain('uniform sampler2D u_LayerMap3;');
        expect(definition.fragmentSource).toContain('uniform sampler2D u_NormalMap0;');
        expect(definition.fragmentSource).toContain('uniform sampler2D u_NormalMap3;');
        expect(definition.fragmentSource).toContain('uniform sampler2D u_OrmMap0;');
        expect(definition.fragmentSource).toContain('uniform sampler2D u_OrmMap3;');
        expect(definition.fragmentSource).toContain('uniform vec4 u_LayerTiling;');
        expect(definition.fragmentSource).toContain('uniform vec4 u_LayerNormalStrength;');
        expect(definition.fragmentSource).toContain('uniform vec3 u_DirectionalLightDirection[1];');
        expect(definition.fragmentSource).toContain('uniform bool u_ReceiveLighting;');
        expect(definition.attributes).toEqual({
            position: 'a_Position',
            normal: 'a_Normal',
            uv0: 'a_UV',
        });
        expect(definition.uniforms).toEqual(
            expect.arrayContaining([
                'u_Model',
                'u_SplatMap',
                'u_LayerMap0',
                'u_NormalMap0',
                'u_OrmMap0',
                'u_LayerNormalStrength',
                'u_LayerCount',
                'u_DirectionalLightCount',
                'u_AmbientLight',
            ])
        );
    });

    it('declares the scene fog uniform contract and applies it under the FOG keyword', () => {
        const definition = createTerrainSplatShaderDefinition();

        expect(definition.uniforms).toEqual(
            expect.arrayContaining([
                'u_CameraPosition',
                'u_FogEnabled',
                'u_FogColor',
                'u_FogMode',
                'u_FogDensity',
                'u_FogStartEnd',
            ])
        );
        for (const uniform of [
            'u_CameraPosition',
            'u_FogEnabled',
            'u_FogColor',
            'u_FogMode',
            'u_FogDensity',
            'u_FogStartEnd',
        ]) {
            expect(definition.fragmentSource).toMatch(
                new RegExp(`uniform \\w+ ${uniform}(\\[\\d+\\])?;`)
            );
        }
        expect(definition.fragmentSource).toContain('#ifdef FOG');
        expect(definition.fragmentSource).toContain(
            'vec3 applyFog(vec3 color, vec3 worldPos, vec3 cameraPos) {'
        );
        expect(definition.fragmentSource).toContain(
            'tonemapped = applyFog(tonemapped, v_WorldPos, u_CameraPosition);'
        );
        // The fog uniforms must not be declared twice (the shader-effect
        // compiler already emits declarations from the property list).
        expect(definition.fragmentSource.match(/uniform vec3 u_FogColor;/g)).toHaveLength(1);
    });

    it('honors a custom shader id', () => {
        const definition = createTerrainSplatShaderDefinition('editor/terrain-splat');
        expect(definition.id).toBe('editor/terrain-splat');
    });

    it('includes SurfaceMix height blending, triplanar cliff projection, and macro variation', () => {
        const definition = createTerrainSplatShaderDefinition();
        expect(definition.fragmentSource).toContain('terrainMacroNoise(v_WorldPos.xz)');
        expect(definition.fragmentSource).toContain('terrainLumaHeight(');
        expect(definition.fragmentSource).toContain('v_WorldPos.zy');
        expect(definition.fragmentSource).toContain('v_WorldPos.xy');
        expect(definition.fragmentSource).toContain('slopeAo');
    });

    it('samples per-layer normal and ORM maps for PBR surface response', () => {
        const definition = createTerrainSplatShaderDefinition();
        expect(definition.fragmentSource).toContain(
            'vec3 applyTerrainNormalMap(sampler2D normalMap, float strength, vec3 worldNormal, vec2 uv) {'
        );
        expect(definition.fragmentSource).toContain('applyTerrainNormalMap(u_NormalMap0');
        expect(definition.fragmentSource).toContain('applyTerrainNormalMap(u_NormalMap3');
        expect(definition.fragmentSource).toContain('texture(u_OrmMap0');
        expect(definition.fragmentSource).toContain('texture(u_OrmMap3');
        expect(definition.fragmentSource).toContain('ormOcclusion');
        expect(definition.fragmentSource).toContain('ormRoughness');
        expect(definition.fragmentSource).toContain('vec3 n = mappedNormal;');
    });
});
