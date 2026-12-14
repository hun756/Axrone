import { describe, expect, it } from 'vitest';
import {
    DEFAULT_SCENE_WATER_SHADER_ID,
    createWaterShaderDefinition,
} from '../water-shader';

describe('createWaterShaderDefinition', () => {
    it('provides a blended water shader with the water model contract uniforms', () => {
        const definition = createWaterShaderDefinition();

        expect(definition.id).toBe(DEFAULT_SCENE_WATER_SHADER_ID);
        expect(definition.blend).toBe(true);
        expect(definition.cull).toBe(false);
        expect(definition.effect?.renderState).toEqual(
            expect.objectContaining({
                depthTest: true,
                depthWrite: false,
                cull: false,
                blend: true,
            })
        );
        expect(definition.attributes).toEqual({
            position: 'a_Position',
            normal: 'a_Normal',
            uv0: 'a_UV',
        });
        for (const uniform of [
            '_WaterWaveAmplitude',
            '_WaterWaveFrequency',
            '_WaterWaveSpeed',
            '_WaterDeepColor',
            '_WaterFresnelPower',
            '_WaterRippleScale',
            '_WaterRippleSpeed',
            '_WaterFoamColor',
            '_WaterFoamThreshold',
            '_WaterOpacity',
            'u_DirectionalLightDirection',
            'u_CameraPosition',
            'u_FogEnabled',
            'u_FogColor',
            'u_FogMode',
            'u_FogDensity',
            'u_FogStartEnd',
        ]) {
            expect(definition.uniforms).toContain(uniform);
        }
        expect(definition.vertexSource).toContain('uniform float _WaterWaveAmplitude;');
        expect(definition.fragmentSource).toContain('uniform vec3 _WaterDeepColor;');
        expect(definition.fragmentSource).toContain('#ifdef FOG');
        expect(definition.fragmentSource).toContain(
            'tonemapped = applyFog(tonemapped, v_WorldPos, u_CameraPosition);'
        );
        expect(definition.fragmentSource.match(/uniform vec3 u_FogColor;/g)).toHaveLength(1);
    });

    it('honors a custom shader id', () => {
        const definition = createWaterShaderDefinition('custom/water');
        expect(definition.id).toBe('custom/water');
    });
});
