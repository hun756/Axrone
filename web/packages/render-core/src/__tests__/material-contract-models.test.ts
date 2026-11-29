import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    BUILTIN_MATERIAL_MODELS,
    BUILTIN_MATERIAL_MODELS_V1,
    MATERIAL_DOMAINS,
    MATERIAL_EXTERNAL_UNIFORMS,
    MATERIAL_MODEL_REGISTRY,
    getMaterialDomainDefinition,
    getMaterialExternalUniform,
    getMaterialModelDefinition,
    isMaterialExternalUniformName,
    isMaterialSlotValueType,
    listMaterialDomains,
    listMaterialExternalUniformNames,
    listMaterialExternalUniforms,
    listMaterialModelDefinitions,
    resolveMaterialModelCapability,
    resolveModelIdFromLegacyShaderId,
    resolveModelOutputSlot,
    resolveModelStageSlots,
    resolveOutputSlotCapability,
    resolveShaderIdFromModelId,
    serializeMaterialModels,
    validateBuiltinMaterialModels,
    validateMaterialExternalUniforms,
} from '@axrone/render-core/material-contract';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const modelsJsonPath = path.join(testDir, '..', 'material-models.json');

describe('material model contract domains and registry', () => {
    it('defines all four contract domains including surface, decal, post-process, and supported volume', () => {
        expect(listMaterialDomains()).toBe(MATERIAL_DOMAINS);
        expect(MATERIAL_DOMAINS.map((domain) => domain.id)).toEqual([
            'surface',
            'decal',
            'post-process',
            'volume',
        ]);
        expect(getMaterialDomainDefinition('volume')?.capabilities[0]?.status).toBe('supported');
        expect(getMaterialDomainDefinition('decal')?.supportsDepthOffset).toBe(true);
        expect(getMaterialDomainDefinition('post-process')?.supportsVertexOffset).toBe(false);
    });

    it('registers all 13 Material Models cleanly without disturbing V1', () => {
        expect(BUILTIN_MATERIAL_MODELS_V1).toHaveLength(3);
        expect(listMaterialModelDefinitions()).toBe(BUILTIN_MATERIAL_MODELS);
        expect(BUILTIN_MATERIAL_MODELS.map((model) => model.id)).toEqual([
            'pbr',
            'unlit',
            'toon',
            'hair',
            'cloth',
            'water',
            'foliage',
            'sprite',
            'particle',
            'composable',
            'decal',
            'post-process',
            'volume',
        ]);
        expect(MATERIAL_MODEL_REGISTRY.size).toBe(13);
        expect(getMaterialModelDefinition('pbr')?.passPlan.map((pass) => pass.id)).toContain('refraction-copy');
        expect(getMaterialModelDefinition('pbr')?.passPlan.map((pass) => pass.id)).toContain('sss-blur');
    });

    it('passes structural contract validation across every model', () => {
        const validation = validateBuiltinMaterialModels();
        expect(validation.errors).toEqual([]);
        expect(validation.valid).toBe(true);
    });

    it('upgrades V1 models with ambientOcclusion, opacityMap, and depthOffset slots', () => {
        expect(resolveModelOutputSlot('pbr', 'ambientOcclusion')?.bindingKey).toBe('_OcclusionFactor');
        expect(resolveModelOutputSlot('pbr', 'opacityMap')?.bindingKey).toBe('_OpacityTexture');
        expect(resolveModelOutputSlot('pbr', 'depthOffset')?.bindingKey).toBe('_DepthOffset');
        expect(resolveModelOutputSlot('toon', 'ambientOcclusion')?.capability).toBe('supported');
        expect(resolveModelOutputSlot('unlit', 'opacityMap')?.capability).toBe('supported');
        expect(resolveModelOutputSlot('composable', 'surfaceAttributes')?.valueType).toBe(
            'surfaceAttributes'
        );
        expect(isMaterialSlotValueType('surfaceAttributes')).toBe(true);
    });

    it('declares animated vertex channels on water and foliage models', () => {
        expect(resolveModelStageSlots('water', 'vertex')).toEqual([
            'vertexOffset',
            'waveAmplitude',
            'waveFrequency',
            'waveSpeed',
        ]);
        expect(resolveModelStageSlots('foliage', 'vertex')).toEqual([
            'vertexOffset',
            'windStrength',
            'windSpeed',
            'windTurbulence',
        ]);
        expect(getMaterialModelDefinition('foliage')?.passPlan[0]?.cullMode).toBe('none');
    });

    it('evaluates Render Profile capability matrices consistently', () => {
        expect(resolveMaterialModelCapability('hair', 'webgl2-standard')?.status).toBe('supported');
        expect(resolveMaterialModelCapability('toon', 'webgl2-minimal')?.status).toBe('unsupported');
        expect(resolveOutputSlotCapability('pbr', 'clearcoat', 'webgl2-standard')).toBe('supported');
        expect(resolveOutputSlotCapability('pbr', 'clearcoat', 'webgl2-minimal')).toBe('unsupported');
        expect(resolveOutputSlotCapability('pbr', 'baseColor', 'native')).toBe('partial');
        expect(resolveOutputSlotCapability('water', 'foamColor', 'native')).toBe('unsupported');
    });

    it('maps legacy and current shader IDs onto canonical Material Model IDs round-trip', () => {
        for (const model of BUILTIN_MATERIAL_MODELS) {
            if (model.id === 'composable') {
                continue;
            }
            expect(resolveModelIdFromLegacyShaderId(model.defaultShaderId)).toBe(model.id);
            expect(resolveShaderIdFromModelId(model.id)).toBe(model.defaultShaderId);
        }
        expect(resolveModelIdFromLegacyShaderId('scene/particle-point')).toBe('particle');
    });
});

describe('material model contract json artifact', () => {
    it('matches serializeMaterialModels() byte for byte', () => {
        const onDisk = fs.readFileSync(modelsJsonPath, 'utf8').replace(/\r\n/g, '\n');
        expect(onDisk).toBe(serializeMaterialModels());
    });
});

describe('material model contract external uniforms', () => {
    it('passes structural validation of the engine-supplied uniform registry', () => {
        const validation = validateMaterialExternalUniforms();
        expect(validation.errors).toEqual([]);
        expect(validation.valid).toBe(true);
    });

    it('pins exactly five externals in a fixed order and partitions them 3 frame / 2 object', () => {
        expect(MATERIAL_EXTERNAL_UNIFORMS).toHaveLength(5);
        expect(listMaterialExternalUniformNames()).toEqual([
            '_RenderTargetSize',
            '_MainLightDirection',
            '_MainLightColor',
            '_ObjectBoundsCenter',
            '_ObjectBoundsSize',
        ]);
        expect(listMaterialExternalUniforms()).toBe(MATERIAL_EXTERNAL_UNIFORMS);

        const frame = listMaterialExternalUniforms('frame');
        const object = listMaterialExternalUniforms('object');
        expect(frame.map((uniform) => uniform.name)).toEqual([
            '_RenderTargetSize',
            '_MainLightDirection',
            '_MainLightColor',
        ]);
        expect(object.map((uniform) => uniform.name)).toEqual([
            '_ObjectBoundsCenter',
            '_ObjectBoundsSize',
        ]);
        // The two scopes are an exact partition: nothing dropped, nothing double-counted.
        expect(frame.length + object.length).toBe(MATERIAL_EXTERNAL_UNIFORMS.length);
        expect(getMaterialExternalUniform('_MainLightColor')?.scope).toBe('frame');
        expect(getMaterialExternalUniform('nope')).toBeUndefined();
    });

    it('names underscore-prefixed uniforms with unique semantics and non-empty stages', () => {
        const semantics = new Set<string>();
        for (const uniform of MATERIAL_EXTERNAL_UNIFORMS) {
            expect(uniform.name.startsWith('_'), `name ${uniform.name}`).toBe(true);
            expect(uniform.stages.length, `stages of ${uniform.name}`).toBeGreaterThan(0);
            expect(uniform.label.length, `label of ${uniform.name}`).toBeGreaterThan(0);
            expect(uniform.description.length, `description of ${uniform.name}`).toBeGreaterThan(0);
            expect(
                semantics.has(uniform.semantic),
                `semantic ${uniform.semantic} must be unique`
            ).toBe(false);
            semantics.add(uniform.semantic);
        }
        expect(semantics.size).toBe(MATERIAL_EXTERNAL_UNIFORMS.length);
    });

    it('reaches the vertex stage for the light and bounds inputs only', () => {
        // `_RenderTargetSize` is sampled purely in fragment code (screen-space
        // UV recovery), so it must NOT advertise a vertex stage; the four
        // geometry/lighting inputs are needed in the vertex stage too.
        const vertexCapable = MATERIAL_EXTERNAL_UNIFORMS.filter((uniform) =>
            uniform.stages.includes('vertex')
        ).map((uniform) => uniform.name);

        expect(vertexCapable.sort()).toEqual(
            [
                '_MainLightColor',
                '_MainLightDirection',
                '_ObjectBoundsCenter',
                '_ObjectBoundsSize',
            ].sort()
        );
        expect(getMaterialExternalUniform('_RenderTargetSize')?.stages).toEqual(['fragment']);
    });

    it('pins the documented fallback values of every external uniform', () => {
        // A shader that samples an external before the provider has fed it reads
        // these defaults, so they are part of the contract, not documentation.
        const defaults = new Map(
            MATERIAL_EXTERNAL_UNIFORMS.map((uniform) => [uniform.name, [...uniform.defaultValue]])
        );

        expect([...defaults.get('_RenderTargetSize')!]).toEqual([1, 1]);
        expect([...defaults.get('_MainLightDirection')!]).toEqual([0, 1, 0]);
        expect([...defaults.get('_MainLightColor')!]).toEqual([1, 1, 1]);
        expect([...defaults.get('_ObjectBoundsCenter')!]).toEqual([0, 0, 0]);
        expect([...defaults.get('_ObjectBoundsSize')!]).toEqual([1, 1, 1]);

        // The default width must match the declared component count, which is
        // what validateMaterialExternalUniforms() checks structurally.
        for (const uniform of MATERIAL_EXTERNAL_UNIFORMS) {
            const expectedComponents = uniform.valueType === 'vec2' ? 2 : 3;
            expect(
                uniform.defaultValue.length,
                `default width of ${uniform.name}`
            ).toBe(expectedComponents);
        }
    });

    it('keeps the registry out of the model contract: no bindingKey collision', () => {
        // The models are the author-facing contract; the external registry is
        // engine-owned. A shared binding key would let an authored slot shadow
        // an engine value, so this must stay empty by construction.
        expect(BUILTIN_MATERIAL_MODELS).toHaveLength(13);
        expect(MATERIAL_MODEL_REGISTRY.size).toBe(13);

        const externalNames = new Set<string>(MATERIAL_EXTERNAL_UNIFORMS.map((u) => u.name));
        const collisions: string[] = [];
        for (const model of BUILTIN_MATERIAL_MODELS) {
            for (const slot of model.outputSlots) {
                if (slot.bindingKey && externalNames.has(slot.bindingKey)) {
                    collisions.push(`${model.id}:${slot.key} -> ${slot.bindingKey}`);
                }
            }
        }

        expect(collisions).toEqual([]);
        // Two-sided proof that the name map is real and not a wildcard.
        expect(isMaterialExternalUniformName('_BaseColorFactor')).toBe(false);
        expect(isMaterialExternalUniformName('_MainLightColor')).toBe(true);
        expect(isMaterialExternalUniformName('MainLightColor')).toBe(false);
        expect(isMaterialExternalUniformName('')).toBe(false);
    });
});
