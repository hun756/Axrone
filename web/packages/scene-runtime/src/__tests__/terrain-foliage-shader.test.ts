import { describe, expect, it } from 'vitest';
import {
    DEFAULT_TERRAIN_FOLIAGE_SHADER_ID,
    createTerrainFoliageShaderDefinition,
} from '../terrain-foliage-shader';

describe('createTerrainFoliageShaderDefinition', () => {
    it('compiles a double-sided definition with tint and lighting uniforms', () => {
        const definition = createTerrainFoliageShaderDefinition();

        expect(definition.id).toBe(DEFAULT_TERRAIN_FOLIAGE_SHADER_ID);
        expect(definition.vertexSource).toContain('uniform mat4 u_Model;');
        expect(definition.fragmentSource).toContain('uniform vec4 u_TintColor;');
        expect(definition.fragmentSource).toContain('uniform sampler2D u_Albedo;');
        expect(definition.fragmentSource).toContain('uniform bool u_UseAlbedo;');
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
                'u_TintColor',
                'u_DirectionalLightCount',
                'u_AmbientLight',
            ])
        );
        expect(definition.cull).toBe(false);
    });

    it('declares the scene fog uniform contract and applies it under the FOG keyword', () => {
        const definition = createTerrainFoliageShaderDefinition();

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
        expect(definition.vertexSource).toContain('out vec3 v_WorldPos;');
        expect(definition.vertexSource).toContain('v_WorldPos = worldPos.xyz;');
        expect(definition.fragmentSource).toContain('in vec3 v_WorldPos;');
        expect(definition.fragmentSource).toContain('#ifdef FOG');
        expect(definition.fragmentSource).toContain(
            'vec3 applyFog(vec3 color, vec3 worldPos, vec3 cameraPos) {'
        );
        expect(definition.fragmentSource).toContain(
            'tonemapped = applyFog(tonemapped, v_WorldPos, u_CameraPosition);'
        );
        expect(definition.fragmentSource.match(/uniform vec3 u_FogColor;/g)).toHaveLength(1);
    });

    it('honors a custom shader id', () => {
        const definition = createTerrainFoliageShaderDefinition('editor/terrain-foliage');
        expect(definition.id).toBe('editor/terrain-foliage');
    });
});
