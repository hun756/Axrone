import type {
    MaterialCapabilityStatus,
    MaterialModelCapabilityMatrixEntry,
    MaterialOutputSlotDefinition,
    MaterialSlotValueType,
    MaterialStageContractDefinition,
    MaterialStageId,
} from './types';

export const CONTRACT_VERSION = 2 as const;

export const CAP_SUPPORTED: MaterialCapabilityStatus = 'supported';
export const CAP_PARTIAL: MaterialCapabilityStatus = 'partial';
export const CAP_UNSUPPORTED: MaterialCapabilityStatus = 'unsupported';

export const MODEL_VERTEX_STAGE_LABEL = 'Vertex Stage';
export const MODEL_FRAGMENT_STAGE_LABEL = 'Surface Stage';
export const NATIVE_PENDING_NOTE =
    'C# native runtime parity for extended models is scheduled for a follow-up wave.';

const makeSlot = (
    key: string,
    label: string,
    stage: MaterialStageId,
    section: string,
    valueType: MaterialSlotValueType,
    semantic: string,
    options: {
        readonly bindingKey?: string;
        readonly defaultValue?: string;
        readonly optional?: boolean;
        readonly advanced?: boolean;
        readonly capability?: MaterialCapabilityStatus;
        readonly description?: string;
    } = {}
): MaterialOutputSlotDefinition => ({
    key,
    label,
    stage,
    section,
    valueType,
    ...(options.bindingKey !== undefined ? { bindingKey: options.bindingKey } : {}),
    semantic,
    ...(options.defaultValue !== undefined ? { defaultValue: options.defaultValue } : {}),
    ...(options.optional !== undefined ? { optional: options.optional } : {}),
    ...(options.advanced !== undefined ? { advanced: options.advanced } : {}),
    capability: options.capability ?? CAP_SUPPORTED,
    ...(options.description !== undefined ? { description: options.description } : {}),
});

const vertexOffsetSlot = (capability: MaterialCapabilityStatus = CAP_PARTIAL) =>
    makeSlot('vertexOffset', 'Vertex Offset', 'vertex', 'vertex', 'vec3', 'vertex.offset', {
        bindingKey: '_VertexOffset',
        defaultValue: '[0, 0, 0]',
        optional: true,
        capability,
        description: 'Per-vertex object-space offset compiled into generated vertex shaders.',
    });

const depthOffsetSlot = (section = 'advanced', defaultValue = '0') =>
    makeSlot('depthOffset', 'Depth Offset', 'fragment', section, 'float', 'fragment.depthOffset', {
        bindingKey: '_DepthOffset',
        defaultValue,
        optional: true,
        advanced: section === 'advanced',
        capability: CAP_PARTIAL,
        description: 'Fragment depth bias applied in decal, water, and post-process paths.',
    });

const baseSurfaceSlots = (options: {
    readonly includeNormal?: boolean;
    readonly normalOptional?: boolean;
    readonly includeOcclusion?: boolean;
    readonly includeOpacityMask?: boolean;
    readonly defaultRoughness?: string;
    readonly defaultOpacity?: string;
    readonly defaultAlphaCutoff?: string;
} = {}): readonly MaterialOutputSlotDefinition[] => {
    const slots: MaterialOutputSlotDefinition[] = [
        makeSlot('baseColor', 'Base Color', 'fragment', 'surface', 'vec3', 'surface.baseColor', {
            bindingKey: '_BaseColorFactor',
            defaultValue: '[1, 1, 1]',
        }),
    ];
    if (options.includeNormal) {
        slots.push(
            makeSlot('normal', 'Normal', 'fragment', 'surface', 'vec3', 'surface.normal', {
                bindingKey: '_NormalTexture',
                defaultValue: '[0.5, 0.5, 1]',
                optional: options.normalOptional ?? true,
            })
        );
    }
    if (options.includeOcclusion) {
        slots.push(
            makeSlot(
                'ambientOcclusion',
                'Ambient Occlusion',
                'fragment',
                'surface',
                'float',
                'surface.ambientOcclusion',
                {
                    bindingKey: '_OcclusionFactor',
                    defaultValue: '1',
                    optional: true,
                    description: 'Scalar ambient occlusion factor plus _OcclusionTexture strength.',
                }
            )
        );
    }
    slots.push(
        makeSlot('opacity', 'Opacity', 'fragment', 'surface', 'float', 'surface.opacity', {
            bindingKey: '_OpacityFactor',
            defaultValue: options.defaultOpacity ?? '1',
            optional: true,
        })
    );
    if (options.includeOpacityMask !== false) {
        slots.push(
            makeSlot(
                'opacityMask',
                'Opacity Mask',
                'fragment',
                'surface',
                'float',
                'surface.opacityMask',
                {
                    bindingKey: '_AlphaCutoff',
                    defaultValue: options.defaultAlphaCutoff ?? '0.5',
                    optional: true,
                }
            )
        );
    }
    slots.push(
        makeSlot(
            'opacityMap',
            'Opacity Map',
            'fragment',
            'surface',
            'tex',
            'surface.opacityMap',
            {
                bindingKey: '_OpacityTexture',
                defaultValue: 'white',
                optional: true,
                description: 'Dedicated alpha/mask texture sampled via _OpacityTexture.',
            }
        ),
        makeSlot('emission', 'Emission', 'fragment', 'surface', 'vec3', 'surface.emission', {
            bindingKey: '_EmissiveFactor',
            defaultValue: '[0, 0, 0]',
            optional: true,
        }),
        makeSlot(
            'emissionIntensity',
            'Emission Intensity',
            'fragment',
            'surface',
            'float',
            'surface.emissionIntensity',
            {
                bindingKey: '_EmissiveIntensity',
                defaultValue: '1',
                optional: true,
                advanced: true,
            }
        )
    );
    if (options.defaultRoughness !== undefined) {
        slots.splice(
            1,
            0,
            makeSlot(
                'roughness',
                'Roughness',
                'fragment',
                'surface',
                'float',
                'surface.roughness',
                {
                    bindingKey: '_RoughnessFactor',
                    defaultValue: options.defaultRoughness,
                }
            )
        );
    }
    return slots;
};

const pbrFeatureSlots = (advanced = true): readonly MaterialOutputSlotDefinition[] => [
    makeSlot('metallic', 'Metallic', 'fragment', 'surface', 'float', 'surface.metallic', {
        bindingKey: '_MetallicFactor',
        defaultValue: '0',
    }),
    makeSlot('roughness', 'Roughness', 'fragment', 'surface', 'float', 'surface.roughness', {
        bindingKey: '_RoughnessFactor',
        defaultValue: '0.5',
    }),
    makeSlot('clearcoat', 'Clearcoat', 'fragment', 'clearcoat', 'float', 'clearcoat.factor', {
        bindingKey: '_ClearcoatFactor',
        defaultValue: '0',
        optional: true,
        advanced,
    }),
    makeSlot(
        'clearcoatRoughness',
        'Clearcoat Roughness',
        'fragment',
        'clearcoat',
        'float',
        'clearcoat.roughness',
        {
            bindingKey: '_ClearcoatRoughnessFactor',
            defaultValue: '0',
            optional: true,
            advanced,
        }
    ),
    makeSlot(
        'clearcoatNormal',
        'Clearcoat Normal',
        'fragment',
        'clearcoat',
        'vec3',
        'clearcoat.normal',
        {
            bindingKey: '_ClearcoatNormalTexture',
            defaultValue: '[0.5, 0.5, 1]',
            optional: true,
            advanced,
        }
    ),
    makeSlot(
        'clearcoatNormalScale',
        'Clearcoat Normal Scale',
        'fragment',
        'clearcoat',
        'float',
        'clearcoat.normalScale',
        {
            bindingKey: '_ClearcoatNormalTexture_Scale',
            defaultValue: '1',
            optional: true,
            advanced,
        }
    ),
    makeSlot('sheen', 'Sheen', 'fragment', 'sheen', 'float', 'sheen.factor', {
        bindingKey: '_SheenFactor',
        defaultValue: '0',
        optional: true,
        advanced,
    }),
    makeSlot('sheenColor', 'Sheen Color', 'fragment', 'sheen', 'vec3', 'sheen.color', {
        bindingKey: '_SheenColorFactor',
        defaultValue: '[1, 1, 1]',
        optional: true,
        advanced,
    }),
    makeSlot('sheenRoughness', 'Sheen Roughness', 'fragment', 'sheen', 'float', 'sheen.roughness', {
        bindingKey: '_SheenRoughnessFactor',
        defaultValue: '0.5',
        optional: true,
        advanced,
    }),
    makeSlot('anisotropy', 'Anisotropy', 'fragment', 'anisotropy', 'float', 'anisotropy.factor', {
        bindingKey: '_AnisotropyFactor',
        defaultValue: '0',
        optional: true,
        advanced,
    }),
    makeSlot(
        'anisotropyRotation',
        'Anisotropy Rotation',
        'fragment',
        'anisotropy',
        'float',
        'anisotropy.rotation',
        {
            bindingKey: '_AnisotropyRotation',
            defaultValue: '0',
            optional: true,
            advanced,
        }
    ),
    makeSlot('subsurface', 'Subsurface', 'fragment', 'subsurface', 'float', 'subsurface.factor', {
        bindingKey: '_SubsurfaceFactor',
        defaultValue: '0',
        optional: true,
        advanced,
        capability: CAP_PARTIAL,
    }),
    makeSlot(
        'subsurfaceColor',
        'Subsurface Color',
        'fragment',
        'subsurface',
        'vec3',
        'subsurface.color',
        {
            bindingKey: '_SubsurfaceColorFactor',
            defaultValue: '[1, 0.8, 0.6]',
            optional: true,
            advanced,
            capability: CAP_PARTIAL,
        }
    ),
    makeSlot(
        'subsurfaceRadius',
        'Subsurface Radius',
        'fragment',
        'subsurface',
        'float',
        'subsurface.radius',
        {
            bindingKey: '_SubsurfaceThickness',
            defaultValue: '1',
            optional: true,
            advanced,
            capability: CAP_PARTIAL,
        }
    ),
    makeSlot(
        'iridescence',
        'Iridescence',
        'fragment',
        'iridescence',
        'float',
        'iridescence.factor',
        {
            bindingKey: '_IridescenceFactor',
            defaultValue: '0',
            optional: true,
            advanced,
        }
    ),
    makeSlot(
        'iridescenceIor',
        'Iridescence IOR',
        'fragment',
        'iridescence',
        'float',
        'iridescence.ior',
        {
            bindingKey: '_IridescenceIor',
            defaultValue: '1.3',
            optional: true,
            advanced,
        }
    ),
    makeSlot(
        'iridescenceThickness',
        'Iridescence Thickness',
        'fragment',
        'iridescence',
        'float',
        'iridescence.thickness',
        {
            bindingKey: '_IridescenceThickness',
            defaultValue: '400',
            optional: true,
            advanced,
        }
    ),
    makeSlot(
        'transmission',
        'Transmission',
        'fragment',
        'transmission',
        'float',
        'transmission.factor',
        {
            bindingKey: '_TransmissionFactor',
            defaultValue: '0',
            optional: true,
            advanced,
            capability: CAP_PARTIAL,
        }
    ),
    makeSlot('ior', 'IOR', 'fragment', 'transmission', 'float', 'transmission.ior', {
        bindingKey: '_IorFactor',
        defaultValue: '1.5',
        optional: true,
        advanced,
    }),
    makeSlot(
        'thickness',
        'Thickness',
        'fragment',
        'transmission',
        'float',
        'transmission.thickness',
        {
            bindingKey: '_ThicknessFactor',
            defaultValue: '0',
            optional: true,
            advanced,
        }
    ),
];

const toonSpecificSlots = (): readonly MaterialOutputSlotDefinition[] => [
    makeSlot('shadowColor', 'Shadow Color', 'fragment', 'toon', 'vec3', 'toon.shadowColor', {
        bindingKey: '_ShadowColor',
        defaultValue: '[0.2, 0.2, 0.3]',
        optional: true,
    }),
    makeSlot(
        'shadowThreshold',
        'Shadow Threshold',
        'fragment',
        'toon',
        'float',
        'toon.shadowThreshold',
        { bindingKey: '_ShadowThreshold', defaultValue: '0.5', optional: true }
    ),
    makeSlot(
        'shadowSmoothness',
        'Shadow Smoothness',
        'fragment',
        'toon',
        'float',
        'toon.shadowSmoothness',
        { bindingKey: '_ShadowSmoothness', defaultValue: '0.05', optional: true }
    ),
    makeSlot(
        'highlightThreshold',
        'Highlight Threshold',
        'fragment',
        'toon',
        'float',
        'toon.highlightThreshold',
        { bindingKey: '_HighlightThreshold', defaultValue: '0.8', optional: true }
    ),
    makeSlot(
        'highlightColor',
        'Highlight Color',
        'fragment',
        'toon',
        'vec3',
        'toon.highlightColor',
        { bindingKey: '_HighlightColor', defaultValue: '[1, 1, 1]', optional: true }
    ),
    makeSlot('rimColor', 'Rim Color', 'fragment', 'toon', 'vec3', 'toon.rimColor', {
        bindingKey: '_RimColor',
        defaultValue: '[0.8, 0.9, 1]',
        optional: true,
    }),
    makeSlot('rimThreshold', 'Rim Threshold', 'fragment', 'toon', 'float', 'toon.rimThreshold', {
        bindingKey: '_RimThreshold',
        defaultValue: '0.6',
        optional: true,
    }),
    makeSlot('rimSmoothness', 'Rim Smoothness', 'fragment', 'toon', 'float', 'toon.rimSmoothness', {
        bindingKey: '_RimSmoothness',
        defaultValue: '0.1',
        optional: true,
    }),
    makeSlot('outlineWidth', 'Outline Width', 'fragment', 'outline', 'float', 'toon.outlineWidth', {
        bindingKey: '_OutlineWidth',
        defaultValue: '0',
        optional: true,
        capability: CAP_PARTIAL,
    }),
    makeSlot('outlineColor', 'Outline Color', 'fragment', 'outline', 'vec3', 'toon.outlineColor', {
        bindingKey: '_OutlineColor',
        defaultValue: '[0, 0, 0]',
        optional: true,
    }),
];

const makeCapabilities = (
    standard: MaterialCapabilityStatus,
    minimal: MaterialCapabilityStatus,
    notes: { readonly standard: string; readonly minimal: string; readonly native: string },
    native: MaterialCapabilityStatus = CAP_UNSUPPORTED
): readonly MaterialModelCapabilityMatrixEntry[] => [
    { profile: 'webgl2-standard', status: standard, notes: notes.standard },
    { profile: 'webgl2-minimal', status: minimal, notes: notes.minimal },
    { profile: 'native', status: native, notes: notes.native },
];

const buildStagesFromSlots = (
    slots: readonly MaterialOutputSlotDefinition[],
    vertexDefaultCollapsed = true,
    fragmentLabel = MODEL_FRAGMENT_STAGE_LABEL
): readonly MaterialStageContractDefinition[] => {
    const vertexKeys = slots.filter((slot) => slot.stage === 'vertex').map((slot) => slot.key);
    const fragmentKeys = slots.filter((slot) => slot.stage === 'fragment').map((slot) => slot.key);
    const stages: MaterialStageContractDefinition[] = [];
    if (vertexKeys.length > 0) {
        stages.push({
            stage: 'vertex',
            label: MODEL_VERTEX_STAGE_LABEL,
            defaultCollapsed: vertexDefaultCollapsed,
            slots: vertexKeys,
        });
    }
    if (fragmentKeys.length > 0) {
        stages.push({
            stage: 'fragment',
            label: fragmentLabel,
            defaultCollapsed: false,
            slots: fragmentKeys,
        });
    }
    return stages;
};

export {
    makeSlot,
    vertexOffsetSlot,
    depthOffsetSlot,
    baseSurfaceSlots,
    pbrFeatureSlots,
    toonSpecificSlots,
    makeCapabilities,
    buildStagesFromSlots,
};
