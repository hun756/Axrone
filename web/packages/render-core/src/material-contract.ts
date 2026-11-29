export type MaterialModelV1Id = 'pbr' | 'unlit' | 'toon';
export type MaterialModelId =
    | MaterialModelV1Id
    | 'hair'
    | 'cloth'
    | 'water'
    | 'foliage'
    | 'sprite'
    | 'particle'
    | 'composable'
    | 'decal'
    | 'post-process'
    | 'volume';
export type MaterialDomainId = 'surface' | 'decal' | 'post-process' | 'volume';
export type MaterialStageId = 'vertex' | 'fragment';
export type MaterialSlotValueType =
    | 'float'
    | 'vec2'
    | 'vec3'
    | 'vec4'
    | 'tex'
    | 'bool'
    | 'surfaceAttributes';
export type MaterialCapabilityStatus = 'supported' | 'partial' | 'unsupported';
export type MaterialRenderProfileId = 'webgl2-standard' | 'webgl2-minimal' | 'native';
export type MaterialCompilerFamily =
    | 'gltf/pbr'
    | 'gltf/unlit'
    | 'gltf/toon'
    | 'gltf/hair'
    | 'gltf/cloth'
    | 'gltf/water'
    | 'gltf/foliage'
    | 'sprite'
    | 'particle'
    | 'gltf/composable'
    | 'gltf/decal'
    | 'post-process'
    | 'gltf/volume';

export interface MaterialOutputSlotDefinition {
    readonly key: string;
    readonly label: string;
    readonly stage: MaterialStageId;
    readonly section: string;
    readonly valueType: MaterialSlotValueType;
    readonly bindingKey?: string;
    readonly semantic: string;
    readonly defaultValue?: string;
    readonly optional?: boolean;
    readonly advanced?: boolean;
    readonly capability: MaterialCapabilityStatus;
    readonly description?: string;
}

export interface MaterialStageContractDefinition {
    readonly stage: MaterialStageId;
    readonly label: string;
    readonly defaultCollapsed: boolean;
    readonly slots: readonly string[];
}

export interface MaterialPassPlanEntryDefinition {
    readonly id: string;
    readonly phase: string;
    readonly shaderId?: string;
    readonly cullMode?: 'none' | 'front' | 'back';
    readonly depthTest?: boolean;
    readonly depthWrite?: boolean;
    readonly blend?: boolean;
    readonly required?: boolean;
    readonly enabledWhenUniformNonZero?: string;
}

export interface MaterialParameterContractEntry {
    readonly id: string;
    readonly label: string;
    readonly valueType: MaterialSlotValueType | 'texture2D';
    readonly group: string;
    readonly order?: number;
    readonly defaultValue?: number | boolean | string | readonly number[];
    readonly min?: number;
    readonly max?: number;
    readonly step?: number;
    readonly bindingKey?: string;
    readonly semantic?: string;
    readonly keywordId?: string;
    readonly exposed?: boolean;
    readonly tooltip?: string;
}

export interface MaterialModelCapabilityMatrixEntry {
    readonly profile: MaterialRenderProfileId;
    readonly status: MaterialCapabilityStatus;
    readonly notes?: string;
}

export interface MaterialDomainDefinition {
    readonly id: MaterialDomainId;
    readonly label: string;
    readonly description: string;
    readonly defaultModelId?: MaterialModelId;
    readonly supportsVertexOffset: boolean;
    readonly supportsDepthOffset: boolean;
    readonly capabilities: readonly MaterialModelCapabilityMatrixEntry[];
}

export interface MaterialModelDefinition {
    readonly contractVersion: 1 | 2;
    readonly id: MaterialModelId;
    readonly label: string;
    readonly description: string;
    readonly domain: MaterialDomainId;
    readonly compilerFamily: MaterialCompilerFamily;
    readonly defaultShaderId: string;
    readonly stages: readonly MaterialStageContractDefinition[];
    readonly outputSlots: readonly MaterialOutputSlotDefinition[];
    readonly passPlan: readonly MaterialPassPlanEntryDefinition[];
    readonly capabilities: readonly MaterialModelCapabilityMatrixEntry[];
    readonly defaultTemplateId?: string;
}

export interface MaterialTemplateDefinition {
    readonly contractVersion?: 1 | 2;
    readonly id: string;
    readonly label: string;
    readonly description: string;
    readonly modelId: MaterialModelId;
    readonly category: string;
    readonly tags: readonly string[];
    readonly parameters: readonly MaterialParameterContractEntry[];
}

export interface MaterialContractValidationResult {
    readonly valid: boolean;
    readonly errors: readonly string[];
}

const CONTRACT_VERSION_V1 = 1;

const DOMAIN_SURFACE: MaterialDomainId = 'surface';
const STAGE_VERTEX: MaterialStageId = 'vertex';
const STAGE_FRAGMENT: MaterialStageId = 'fragment';

const SECTION_VERTEX = 'vertex';
const SECTION_SURFACE = 'surface';
const SECTION_CLEARCOAT = 'clearcoat';
const SECTION_SHEEN = 'sheen';
const SECTION_ANISOTROPY = 'anisotropy';
const SECTION_SUBSURFACE = 'subsurface';
const SECTION_IRIDESCENCE = 'iridescence';
const SECTION_TRANSMISSION = 'transmission';
const SECTION_TOON = 'toon';
const SECTION_OUTLINE = 'outline';

const VALUE_FLOAT: MaterialSlotValueType = 'float';
const VALUE_VEC3: MaterialSlotValueType = 'vec3';
const VALUE_VEC4: MaterialSlotValueType = 'vec4';
const VALUE_TEX: MaterialSlotValueType = 'tex';

const CAPABILITY_SUPPORTED: MaterialCapabilityStatus = 'supported';
const CAPABILITY_PARTIAL: MaterialCapabilityStatus = 'partial';

const UNIFORM_VERTEX_OFFSET = '_VertexOffset';
const UNIFORM_BASE_COLOR_FACTOR = '_BaseColorFactor';
const UNIFORM_METALLIC_FACTOR = '_MetallicFactor';
const UNIFORM_ROUGHNESS_FACTOR = '_RoughnessFactor';
const UNIFORM_NORMAL_TEXTURE = '_NormalTexture';
const UNIFORM_OPACITY_FACTOR = '_OpacityFactor';
const UNIFORM_ALPHA_CUTOFF = '_AlphaCutoff';
const UNIFORM_EMISSIVE_FACTOR = '_EmissiveFactor';
const UNIFORM_CLEARCOAT_FACTOR = '_ClearcoatFactor';
const UNIFORM_CLEARCOAT_ROUGHNESS = '_ClearcoatRoughnessFactor';
const UNIFORM_CLEARCOAT_NORMAL_SCALE = '_ClearcoatNormalTexture_Scale';
const UNIFORM_CLEARCOAT_NORMAL_TEXTURE = '_ClearcoatNormalTexture';
const UNIFORM_SHEEN_FACTOR = '_SheenFactor';
const UNIFORM_SHEEN_COLOR = '_SheenColorFactor';
const UNIFORM_SHEEN_ROUGHNESS = '_SheenRoughnessFactor';
const UNIFORM_ANISOTROPY = '_AnisotropyFactor';
const UNIFORM_ANISOTROPY_ROTATION = '_AnisotropyRotation';
const UNIFORM_SUBSURFACE = '_SubsurfaceFactor';
const UNIFORM_SUBSURFACE_COLOR = '_SubsurfaceColorFactor';
const UNIFORM_SUBSURFACE_RADIUS = '_SubsurfaceThickness';
const UNIFORM_IRIDESCENCE = '_IridescenceFactor';
const UNIFORM_IRIDESCENCE_IOR = '_IridescenceIor';
const UNIFORM_IRIDESCENCE_THICKNESS = '_IridescenceThickness';
const UNIFORM_TRANSMISSION = '_TransmissionFactor';
const UNIFORM_INDEX_OF_REFRACTION = '_IorFactor';
const UNIFORM_THICKNESS = '_ThicknessFactor';
const UNIFORM_SHADOW_COLOR = '_ShadowColor';
const UNIFORM_SHADOW_THRESHOLD = '_ShadowThreshold';
const UNIFORM_SHADOW_SMOOTHNESS = '_ShadowSmoothness';
const UNIFORM_HIGHLIGHT_THRESHOLD = '_HighlightThreshold';
const UNIFORM_HIGHLIGHT_COLOR = '_HighlightColor';
const UNIFORM_RIM_COLOR = '_RimColor';
const UNIFORM_RIM_THRESHOLD = '_RimThreshold';
const UNIFORM_RIM_SMOOTHNESS = '_RimSmoothness';
const UNIFORM_OUTLINE_WIDTH = '_OutlineWidth';
const UNIFORM_OUTLINE_COLOR = '_OutlineColor';

const DEFAULT_SHADOW_COLOR = '[0.2, 0.2, 0.3]';
const DEFAULT_HIGHLIGHT_COLOR = '[1, 1, 1]';
const DEFAULT_RIM_COLOR = '[0.8, 0.9, 1.0]';
const DEFAULT_OUTLINE_COLOR = '[0, 0, 0]';

const PHASE_DEFAULT = 'default';
const PASS_ID_MAIN = 'main';
const PHASE_FORWARD_ADD = 'forward-add';
const PHASE_SHADOW_CASTER = 'shadow-caster';
const PHASE_OUTLINE = 'outline';

const CULL_MODE_FRONT: NonNullable<MaterialPassPlanEntryDefinition['cullMode']> = 'front';

const SHADER_ID_PBR = 'gltf/pbr';
const SHADER_ID_UNLIT = 'gltf/unlit';
const SHADER_ID_TOON = 'gltf/toon';
const SHADER_ID_TOON_OUTLINE = 'gltf/toon-outline';

const SLOT_VERTEX_OFFSET = 'vertexOffset';
const SLOT_BASE_COLOR = 'baseColor';
const SLOT_METALLIC = 'metallic';
const SLOT_ROUGHNESS = 'roughness';
const SLOT_NORMAL = 'normal';
const SLOT_OPACITY = 'opacity';
const SLOT_OPACITY_MASK = 'opacityMask';
const SLOT_EMISSION = 'emission';
const SLOT_CLEARCOAT = 'clearcoat';
const SLOT_CLEARCOAT_ROUGHNESS = 'clearcoatRoughness';
const SLOT_CLEARCOAT_NORMAL = 'clearcoatNormal';
const SLOT_CLEARCOAT_NORMAL_SCALE = 'clearcoatNormalScale';
const SLOT_SHEEN = 'sheen';
const SLOT_SHEEN_COLOR = 'sheenColor';
const SLOT_SHEEN_ROUGHNESS = 'sheenRoughness';
const SLOT_ANISOTROPY = 'anisotropy';
const SLOT_ANISOTROPY_ROTATION = 'anisotropyRotation';
const SLOT_SUBSURFACE = 'subsurface';
const SLOT_SUBSURFACE_COLOR = 'subsurfaceColor';
const SLOT_SUBSURFACE_RADIUS = 'subsurfaceRadius';
const SLOT_IRIDESCENCE = 'iridescence';
const SLOT_IRIDESCENCE_IOR = 'iridescenceIor';
const SLOT_IRIDESCENCE_THICKNESS = 'iridescenceThickness';
const SLOT_TRANSMISSION = 'transmission';
const SLOT_IOR = 'ior';
const SLOT_THICKNESS = 'thickness';
const SLOT_SHADOW_COLOR = 'shadowColor';
const SLOT_SHADOW_THRESHOLD = 'shadowThreshold';
const SLOT_SHADOW_SMOOTHNESS = 'shadowSmoothness';
const SLOT_HIGHLIGHT_THRESHOLD = 'highlightThreshold';
const SLOT_HIGHLIGHT_COLOR = 'highlightColor';
const SLOT_RIM_COLOR = 'rimColor';
const SLOT_RIM_THRESHOLD = 'rimThreshold';
const SLOT_RIM_SMOOTHNESS = 'rimSmoothness';
const SLOT_OUTLINE_WIDTH = 'outlineWidth';
const SLOT_OUTLINE_COLOR = 'outlineColor';

const PBR_CORE_SLOT_KEYS = [
    SLOT_BASE_COLOR,
    SLOT_METALLIC,
    SLOT_ROUGHNESS,
    SLOT_NORMAL,
    SLOT_OPACITY,
    SLOT_OPACITY_MASK,
    SLOT_EMISSION,
] as const;

const PBR_ADVANCED_SLOT_KEYS = [
    SLOT_CLEARCOAT,
    SLOT_CLEARCOAT_ROUGHNESS,
    SLOT_CLEARCOAT_NORMAL,
    SLOT_CLEARCOAT_NORMAL_SCALE,
    SLOT_SHEEN,
    SLOT_SHEEN_COLOR,
    SLOT_SHEEN_ROUGHNESS,
    SLOT_ANISOTROPY,
    SLOT_ANISOTROPY_ROTATION,
    SLOT_SUBSURFACE,
    SLOT_SUBSURFACE_COLOR,
    SLOT_SUBSURFACE_RADIUS,
    SLOT_IRIDESCENCE,
    SLOT_IRIDESCENCE_IOR,
    SLOT_IRIDESCENCE_THICKNESS,
    SLOT_TRANSMISSION,
    SLOT_IOR,
    SLOT_THICKNESS,
] as const;

const UNLIT_FRAGMENT_SLOT_KEYS = [
    SLOT_BASE_COLOR,
    SLOT_OPACITY,
    SLOT_OPACITY_MASK,
    SLOT_EMISSION,
] as const;

const TOON_SURFACE_SLOT_KEYS = [
    SLOT_BASE_COLOR,
    SLOT_NORMAL,
    SLOT_OPACITY,
    SLOT_OPACITY_MASK,
    SLOT_EMISSION,
] as const;

const TOON_SHADING_SLOT_KEYS = [
    SLOT_SHADOW_COLOR,
    SLOT_SHADOW_THRESHOLD,
    SLOT_SHADOW_SMOOTHNESS,
    SLOT_HIGHLIGHT_THRESHOLD,
    SLOT_HIGHLIGHT_COLOR,
    SLOT_RIM_COLOR,
    SLOT_RIM_THRESHOLD,
    SLOT_RIM_SMOOTHNESS,
] as const;

const TOON_OUTLINE_SLOT_KEYS = [SLOT_OUTLINE_WIDTH, SLOT_OUTLINE_COLOR] as const;

const VERTEX_STAGE_LABEL = 'Vertex Stage';
const FRAGMENT_STAGE_LABEL = 'Fragment Stage';

const createVertexOffsetSlot = (): MaterialOutputSlotDefinition => ({
    key: SLOT_VERTEX_OFFSET,
    label: 'Vertex Offset',
    stage: STAGE_VERTEX,
    section: SECTION_VERTEX,
    valueType: VALUE_VEC3,
    bindingKey: UNIFORM_VERTEX_OFFSET,
    semantic: 'vertex.offset',
    capability: CAPABILITY_PARTIAL,
    description: 'Positional displacement applied before the model transform.',
});

const createBaseColorSlot = (): MaterialOutputSlotDefinition => ({
    key: SLOT_BASE_COLOR,
    label: 'Base Color',
    stage: STAGE_FRAGMENT,
    section: SECTION_SURFACE,
    valueType: VALUE_VEC4,
    bindingKey: UNIFORM_BASE_COLOR_FACTOR,
    semantic: 'surface.baseColor',
    capability: CAPABILITY_SUPPORTED,
});

const createNormalSlot = (optional?: boolean): MaterialOutputSlotDefinition => ({
    key: SLOT_NORMAL,
    label: 'Normal',
    stage: STAGE_FRAGMENT,
    section: SECTION_SURFACE,
    valueType: VALUE_TEX,
    bindingKey: UNIFORM_NORMAL_TEXTURE,
    semantic: 'surface.normal',
    optional,
    capability: CAPABILITY_SUPPORTED,
});

const createOpacitySlot = (): MaterialOutputSlotDefinition => ({
    key: SLOT_OPACITY,
    label: 'Opacity',
    stage: STAGE_FRAGMENT,
    section: SECTION_SURFACE,
    valueType: VALUE_FLOAT,
    bindingKey: UNIFORM_OPACITY_FACTOR,
    semantic: 'surface.opacity',
    capability: CAPABILITY_PARTIAL,
    description: 'Single-channel opacity factor; pending a dedicated runtime uniform.',
});

const createOpacityMaskSlot = (): MaterialOutputSlotDefinition => ({
    key: SLOT_OPACITY_MASK,
    label: 'Opacity Mask',
    stage: STAGE_FRAGMENT,
    section: SECTION_SURFACE,
    valueType: VALUE_FLOAT,
    bindingKey: UNIFORM_ALPHA_CUTOFF,
    semantic: 'surface.opacityMask',
    capability: CAPABILITY_SUPPORTED,
});

const createEmissionSlot = (): MaterialOutputSlotDefinition => ({
    key: SLOT_EMISSION,
    label: 'Emission',
    stage: STAGE_FRAGMENT,
    section: SECTION_SURFACE,
    valueType: VALUE_VEC3,
    bindingKey: UNIFORM_EMISSIVE_FACTOR,
    semantic: 'surface.emission',
    capability: CAPABILITY_SUPPORTED,
});

const createPbrSurfaceSlots = (): readonly MaterialOutputSlotDefinition[] => [
    createBaseColorSlot(),
    {
        key: SLOT_METALLIC,
        label: 'Metallic',
        stage: STAGE_FRAGMENT,
        section: SECTION_SURFACE,
        valueType: VALUE_FLOAT,
        bindingKey: UNIFORM_METALLIC_FACTOR,
        semantic: 'surface.metallic',
        capability: CAPABILITY_SUPPORTED,
    },
    {
        key: SLOT_ROUGHNESS,
        label: 'Roughness',
        stage: STAGE_FRAGMENT,
        section: SECTION_SURFACE,
        valueType: VALUE_FLOAT,
        bindingKey: UNIFORM_ROUGHNESS_FACTOR,
        semantic: 'surface.roughness',
        capability: CAPABILITY_SUPPORTED,
    },
    createNormalSlot(),
    createOpacitySlot(),
    createOpacityMaskSlot(),
    createEmissionSlot(),
];

const createAdvancedSlot = (
    key: string,
    label: string,
    section: string,
    valueType: MaterialSlotValueType,
    bindingKey: string,
    capability: MaterialCapabilityStatus = CAPABILITY_SUPPORTED
): MaterialOutputSlotDefinition => ({
    key,
    label,
    stage: STAGE_FRAGMENT,
    section,
    valueType,
    bindingKey,
    semantic: `${section}.${key}`,
    advanced: true,
    capability,
});

const createPbrAdvancedSlots = (): readonly MaterialOutputSlotDefinition[] => [
    createAdvancedSlot(
        SLOT_CLEARCOAT,
        'Clearcoat',
        SECTION_CLEARCOAT,
        VALUE_FLOAT,
        UNIFORM_CLEARCOAT_FACTOR
    ),
    createAdvancedSlot(
        SLOT_CLEARCOAT_ROUGHNESS,
        'Clearcoat Roughness',
        SECTION_CLEARCOAT,
        VALUE_FLOAT,
        UNIFORM_CLEARCOAT_ROUGHNESS
    ),
    createAdvancedSlot(
        SLOT_CLEARCOAT_NORMAL,
        'Clearcoat Normal',
        SECTION_CLEARCOAT,
        VALUE_TEX,
        UNIFORM_CLEARCOAT_NORMAL_TEXTURE
    ),
    createAdvancedSlot(
        SLOT_CLEARCOAT_NORMAL_SCALE,
        'Clearcoat Normal Scale',
        SECTION_CLEARCOAT,
        VALUE_FLOAT,
        UNIFORM_CLEARCOAT_NORMAL_SCALE
    ),
    createAdvancedSlot(SLOT_SHEEN, 'Sheen', SECTION_SHEEN, VALUE_FLOAT, UNIFORM_SHEEN_FACTOR),
    createAdvancedSlot(
        SLOT_SHEEN_COLOR,
        'Sheen Color',
        SECTION_SHEEN,
        VALUE_VEC3,
        UNIFORM_SHEEN_COLOR
    ),
    createAdvancedSlot(
        SLOT_SHEEN_ROUGHNESS,
        'Sheen Roughness',
        SECTION_SHEEN,
        VALUE_FLOAT,
        UNIFORM_SHEEN_ROUGHNESS
    ),
    createAdvancedSlot(
        SLOT_ANISOTROPY,
        'Anisotropy',
        SECTION_ANISOTROPY,
        VALUE_FLOAT,
        UNIFORM_ANISOTROPY
    ),
    createAdvancedSlot(
        SLOT_ANISOTROPY_ROTATION,
        'Anisotropy Rotation',
        SECTION_ANISOTROPY,
        VALUE_FLOAT,
        UNIFORM_ANISOTROPY_ROTATION
    ),
    createAdvancedSlot(
        SLOT_SUBSURFACE,
        'Subsurface',
        SECTION_SUBSURFACE,
        VALUE_FLOAT,
        UNIFORM_SUBSURFACE
    ),
    createAdvancedSlot(
        SLOT_SUBSURFACE_COLOR,
        'Subsurface Color',
        SECTION_SUBSURFACE,
        VALUE_VEC3,
        UNIFORM_SUBSURFACE_COLOR
    ),
    createAdvancedSlot(
        SLOT_SUBSURFACE_RADIUS,
        'Subsurface Radius',
        SECTION_SUBSURFACE,
        VALUE_FLOAT,
        UNIFORM_SUBSURFACE_RADIUS
    ),
    createAdvancedSlot(
        SLOT_IRIDESCENCE,
        'Iridescence',
        SECTION_IRIDESCENCE,
        VALUE_FLOAT,
        UNIFORM_IRIDESCENCE
    ),
    createAdvancedSlot(
        SLOT_IRIDESCENCE_IOR,
        'Iridescence Index Of Refraction',
        SECTION_IRIDESCENCE,
        VALUE_FLOAT,
        UNIFORM_IRIDESCENCE_IOR
    ),
    createAdvancedSlot(
        SLOT_IRIDESCENCE_THICKNESS,
        'Iridescence Thickness',
        SECTION_IRIDESCENCE,
        VALUE_FLOAT,
        UNIFORM_IRIDESCENCE_THICKNESS
    ),
    createAdvancedSlot(
        SLOT_TRANSMISSION,
        'Transmission',
        SECTION_TRANSMISSION,
        VALUE_FLOAT,
        UNIFORM_TRANSMISSION
    ),
    createAdvancedSlot(
        SLOT_IOR,
        'Index Of Refraction',
        SECTION_TRANSMISSION,
        VALUE_FLOAT,
        UNIFORM_INDEX_OF_REFRACTION
    ),
    createAdvancedSlot(
        SLOT_THICKNESS,
        'Thickness',
        SECTION_TRANSMISSION,
        VALUE_FLOAT,
        UNIFORM_THICKNESS
    ),
];

const createToonShadingSlots = (): readonly MaterialOutputSlotDefinition[] => [
    {
        key: SLOT_SHADOW_COLOR,
        label: 'Shadow Color',
        stage: STAGE_FRAGMENT,
        section: SECTION_TOON,
        valueType: VALUE_VEC3,
        bindingKey: UNIFORM_SHADOW_COLOR,
        semantic: 'toon.shadowColor',
        defaultValue: DEFAULT_SHADOW_COLOR,
        capability: CAPABILITY_SUPPORTED,
    },
    {
        key: SLOT_SHADOW_THRESHOLD,
        label: 'Shadow Threshold',
        stage: STAGE_FRAGMENT,
        section: SECTION_TOON,
        valueType: VALUE_FLOAT,
        bindingKey: UNIFORM_SHADOW_THRESHOLD,
        semantic: 'toon.shadowThreshold',
        defaultValue: '0.5',
        capability: CAPABILITY_SUPPORTED,
    },
    {
        key: SLOT_SHADOW_SMOOTHNESS,
        label: 'Shadow Smoothness',
        stage: STAGE_FRAGMENT,
        section: SECTION_TOON,
        valueType: VALUE_FLOAT,
        bindingKey: UNIFORM_SHADOW_SMOOTHNESS,
        semantic: 'toon.shadowSmoothness',
        defaultValue: '0.05',
        capability: CAPABILITY_SUPPORTED,
    },
    {
        key: SLOT_HIGHLIGHT_THRESHOLD,
        label: 'Highlight Threshold',
        stage: STAGE_FRAGMENT,
        section: SECTION_TOON,
        valueType: VALUE_FLOAT,
        bindingKey: UNIFORM_HIGHLIGHT_THRESHOLD,
        semantic: 'toon.highlightThreshold',
        defaultValue: '0.8',
        capability: CAPABILITY_SUPPORTED,
    },
    {
        key: SLOT_HIGHLIGHT_COLOR,
        label: 'Highlight Color',
        stage: STAGE_FRAGMENT,
        section: SECTION_TOON,
        valueType: VALUE_VEC3,
        bindingKey: UNIFORM_HIGHLIGHT_COLOR,
        semantic: 'toon.highlightColor',
        defaultValue: DEFAULT_HIGHLIGHT_COLOR,
        capability: CAPABILITY_SUPPORTED,
    },
    {
        key: SLOT_RIM_COLOR,
        label: 'Rim Color',
        stage: STAGE_FRAGMENT,
        section: SECTION_TOON,
        valueType: VALUE_VEC3,
        bindingKey: UNIFORM_RIM_COLOR,
        semantic: 'toon.rimColor',
        defaultValue: DEFAULT_RIM_COLOR,
        capability: CAPABILITY_SUPPORTED,
    },
    {
        key: SLOT_RIM_THRESHOLD,
        label: 'Rim Threshold',
        stage: STAGE_FRAGMENT,
        section: SECTION_TOON,
        valueType: VALUE_FLOAT,
        bindingKey: UNIFORM_RIM_THRESHOLD,
        semantic: 'toon.rimThreshold',
        defaultValue: '0.6',
        capability: CAPABILITY_SUPPORTED,
    },
    {
        key: SLOT_RIM_SMOOTHNESS,
        label: 'Rim Smoothness',
        stage: STAGE_FRAGMENT,
        section: SECTION_TOON,
        valueType: VALUE_FLOAT,
        bindingKey: UNIFORM_RIM_SMOOTHNESS,
        semantic: 'toon.rimSmoothness',
        defaultValue: '0.1',
        capability: CAPABILITY_SUPPORTED,
    },
];

const createToonOutlineSlots = (): readonly MaterialOutputSlotDefinition[] => [
    {
        key: SLOT_OUTLINE_WIDTH,
        label: 'Outline Width',
        stage: STAGE_FRAGMENT,
        section: SECTION_OUTLINE,
        valueType: VALUE_FLOAT,
        bindingKey: UNIFORM_OUTLINE_WIDTH,
        semantic: 'toon.outlineWidth',
        defaultValue: '0',
        capability: CAPABILITY_PARTIAL,
        description: 'Gates the outline pass; lowered as inverted-hull vertex extrusion.',
    },
    {
        key: SLOT_OUTLINE_COLOR,
        label: 'Outline Color',
        stage: STAGE_FRAGMENT,
        section: SECTION_OUTLINE,
        valueType: VALUE_VEC3,
        bindingKey: UNIFORM_OUTLINE_COLOR,
        semantic: 'toon.outlineColor',
        defaultValue: DEFAULT_OUTLINE_COLOR,
        capability: CAPABILITY_SUPPORTED,
    },
];

const createStageContract = (
    stage: MaterialStageId,
    label: string,
    defaultCollapsed: boolean,
    slots: readonly string[]
): MaterialStageContractDefinition => ({
    stage,
    label,
    defaultCollapsed,
    slots,
});

const NATIVE_CAPABILITY_NOTES = 'Native render profile material catalog is not published yet.';

const createStandardCapabilities = (
    standardNotes: string,
    minimalNotes: string,
    nativeNotes: string
): readonly MaterialModelCapabilityMatrixEntry[] => [
    { profile: 'webgl2-standard', status: CAPABILITY_SUPPORTED, notes: standardNotes },
    { profile: 'webgl2-minimal', status: CAPABILITY_PARTIAL, notes: minimalNotes },
    { profile: 'native', status: CAPABILITY_PARTIAL, notes: nativeNotes },
];

const PBR_DESCRIPTION =
    'Physically based surface material model with advanced clearcoat, sheen, anisotropy, subsurface, iridescence and transmission sections.';
const UNLIT_DESCRIPTION = 'Unlit surface material model that outputs base color without lighting.';
const TOON_DESCRIPTION =
    'Stylized toon material model with shadow, highlight and rim bands plus an inverted-hull outline pass.';

export const BUILTIN_MATERIAL_MODELS_V1: readonly MaterialModelDefinition[] = Object.freeze([
    {
        contractVersion: CONTRACT_VERSION_V1,
        id: 'pbr',
        label: 'PBR',
        description: PBR_DESCRIPTION,
        domain: DOMAIN_SURFACE,
        compilerFamily: SHADER_ID_PBR,
        defaultShaderId: SHADER_ID_PBR,
        stages: Object.freeze([
            createStageContract(STAGE_VERTEX, VERTEX_STAGE_LABEL, true, [SLOT_VERTEX_OFFSET]),
            createStageContract(
                STAGE_FRAGMENT,
                FRAGMENT_STAGE_LABEL,
                false,
                Object.freeze([...PBR_CORE_SLOT_KEYS, ...PBR_ADVANCED_SLOT_KEYS])
            ),
        ]),
        outputSlots: Object.freeze([
            createVertexOffsetSlot(),
            ...createPbrSurfaceSlots(),
            ...createPbrAdvancedSlots(),
        ]),
        passPlan: Object.freeze([
            { id: PASS_ID_MAIN, phase: PHASE_DEFAULT, required: true },
            { id: PHASE_FORWARD_ADD, phase: PHASE_FORWARD_ADD },
            { id: PHASE_SHADOW_CASTER, phase: PHASE_SHADOW_CASTER },
        ]),
        capabilities: createStandardCapabilities(
            'Vertex Offset awaits compiler lowering; every other declared section is lowered.',
            'Reduced light budget and disabled advanced sections lower as partial coverage.',
            NATIVE_CAPABILITY_NOTES
        ),
    },
    {
        contractVersion: CONTRACT_VERSION_V1,
        id: 'unlit',
        label: 'Unlit',
        description: UNLIT_DESCRIPTION,
        domain: DOMAIN_SURFACE,
        compilerFamily: SHADER_ID_UNLIT,
        defaultShaderId: SHADER_ID_UNLIT,
        stages: Object.freeze([
            createStageContract(STAGE_VERTEX, VERTEX_STAGE_LABEL, true, [SLOT_VERTEX_OFFSET]),
            createStageContract(
                STAGE_FRAGMENT,
                FRAGMENT_STAGE_LABEL,
                false,
                Object.freeze([...UNLIT_FRAGMENT_SLOT_KEYS])
            ),
        ]),
        outputSlots: Object.freeze([
            createVertexOffsetSlot(),
            createBaseColorSlot(),
            createOpacitySlot(),
            createOpacityMaskSlot(),
            createEmissionSlot(),
        ]),
        passPlan: Object.freeze([
            { id: PASS_ID_MAIN, phase: PHASE_DEFAULT, required: true },
        ]),
        capabilities: createStandardCapabilities(
            'Vertex Offset awaits compiler lowering; surface slots are lowered completely.',
            'Fog and alpha mode handling are reduced in the minimal WebGL2 render profile.',
            NATIVE_CAPABILITY_NOTES
        ),
    },
    {
        contractVersion: CONTRACT_VERSION_V1,
        id: 'toon',
        label: 'Toon',
        description: TOON_DESCRIPTION,
        domain: DOMAIN_SURFACE,
        compilerFamily: SHADER_ID_TOON,
        defaultShaderId: SHADER_ID_TOON,
        stages: Object.freeze([
            createStageContract(STAGE_VERTEX, VERTEX_STAGE_LABEL, true, [SLOT_VERTEX_OFFSET]),
            createStageContract(
                STAGE_FRAGMENT,
                FRAGMENT_STAGE_LABEL,
                false,
                Object.freeze([
                    ...TOON_SURFACE_SLOT_KEYS,
                    ...TOON_SHADING_SLOT_KEYS,
                    ...TOON_OUTLINE_SLOT_KEYS,
                ])
            ),
        ]),
        outputSlots: Object.freeze([
            createVertexOffsetSlot(),
            createBaseColorSlot(),
            createNormalSlot(true),
            createOpacitySlot(),
            createOpacityMaskSlot(),
            createEmissionSlot(),
            ...createToonShadingSlots(),
            ...createToonOutlineSlots(),
        ]),
        passPlan: Object.freeze<readonly MaterialPassPlanEntryDefinition[]>([
            { id: PASS_ID_MAIN, phase: PHASE_DEFAULT, required: true },
            { id: PHASE_FORWARD_ADD, phase: PHASE_FORWARD_ADD },
            { id: PHASE_SHADOW_CASTER, phase: PHASE_SHADOW_CASTER },
            {
                id: PHASE_OUTLINE,
                phase: PHASE_OUTLINE,
                shaderId: SHADER_ID_TOON_OUTLINE,
                cullMode: CULL_MODE_FRONT,
                depthTest: true,
                depthWrite: true,
                enabledWhenUniformNonZero: UNIFORM_OUTLINE_WIDTH,
            },
        ]),
        capabilities: createStandardCapabilities(
            'Runtime lowers surface, toon and the inverted-hull outline; Editor graph authoring parity is not verified here.',
            'Reduced light budget; advanced sections lower as partial coverage.',
            NATIVE_CAPABILITY_NOTES
        ),
    },
]);

// The build tooling for this package has no JSON loader plugin, so the shipped
// material-models.v1.json is mirrored from this registry instead of imported.
type CanonicalJsonValue =
    | string
    | number
    | boolean
    | null
    | readonly CanonicalJsonValue[]
    | readonly (readonly [string, CanonicalJsonValue])[];

const INDENT_UNIT = '    ';

const serializeCanonicalEntry = (
    entry: readonly [string, CanonicalJsonValue],
    depth: number
): string => `${JSON.stringify(entry[0])}: ${serializeCanonicalValue(entry[1], depth)}`;

const serializeCanonicalMembers = (
    entries: readonly (readonly [string, CanonicalJsonValue])[],
    depth: number
): string => {
    const memberIndent = INDENT_UNIT.repeat(depth + 1);
    const body = entries.map((entry) =>
        `${memberIndent}${serializeCanonicalEntry(entry, depth + 1)}`
    );

    return `{\n${body.join(',\n')}\n${INDENT_UNIT.repeat(depth)}}`;
};

const serializeCanonicalArray = (
    values: readonly CanonicalJsonValue[],
    depth: number
): string => {
    if (values.length === 0) {
        return '[]';
    }

    const itemIndent = INDENT_UNIT.repeat(depth + 1);
    const body = values.map((value) => `${itemIndent}${serializeCanonicalValue(value, depth + 1)}`);

    return `[\n${body.join(',\n')}\n${INDENT_UNIT.repeat(depth)}]`;
};

const serializeCanonicalValue = (value: CanonicalJsonValue, depth: number): string => {
    if (Array.isArray(value)) {
        const isMemberList = value.every(
            (item) => Array.isArray(item) && item.length === 2 && typeof item[0] === 'string'
        );

        if (isMemberList) {
            return serializeCanonicalMembers(
                value as readonly (readonly [string, CanonicalJsonValue])[],
                depth
            );
        }

        return serializeCanonicalArray(value, depth);
    }

    return JSON.stringify(value);
};

const optionalEntry = (
    key: string,
    value: string | number | boolean | undefined
): readonly (readonly [string, CanonicalJsonValue])[] =>
    value === undefined ? [] : [[key, value]];

const serializeOutputSlot = (slot: MaterialOutputSlotDefinition): CanonicalJsonValue => [
    ['key', slot.key],
    ['label', slot.label],
    ['stage', slot.stage],
    ['section', slot.section],
    ['valueType', slot.valueType],
    ...optionalEntry('bindingKey', slot.bindingKey),
    ['semantic', slot.semantic],
    ...optionalEntry('defaultValue', slot.defaultValue),
    ...optionalEntry('optional', slot.optional),
    ...optionalEntry('advanced', slot.advanced),
    ['capability', slot.capability],
    ...optionalEntry('description', slot.description),
];

const serializeStageContract = (stage: MaterialStageContractDefinition): CanonicalJsonValue => [
    ['stage', stage.stage],
    ['label', stage.label],
    ['defaultCollapsed', stage.defaultCollapsed],
    ['slots', [...stage.slots]],
];

const serializePassPlanEntry = (entry: MaterialPassPlanEntryDefinition): CanonicalJsonValue => [
    ['id', entry.id],
    ['phase', entry.phase],
    ...optionalEntry('shaderId', entry.shaderId),
    ...optionalEntry('cullMode', entry.cullMode),
    ...optionalEntry('depthTest', entry.depthTest),
    ...optionalEntry('depthWrite', entry.depthWrite),
    ...optionalEntry('blend', entry.blend),
    ...optionalEntry('required', entry.required),
    ...optionalEntry('enabledWhenUniformNonZero', entry.enabledWhenUniformNonZero),
];

const serializeCapabilityEntry = (
    entry: MaterialModelCapabilityMatrixEntry
): CanonicalJsonValue => [
    ['profile', entry.profile],
    ['status', entry.status],
    ...optionalEntry('notes', entry.notes),
];

const serializeModelDefinition = (model: MaterialModelDefinition): CanonicalJsonValue => [
    ['contractVersion', model.contractVersion],
    ['id', model.id],
    ['label', model.label],
    ['description', model.description],
    ['domain', model.domain],
    ['compilerFamily', model.compilerFamily],
    ['defaultShaderId', model.defaultShaderId],
    ['stages', model.stages.map(serializeStageContract)],
    ['outputSlots', model.outputSlots.map(serializeOutputSlot)],
    ['passPlan', model.passPlan.map(serializePassPlanEntry)],
    ['capabilities', model.capabilities.map(serializeCapabilityEntry)],
    ...optionalEntry('defaultTemplateId', model.defaultTemplateId),
];

export const serializeMaterialModelsV1 = (): string =>
    `${serializeCanonicalValue(
        [
            ['contractVersion', CONTRACT_VERSION_V1],
            ['models', BUILTIN_MATERIAL_MODELS_V1.map(serializeModelDefinition)],
        ],
        0
    )}\n`;

export const serializeMaterialContractDocument = (
    contractVersion: 1 | 2,
    models: readonly MaterialModelDefinition[],
    domains?: readonly MaterialDomainDefinition[]
): string => {
    const entries: (readonly [string, CanonicalJsonValue])[] = [
        ['contractVersion', contractVersion],
        ...(domains
            ? ([
                  [
                      'domains',
                      domains.map(
                          (domain): CanonicalJsonValue => [
                              ['id', domain.id],
                              ['label', domain.label],
                              ['description', domain.description],
                              ...optionalEntry('defaultModelId', domain.defaultModelId),
                              ['supportsVertexOffset', domain.supportsVertexOffset],
                              ['supportsDepthOffset', domain.supportsDepthOffset],
                              ['capabilities', domain.capabilities.map(serializeCapabilityEntry)],
                          ]
                      ),
                  ],
              ] as const)
            : []),
        ['models', models.map(serializeModelDefinition)],
    ];
    return `${serializeCanonicalValue(entries, 0)}\n`;
};

const V1_MATERIAL_MODEL_DEFINITIONS_BY_ID: ReadonlyMap<
    MaterialModelId,
    MaterialModelDefinition
> = new Map<MaterialModelId, MaterialModelDefinition>(
    BUILTIN_MATERIAL_MODELS_V1.map((definition) => [definition.id, definition])
);

const V1_MODEL_ID_VALUES: readonly MaterialModelV1Id[] = ['pbr', 'unlit', 'toon'];
const MODEL_ID_VALUES: readonly MaterialModelId[] = [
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
];
const V1_DOMAIN_ID_VALUES: readonly MaterialDomainId[] = ['surface'];
const DOMAIN_ID_VALUES: readonly MaterialDomainId[] = [
    'surface',
    'decal',
    'post-process',
    'volume',
];
const STAGE_ID_VALUES: readonly MaterialStageId[] = ['vertex', 'fragment'];
const V1_SLOT_VALUE_TYPE_VALUES: readonly MaterialSlotValueType[] = [
    'float',
    'vec2',
    'vec3',
    'vec4',
    'tex',
    'bool',
];
const SLOT_VALUE_TYPE_VALUES: readonly MaterialSlotValueType[] = [
    ...V1_SLOT_VALUE_TYPE_VALUES,
    'surfaceAttributes',
];
const CAPABILITY_STATUS_VALUES: readonly MaterialCapabilityStatus[] = [
    'supported',
    'partial',
    'unsupported',
];
const V1_COMPILER_FAMILY_VALUES: readonly MaterialCompilerFamily[] = [
    'gltf/pbr',
    'gltf/unlit',
    'gltf/toon',
];
const COMPILER_FAMILY_VALUES: readonly MaterialCompilerFamily[] = [
    ...V1_COMPILER_FAMILY_VALUES,
    'gltf/hair',
    'gltf/cloth',
    'gltf/water',
    'gltf/foliage',
    'sprite',
    'particle',
    'gltf/composable',
    'gltf/decal',
    'post-process',
    'gltf/volume',
];
const CULL_MODE_VALUES: readonly NonNullable<MaterialPassPlanEntryDefinition['cullMode']>[] = [
    'none',
    'front',
    'back',
];
const CAPABILITY_PROFILE_VALUES: readonly MaterialModelCapabilityMatrixEntry['profile'][] = [
    'webgl2-standard',
    'webgl2-minimal',
    'native',
];

export const isMaterialSlotValueTypeV1 = (value: unknown): value is MaterialSlotValueType =>
    typeof value === 'string' && V1_SLOT_VALUE_TYPE_VALUES.includes(value as MaterialSlotValueType);

export const isMaterialSlotValueType = (value: unknown): value is MaterialSlotValueType =>
    typeof value === 'string' && SLOT_VALUE_TYPE_VALUES.includes(value as MaterialSlotValueType);

export const getMaterialModelDefinitionV1 = (
    id: MaterialModelId
): MaterialModelDefinition | undefined => V1_MATERIAL_MODEL_DEFINITIONS_BY_ID.get(id);

export const listMaterialModelDefinitionsV1 = (): readonly MaterialModelDefinition[] =>
    BUILTIN_MATERIAL_MODELS_V1;

export const resolveModelOutputSlotV1 = (
    modelId: MaterialModelId,
    slotKey: string
): MaterialOutputSlotDefinition | undefined =>
    V1_MATERIAL_MODEL_DEFINITIONS_BY_ID.get(modelId)?.outputSlots.find(
        (slot) => slot.key === slotKey
    );

const vectorComponentPattern = /^-?(?:\d+|\d*\.\d+)(?:[eE][+-]?\d+)?$/;

const parseDefaultValueForValueType = (
    valueType: MaterialSlotValueType,
    rawValue: string
): boolean => {
    if (valueType === 'tex' || valueType === 'surfaceAttributes') {
        return rawValue.trim().length > 0;
    }

    if (valueType === 'bool') {
        return rawValue === 'true' || rawValue === 'false';
    }

    if (valueType === 'float') {
        return Number.isFinite(Number(rawValue));
    }

    const components = rawValue.match(
        /^\[\s*([^,\]]*)\s*(?:,\s*([^,\]]*)\s*(?:,\s*([^,\]]*)\s*(?:,\s*([^,\]]*)\s*)?)?)?\]$/
    );
    if (!components) {
        return false;
    }

    const expectedCount = valueType === 'vec2' ? 2 : valueType === 'vec4' ? 4 : 3;
    let parsedCount = 0;
    for (let index = 1; index <= 4; index += 1) {
        const component = components[index];
        if (component === undefined) {
            continue;
        }
        if (!vectorComponentPattern.test(component)) {
            return false;
        }
        parsedCount += 1;
    }

    return parsedCount === expectedCount;
};

const collectDuplicateKeys = (keys: readonly string[]): readonly string[] => {
    const seen = new Set<string>();
    const duplicates = new Set<string>();

    for (const key of keys) {
        if (seen.has(key)) {
            duplicates.add(key);
            continue;
        }
        seen.add(key);
    }

    return [...duplicates].sort();
};

const joinErrorPath = (prefix: string, segment: string): string => `${prefix}[${segment}]`;

const collectDuplicateStageIds = (
    stages: readonly MaterialStageContractDefinition[]
): readonly string[] => collectDuplicateKeys(stages.map((stage) => stage.stage));

const validateOutputSlots = (
    definition: MaterialModelDefinition,
    errors: string[],
    allowCurrentContract: boolean
): ReadonlyMap<string, MaterialOutputSlotDefinition> => {
    const slotsByKey = new Map<string, MaterialOutputSlotDefinition>();
    const allowedValueTypes = allowCurrentContract
        ? SLOT_VALUE_TYPE_VALUES
        : V1_SLOT_VALUE_TYPE_VALUES;
    const checkSlotType = allowCurrentContract
        ? isMaterialSlotValueType
        : isMaterialSlotValueTypeV1;

    for (const duplicate of collectDuplicateKeys(definition.outputSlots.map((slot) => slot.key))) {
        errors.push(`outputSlots contains duplicate slot key '${duplicate}'.`);
    }

    definition.outputSlots.forEach((slot, slotIndex) => {
        const path = joinErrorPath('outputSlots', String(slotIndex));
        const label = slot.key.length > 0 ? slot.key : `index ${slotIndex}`;

        if (slot.key.length === 0) {
            errors.push(`${path} ('${label}') has an empty key.`);
        }
        if (slot.label.length === 0) {
            errors.push(`outputSlot '${label}' has an empty label.`);
        }
        if (slot.section.length === 0) {
            errors.push(`outputSlot '${label}' has an empty section.`);
        }
        if (!STAGE_ID_VALUES.includes(slot.stage)) {
            errors.push(`outputSlot '${label}' has invalid stage '${slot.stage}'.`);
        }
        if (!allowedValueTypes.includes(slot.valueType)) {
            errors.push(`outputSlot '${label}' has invalid valueType '${slot.valueType}'.`);
        }
        if (!CAPABILITY_STATUS_VALUES.includes(slot.capability)) {
            errors.push(`outputSlot '${label}' has invalid capability '${slot.capability}'.`);
        }
        if (slot.semantic.length === 0) {
            errors.push(`outputSlot '${label}' has an empty semantic.`);
        }
        if (slot.bindingKey !== undefined) {
            if (slot.bindingKey.length === 0) {
                errors.push(`outputSlot '${label}' has an empty bindingKey.`);
            } else if (!slot.bindingKey.startsWith('_')) {
                errors.push(
                    `outputSlot '${label}' bindingKey '${slot.bindingKey}' must start with '_'.`
                );
            }
        }
        if (slot.defaultValue !== undefined && !checkSlotType(slot.valueType)) {
            errors.push(`outputSlot '${label}' has an unsupported valueType declaration.`);
        } else if (
            slot.defaultValue !== undefined &&
            !parseDefaultValueForValueType(slot.valueType, slot.defaultValue)
        ) {
            errors.push(
                `outputSlot '${label}' defaultValue '${slot.defaultValue}' does not parse as valueType '${slot.valueType}'.`
            );
        }

        if (slot.key.length > 0 && !slotsByKey.has(slot.key)) {
            slotsByKey.set(slot.key, slot);
        }
    });

    return slotsByKey;
};

const validateStageContracts = (
    definition: MaterialModelDefinition,
    slotsByKey: ReadonlyMap<string, MaterialOutputSlotDefinition>,
    errors: string[]
): void => {
    const referencedKeys = new Set<string>();

    for (const duplicate of collectDuplicateStageIds(definition.stages)) {
        errors.push(`stages declares stage '${duplicate}' more than once.`);
    }

    definition.stages.forEach((stage, stageIndex) => {
        const path = joinErrorPath('stages', String(stageIndex));

        if (!STAGE_ID_VALUES.includes(stage.stage)) {
            errors.push(`${path} has invalid stage '${stage.stage}'.`);
        }
        if (stage.label.length === 0) {
            errors.push(`${path} has an empty label.`);
        }

        for (const duplicate of collectDuplicateKeys(stage.slots)) {
            errors.push(`stage '${stage.stage}' lists slot key '${duplicate}' more than once.`);
        }

        stage.slots.forEach((slotKey, slotIndex) => {
            const slotPath = `${path}.slots[${slotIndex}]`;
            const slot = slotsByKey.get(slotKey);

            if (!slot) {
                errors.push(
                    `${slotPath} references undeclared outputSlot '${slotKey}' on model '${definition.id}'.`
                );
                return;
            }
            if (slot.stage !== stage.stage) {
                errors.push(
                    `stage '${stage.stage}' lists outputSlot '${slotKey}' declared for stage '${slot.stage}'.`
                );
            }
            if (referencedKeys.has(slotKey)) {
                errors.push(`outputSlot '${slotKey}' is referenced by more than one stage.`);
            }
            referencedKeys.add(slotKey);
        });
    });

    for (const slotKey of slotsByKey.keys()) {
        if (!referencedKeys.has(slotKey)) {
            errors.push(`outputSlot '${slotKey}' is not referenced by any stage contract.`);
        }
    }
};

const validatePassPlan = (definition: MaterialModelDefinition, errors: string[]): void => {
    const passIds: string[] = [];

    definition.passPlan.forEach((entry, entryIndex) => {
        const path = joinErrorPath('passPlan', String(entryIndex));

        if (entry.id.length === 0) {
            errors.push(`${path} has an empty id.`);
        } else if (passIds.includes(entry.id)) {
            errors.push(`passPlan contains duplicate pass id '${entry.id}'.`);
        } else {
            passIds.push(entry.id);
        }

        if (entry.phase.length === 0) {
            errors.push(`passPlan entry '${entry.id}' has an empty phase.`);
        }
        if (entry.shaderId !== undefined && entry.shaderId.length === 0) {
            errors.push(`passPlan entry '${entry.id}' has an empty shaderId.`);
        }
        if (entry.cullMode !== undefined && !CULL_MODE_VALUES.includes(entry.cullMode)) {
            errors.push(
                `passPlan entry '${entry.id}' has invalid cullMode '${entry.cullMode}'.`
            );
        }
        if (
            entry.enabledWhenUniformNonZero !== undefined &&
            !entry.enabledWhenUniformNonZero.startsWith('_')
        ) {
            errors.push(
                `passPlan entry '${entry.id}' enabledWhenUniformNonZero '${entry.enabledWhenUniformNonZero}' must start with '_'.`
            );
        }
    });
};

const validateCapabilities = (definition: MaterialModelDefinition, errors: string[]): void => {
    const profiles: string[] = [];

    definition.capabilities.forEach((entry, entryIndex) => {
        const path = joinErrorPath('capabilities', String(entryIndex));

        if (!CAPABILITY_PROFILE_VALUES.includes(entry.profile)) {
            errors.push(`${path} has invalid profile '${entry.profile}'.`);
        } else if (profiles.includes(entry.profile)) {
            errors.push(`capabilities contains duplicate profile '${entry.profile}'.`);
        } else {
            profiles.push(entry.profile);
        }

        if (!CAPABILITY_STATUS_VALUES.includes(entry.status)) {
            errors.push(`capability '${entry.profile}' has invalid status '${entry.status}'.`);
        }
    });
};

export interface MaterialModelValidationOptions {
    readonly allowCurrentContract?: boolean;
}

export const validateMaterialModelDefinition = (
    definition: MaterialModelDefinition,
    options: MaterialModelValidationOptions = {}
): MaterialContractValidationResult => {
    const errors: string[] = [];
    const allowCurrent = options.allowCurrentContract === true;
    const allowedModels = allowCurrent ? MODEL_ID_VALUES : V1_MODEL_ID_VALUES;
    const allowedDomains = allowCurrent ? DOMAIN_ID_VALUES : V1_DOMAIN_ID_VALUES;
    const allowedFamilies = allowCurrent ? COMPILER_FAMILY_VALUES : V1_COMPILER_FAMILY_VALUES;

    if (
        allowCurrent
            ? definition.contractVersion !== 1 && definition.contractVersion !== 2
            : definition.contractVersion !== CONTRACT_VERSION_V1
    ) {
        errors.push(
            `material model '${definition.id}' has contractVersion ${String(
                definition.contractVersion
            )}; expected ${allowCurrent ? '1 or 2' : CONTRACT_VERSION_V1}.`
        );
    }
    if (definition.id.length === 0) {
        errors.push('material model has an empty id.');
    } else if (!allowedModels.includes(definition.id)) {
        errors.push(
            `material model id '${definition.id}' is not a ${
                allowCurrent ? 'current' : 'V1'
            } model id.`
        );
    }
    if (definition.label.length === 0) {
        errors.push(`material model '${definition.id}' has an empty label.`);
    }
    if (definition.description.length === 0) {
        errors.push(`material model '${definition.id}' has an empty description.`);
    }
    if (!allowedDomains.includes(definition.domain)) {
        errors.push(`material model '${definition.id}' has invalid domain '${definition.domain}'.`);
    }
    if (!allowedFamilies.includes(definition.compilerFamily)) {
        errors.push(
            `material model '${definition.id}' has invalid compilerFamily '${definition.compilerFamily}'.`
        );
    }
    if (definition.defaultShaderId.length === 0) {
        errors.push(`material model '${definition.id}' has an empty defaultShaderId.`);
    }
    if (definition.stages.length === 0) {
        errors.push(`material model '${definition.id}' declares no stage contracts.`);
    }
    if (definition.outputSlots.length === 0) {
        errors.push(`material model '${definition.id}' declares no output slots.`);
    }
    if (definition.passPlan.length === 0) {
        errors.push(`material model '${definition.id}' declares no pass plan entries.`);
    }
    if (definition.capabilities.length === 0) {
        errors.push(`material model '${definition.id}' declares no capability matrix entries.`);
    }

    const slotsByKey = validateOutputSlots(definition, errors, allowCurrent);
    validateStageContracts(definition, slotsByKey, errors);
    validatePassPlan(definition, errors);
    validateCapabilities(definition, errors);

    return { valid: errors.length === 0, errors };
};

export const validateBuiltinMaterialModelsV1 = (): MaterialContractValidationResult => {
    const errors: string[] = [];

    for (const definition of BUILTIN_MATERIAL_MODELS_V1) {
        errors.push(...validateMaterialModelDefinition(definition).errors);
    }

    return { valid: errors.length === 0, errors };
};

export const MATERIAL_MODEL_REGISTRY_V1: ReadonlyMap<MaterialModelId, MaterialModelDefinition> =
    V1_MATERIAL_MODEL_DEFINITIONS_BY_ID;

const CONTRACT_VERSION = 2 as const;

const CAP_SUPPORTED: MaterialCapabilityStatus = 'supported';
const CAP_PARTIAL: MaterialCapabilityStatus = 'partial';
const CAP_UNSUPPORTED: MaterialCapabilityStatus = 'unsupported';

const MODEL_VERTEX_STAGE_LABEL = 'Vertex Stage';
const MODEL_FRAGMENT_STAGE_LABEL = 'Surface Stage';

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

const NATIVE_PENDING_NOTE = 'C# native runtime parity for extended models is scheduled for a follow-up wave.';

export const MATERIAL_PASS_ID_REFRACTION_COPY = 'refraction-copy';
export const MATERIAL_PASS_ID_SSS_BLUR = 'sss-blur';

const EMPTY_PASS_PLAN: readonly MaterialPassPlanEntryDefinition[] = Object.freeze([]);

const SHADER_ID_REFRACTION_COPY = 'gltf/refraction-copy';
const SHADER_ID_SSS_BLUR = 'gltf/sss-blur';

const standardSurfacePasses = (): readonly MaterialPassPlanEntryDefinition[] => [
    { id: 'main', phase: 'default', required: true },
    { id: 'forward-add', phase: 'forward-add' },
    { id: 'shadow-caster', phase: 'shadow-caster' },
];

const pbrSurfacePasses = (): readonly MaterialPassPlanEntryDefinition[] => [
    ...standardSurfacePasses(),
    {
        id: MATERIAL_PASS_ID_REFRACTION_COPY,
        phase: 'refraction',
        shaderId: SHADER_ID_REFRACTION_COPY,
        depthTest: false,
        depthWrite: false,
        enabledWhenUniformNonZero: '_TransmissionFactor',
    },
    {
        id: MATERIAL_PASS_ID_SSS_BLUR,
        phase: 'subsurface',
        shaderId: SHADER_ID_SSS_BLUR,
        depthTest: false,
        depthWrite: false,
        blend: true,
        enabledWhenUniformNonZero: '_SubsurfaceFactor',
    },
];

export const findMaterialPassPlanEntry = (
    passPlan: readonly MaterialPassPlanEntryDefinition[] | undefined,
    passId: string
): MaterialPassPlanEntryDefinition | undefined => {
    if (!passPlan) {
        return undefined;
    }

    for (let index = 0; index < passPlan.length; index += 1) {
        if (passPlan[index]!.id === passId) {
            return passPlan[index];
        }
    }

    return undefined;
};

const readGateUniform = (
    uniforms: Readonly<Record<string, unknown>> | undefined,
    uniformName: string
): number | null => {
    if (!uniforms) {
        return null;
    }

    const value = uniforms[uniformName];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return null;
    }

    return value;
};

/**
 * Evaluates one `passPlan` gate against live material uniforms. `required`
 * entries are always enabled; a gate the runtime cannot read (missing or
 * non-numeric uniform) disables the entry rather than guessing.
 */
export const isMaterialPassPlanEntryEnabled = (
    entry: MaterialPassPlanEntryDefinition,
    uniforms: Readonly<Record<string, unknown>> | undefined
): boolean => {
    const gate = entry.enabledWhenUniformNonZero;
    if (gate === undefined) {
        return true;
    }

    return (readGateUniform(uniforms, gate) ?? 0) > 0;
};

/**
 * Resolves the pass plan a material actually contributes to the frame. This is
 * the only reader of `enabledWhenUniformNonZero`; anything that used to treat
 * a gated entry as unconditional now has to go through here.
 */
export const resolveEnabledMaterialPassPlan = (
    passPlan: readonly MaterialPassPlanEntryDefinition[] | undefined,
    uniforms: Readonly<Record<string, unknown>> | undefined
): readonly MaterialPassPlanEntryDefinition[] => {
    if (!passPlan || passPlan.length === 0) {
        return EMPTY_PASS_PLAN;
    }

    const enabled: MaterialPassPlanEntryDefinition[] = [];
    for (let index = 0; index < passPlan.length; index += 1) {
        const entry = passPlan[index]!;
        if (isMaterialPassPlanEntryEnabled(entry, uniforms)) {
            enabled.push(entry);
        }
    }

    return enabled;
};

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

export const MATERIAL_DOMAINS: readonly MaterialDomainDefinition[] = Object.freeze([
    {
        id: 'surface',
        label: 'Surface',
        description: '3D and 2D geometry surfaces rendered into opaque, cutout, or blended scene passes.',
        defaultModelId: 'pbr',
        supportsVertexOffset: true,
        supportsDepthOffset: true,
        capabilities: makeCapabilities(CAP_SUPPORTED, CAP_PARTIAL, {
            standard: 'Full surface lighting, cutout, alpha blend, and multi-pass outline execution.',
            minimal: 'Reduced light budget and disabled advanced PBR lobes.',
            native: 'C# native runtime covers core PBR/Unlit only; extended models follow in native wave.',
        }),
    },
    {
        id: 'decal',
        label: 'Decal',
        description: 'Overlay projection surfaces with depth-biased blending onto existing geometry.',
        defaultModelId: 'decal',
        supportsVertexOffset: true,
        supportsDepthOffset: true,
        capabilities: makeCapabilities(CAP_SUPPORTED, CAP_UNSUPPORTED, {
            standard: 'Decal blending, angle fade, and depth bias execute via gltf/decal.',
            minimal: 'Minimal profile disables projected decal passes.',
            native: NATIVE_PENDING_NOTE,
        }),
    },
    {
        id: 'post-process',
        label: 'Post-Process',
        description: 'Screen-space full-frame compositing and color grading contract.',
        defaultModelId: 'post-process',
        supportsVertexOffset: false,
        supportsDepthOffset: true,
        capabilities: makeCapabilities(CAP_SUPPORTED, CAP_PARTIAL, {
            standard: 'Color grading, tint, vignette, and blend factor execute via post-process/contract.',
            minimal: 'Reduced screen-space passes without depth-based masking.',
            native: NATIVE_PENDING_NOTE,
        }),
    },
    {
        id: 'volume',
        label: 'Volume',
        description:
            'Volumetric density raymarching with Beer-Lambert absorption and Henyey-Greenstein phase scattering.',
        defaultModelId: 'volume',
        supportsVertexOffset: false,
        supportsDepthOffset: false,
        capabilities: [
            {
                profile: 'webgl2-standard',
                status: CAP_SUPPORTED,
                notes: 'Volumetric raymarch pass executes Beer-Lambert density and anisotropic scattering via gltf/volume.',
            },
            {
                profile: 'webgl2-minimal',
                status: CAP_UNSUPPORTED,
                notes: 'Volumetric raymarching is unsupported on the minimal profile.',
            },
            {
                profile: 'native',
                status: CAP_UNSUPPORTED,
                notes: NATIVE_PENDING_NOTE,
            },
        ],
    },
]);

const pbrSlots = [
    vertexOffsetSlot(CAP_PARTIAL),
    ...baseSurfaceSlots({ includeNormal: true, includeOcclusion: true }),
    ...pbrFeatureSlots(true),
    depthOffsetSlot('advanced', '0'),
];

const unlitSlots = [
    vertexOffsetSlot(CAP_PARTIAL),
    ...baseSurfaceSlots({ includeNormal: false, includeOcclusion: false }),
    depthOffsetSlot('advanced', '0'),
];

const toonSlots = [
    vertexOffsetSlot(CAP_PARTIAL),
    ...baseSurfaceSlots({ includeNormal: true, includeOcclusion: true }),
    ...toonSpecificSlots(),
];

const hairSlots = [
    vertexOffsetSlot(CAP_PARTIAL),
    ...baseSurfaceSlots({ includeNormal: true, includeOcclusion: true }),
    makeSlot(
        'specularShift',
        'Primary Specular Shift',
        'fragment',
        'hair',
        'float',
        'hair.specularShift',
        { bindingKey: '_HairSpecularShift', defaultValue: '0.12', optional: true }
    ),
    makeSlot(
        'secondaryShift',
        'Secondary Specular Shift',
        'fragment',
        'hair',
        'float',
        'hair.secondaryShift',
        { bindingKey: '_HairSecondaryShift', defaultValue: '-0.08', optional: true }
    ),
    makeSlot(
        'primaryHighlight',
        'Primary Highlight',
        'fragment',
        'hair',
        'vec3',
        'hair.primaryHighlight',
        { bindingKey: '_HairPrimaryColor', defaultValue: '[1, 0.96, 0.9]', optional: true }
    ),
    makeSlot(
        'secondaryHighlight',
        'Secondary Highlight',
        'fragment',
        'hair',
        'vec3',
        'hair.secondaryHighlight',
        { bindingKey: '_HairSecondaryColor', defaultValue: '[0.85, 0.55, 0.35]', optional: true }
    ),
    makeSlot(
        'hairRoughness',
        'Hair Roughness',
        'fragment',
        'hair',
        'float',
        'hair.roughness',
        { bindingKey: '_HairRoughness', defaultValue: '0.32', optional: true }
    ),
    makeSlot('scatterTint', 'Scatter Tint', 'fragment', 'hair', 'vec3', 'hair.scatterTint', {
        bindingKey: '_HairScatterColor',
        defaultValue: '[0.45, 0.2, 0.1]',
        optional: true,
    }),
    makeSlot(
        'strandDirection',
        'Strand Direction',
        'fragment',
        'hair',
        'vec3',
        'hair.strandDirection',
        { bindingKey: '_HairStrandDirection', defaultValue: '[0, 1, 0]', optional: true }
    ),
];

const clothSlots = [
    vertexOffsetSlot(CAP_PARTIAL),
    ...baseSurfaceSlots({
        includeNormal: true,
        includeOcclusion: true,
        defaultRoughness: '0.78',
    }),
    makeSlot('fuzzColor', 'Fuzz Color', 'fragment', 'cloth', 'vec3', 'cloth.fuzzColor', {
        bindingKey: '_ClothFuzzColor',
        defaultValue: '[0.9, 0.92, 0.96]',
        optional: true,
    }),
    makeSlot(
        'fuzzRoughness',
        'Fuzz Roughness',
        'fragment',
        'cloth',
        'float',
        'cloth.fuzzRoughness',
        { bindingKey: '_ClothFuzzRoughness', defaultValue: '0.45', optional: true }
    ),
    makeSlot('sheenScale', 'Sheen Scale', 'fragment', 'cloth', 'float', 'cloth.sheenScale', {
        bindingKey: '_ClothSheenScale',
        defaultValue: '0.85',
        optional: true,
    }),
    makeSlot('subsurface', 'Subsurface', 'fragment', 'cloth', 'float', 'subsurface.factor', {
        bindingKey: '_SubsurfaceFactor',
        defaultValue: '0.25',
        optional: true,
    }),
    makeSlot(
        'subsurfaceColor',
        'Subsurface Color',
        'fragment',
        'cloth',
        'vec3',
        'subsurface.color',
        { bindingKey: '_SubsurfaceColorFactor', defaultValue: '[0.8, 0.35, 0.25]', optional: true }
    ),
];

const waterSlots = [
    vertexOffsetSlot(CAP_PARTIAL),
    makeSlot('waveAmplitude', 'Wave Amplitude', 'vertex', 'vertex', 'float', 'water.waveAmplitude', {
        bindingKey: '_WaterWaveAmplitude',
        defaultValue: '0.12',
        optional: true,
    }),
    makeSlot('waveFrequency', 'Wave Frequency', 'vertex', 'vertex', 'float', 'water.waveFrequency', {
        bindingKey: '_WaterWaveFrequency',
        defaultValue: '1.8',
        optional: true,
    }),
    makeSlot('waveSpeed', 'Wave Speed', 'vertex', 'vertex', 'float', 'water.waveSpeed', {
        bindingKey: '_WaterWaveSpeed',
        defaultValue: '1.4',
        optional: true,
    }),
    ...baseSurfaceSlots({
        includeNormal: true,
        includeOcclusion: false,
        defaultRoughness: '0.06',
        defaultOpacity: '0.82',
    }),
    makeSlot('deepColor', 'Deep Color', 'fragment', 'water', 'vec3', 'water.deepColor', {
        bindingKey: '_WaterDeepColor',
        defaultValue: '[0.03, 0.16, 0.28]',
        optional: true,
    }),
    makeSlot('fresnelPower', 'Fresnel Power', 'fragment', 'water', 'float', 'water.fresnelPower', {
        bindingKey: '_WaterFresnelPower',
        defaultValue: '4',
        optional: true,
    }),
    makeSlot('rippleScale', 'Ripple Scale', 'fragment', 'water', 'float', 'water.rippleScale', {
        bindingKey: '_WaterRippleScale',
        defaultValue: '4',
        optional: true,
    }),
    makeSlot('rippleSpeed', 'Ripple Speed', 'fragment', 'water', 'float', 'water.rippleSpeed', {
        bindingKey: '_WaterRippleSpeed',
        defaultValue: '0.6',
        optional: true,
    }),
    makeSlot('foamColor', 'Foam Color', 'fragment', 'water', 'vec3', 'water.foamColor', {
        bindingKey: '_WaterFoamColor',
        defaultValue: '[0.95, 0.98, 1]',
        optional: true,
    }),
    makeSlot('foamThreshold', 'Foam Threshold', 'fragment', 'water', 'float', 'water.foamThreshold', {
        bindingKey: '_WaterFoamThreshold',
        defaultValue: '0.72',
        optional: true,
    }),
    depthOffsetSlot('water', '0'),
];

const foliageSlots = [
    vertexOffsetSlot(CAP_PARTIAL),
    makeSlot('windStrength', 'Wind Strength', 'vertex', 'vertex', 'float', 'foliage.windStrength', {
        bindingKey: '_WindStrength',
        defaultValue: '0.2',
        optional: true,
    }),
    makeSlot('windSpeed', 'Wind Speed', 'vertex', 'vertex', 'float', 'foliage.windSpeed', {
        bindingKey: '_WindSpeed',
        defaultValue: '1.6',
        optional: true,
    }),
    makeSlot(
        'windTurbulence',
        'Wind Turbulence',
        'vertex',
        'vertex',
        'float',
        'foliage.windTurbulence',
        { bindingKey: '_WindTurbulence', defaultValue: '1.2', optional: true }
    ),
    ...baseSurfaceSlots({
        includeNormal: true,
        includeOcclusion: true,
        defaultRoughness: '0.55',
        defaultAlphaCutoff: '0.45',
    }),
    makeSlot('translucency', 'Translucency', 'fragment', 'foliage', 'float', 'foliage.translucency', {
        bindingKey: '_FoliageTranslucency',
        defaultValue: '0.65',
        optional: true,
    }),
    makeSlot(
        'subsurfaceColor',
        'Subsurface Color',
        'fragment',
        'foliage',
        'vec3',
        'subsurface.color',
        { bindingKey: '_SubsurfaceColorFactor', defaultValue: '[0.55, 0.85, 0.25]', optional: true }
    ),
    makeSlot(
        'subsurfacePower',
        'Subsurface Power',
        'fragment',
        'foliage',
        'float',
        'foliage.subsurfacePower',
        { bindingKey: '_FoliageSubsurfacePower', defaultValue: '2.5', optional: true }
    ),
];

const spriteSlots = [
    vertexOffsetSlot(CAP_PARTIAL),
    ...baseSurfaceSlots({ includeNormal: false, includeOcclusion: false }),
    makeSlot('tintColor', 'Sprite Tint', 'fragment', 'sprite', 'vec3', 'sprite.tintColor', {
        bindingKey: '_SpriteTintColor',
        defaultValue: '[1, 1, 1]',
        optional: true,
    }),
    makeSlot(
        'flipbookFrame',
        'Flipbook Frame',
        'fragment',
        'sprite',
        'float',
        'sprite.flipbookFrame',
        { bindingKey: '_FlipbookFrame', defaultValue: '0', optional: true }
    ),
    makeSlot('flipbookGrid', 'Flipbook Grid', 'fragment', 'sprite', 'vec2', 'sprite.flipbookGrid', {
        bindingKey: '_FlipbookGrid',
        defaultValue: '[1, 1]',
        optional: true,
    }),
];

const particleSlots = [
    vertexOffsetSlot(CAP_PARTIAL),
    ...baseSurfaceSlots({ includeNormal: false, includeOcclusion: false }),
    makeSlot('softness', 'Soft Edge', 'fragment', 'particle', 'float', 'particle.softness', {
        bindingKey: '_ParticleSoftness',
        defaultValue: '0.5',
        optional: true,
    }),
    makeSlot(
        'flipbookProgress',
        'Flipbook Progress',
        'fragment',
        'particle',
        'float',
        'particle.flipbookProgress',
        { bindingKey: '_FlipbookProgress', defaultValue: '0', optional: true }
    ),
    makeSlot(
        'additiveMix',
        'Additive Mix',
        'fragment',
        'particle',
        'float',
        'particle.additiveMix',
        { bindingKey: '_ParticleAdditiveMix', defaultValue: '0.35', optional: true }
    ),
];

const composableSlots = [
    vertexOffsetSlot(CAP_PARTIAL),
    makeSlot(
        'surfaceAttributes',
        'Surface Attributes',
        'fragment',
        'composable',
        'surfaceAttributes',
        'composable.surfaceAttributes',
        {
            defaultValue: 'default',
            optional: true,
            description: 'Receives bundled surface attribute layers composed upstream.',
        }
    ),
    ...baseSurfaceSlots({ includeNormal: true, includeOcclusion: true }),
    ...pbrFeatureSlots(true),
    depthOffsetSlot('advanced', '0'),
];

const decalSlots = [
    vertexOffsetSlot(CAP_PARTIAL),
    ...baseSurfaceSlots({ includeNormal: true, includeOcclusion: true, includeOpacityMask: false }),
    makeSlot('metallic', 'Metallic', 'fragment', 'decal', 'float', 'surface.metallic', {
        bindingKey: '_MetallicFactor',
        defaultValue: '0',
        optional: true,
    }),
    makeSlot('roughness', 'Roughness', 'fragment', 'decal', 'float', 'surface.roughness', {
        bindingKey: '_RoughnessFactor',
        defaultValue: '0.6',
        optional: true,
    }),
    makeSlot('decalBlend', 'Decal Blend', 'fragment', 'decal', 'float', 'decal.blend', {
        bindingKey: '_DecalBlend',
        defaultValue: '1',
        optional: true,
    }),
    makeSlot('angleFade', 'Angle Fade', 'fragment', 'decal', 'float', 'decal.angleFade', {
        bindingKey: '_DecalAngleFade',
        defaultValue: '0.25',
        optional: true,
    }),
    depthOffsetSlot('decal', '-0.002'),
];

const postProcessSlots = [
    makeSlot(
        'vertexOffset',
        'Vertex Offset',
        'vertex',
        'vertex',
        'vec3',
        'vertex.offset',
        {
            bindingKey: '_VertexOffset',
            defaultValue: '[0, 0, 0]',
            optional: true,
            capability: CAP_UNSUPPORTED,
            description: 'Fullscreen post-process geometry ignores vertex offsets.',
        }
    ),
    ...baseSurfaceSlots({ includeNormal: false, includeOcclusion: false, includeOpacityMask: false }),
    makeSlot('postTintColor', 'Grade Tint', 'fragment', 'post-process', 'vec3', 'postProcess.tintColor', {
        bindingKey: '_PostTintColor',
        defaultValue: '[1, 1, 1]',
        optional: true,
    }),
    makeSlot(
        'vignetteIntensity',
        'Vignette Intensity',
        'fragment',
        'post-process',
        'float',
        'postProcess.vignette',
        { bindingKey: '_PostVignetteIntensity', defaultValue: '0.25', optional: true }
    ),
    makeSlot('saturation', 'Saturation', 'fragment', 'post-process', 'float', 'postProcess.saturation', {
        bindingKey: '_PostSaturation',
        defaultValue: '1',
        optional: true,
    }),
    makeSlot('contrast', 'Contrast', 'fragment', 'post-process', 'float', 'postProcess.contrast', {
        bindingKey: '_PostContrast',
        defaultValue: '1',
        optional: true,
    }),
    makeSlot(
        'blendFactor',
        'Blend Factor',
        'fragment',
        'post-process',
        'float',
        'postProcess.blendFactor',
        { bindingKey: '_PostBlendFactor', defaultValue: '1', optional: true }
    ),
    depthOffsetSlot('post-process', '0'),
];

const volumeSlots = [
    makeSlot('vertexOffset', 'Vertex Offset', 'vertex', 'vertex', 'vec3', 'vertex.offset', {
        bindingKey: '_VertexOffset',
        defaultValue: '[0, 0, 0]',
        optional: true,
        capability: CAP_UNSUPPORTED,
        description: 'Volumetric bounds ignore per-vertex displacement.',
    }),
    makeSlot('baseColor', 'Albedo Scatter', 'fragment', 'volume', 'vec3', 'volume.albedo', {
        bindingKey: '_BaseColorFactor',
        defaultValue: '[0.85, 0.9, 0.95]',
    }),
    makeSlot('volumeDensity', 'Volume Density', 'fragment', 'volume', 'float', 'volume.density', {
        bindingKey: '_VolumeDensity',
        defaultValue: '1.2',
        optional: true,
    }),
    makeSlot(
        'volumeAbsorption',
        'Absorption Rate',
        'fragment',
        'volume',
        'float',
        'volume.absorption',
        {
            bindingKey: '_VolumeAbsorption',
            defaultValue: '0.85',
            optional: true,
        }
    ),
    makeSlot(
        'volumeScatterColor',
        'Scatter Tint',
        'fragment',
        'volume',
        'vec3',
        'volume.scatterColor',
        {
            bindingKey: '_VolumeScatterColor',
            defaultValue: '[0.95, 0.98, 1]',
            optional: true,
        }
    ),
    makeSlot(
        'volumeAnisotropy',
        'Phase Anisotropy (g)',
        'fragment',
        'volume',
        'float',
        'volume.anisotropy',
        {
            bindingKey: '_VolumeAnisotropy',
            defaultValue: '0.45',
            optional: true,
        }
    ),
    makeSlot('emission', 'Emission', 'fragment', 'volume', 'vec3', 'surface.emission', {
        bindingKey: '_EmissiveFactor',
        defaultValue: '[0, 0, 0]',
        optional: true,
    }),
    makeSlot(
        'emissionIntensity',
        'Emission Intensity',
        'fragment',
        'volume',
        'float',
        'surface.emissionIntensity',
        {
            bindingKey: '_EmissiveIntensity',
            defaultValue: '1',
            optional: true,
            advanced: true,
        }
    ),
];

export const BUILTIN_MATERIAL_MODELS: readonly MaterialModelDefinition[] = Object.freeze([
    {
        contractVersion: CONTRACT_VERSION,
        id: 'pbr',
        label: 'PBR',
        description:
            'Model-driven physically based surface with ambient occlusion, opacity map, and advanced specular lobes.',
        domain: 'surface',
        compilerFamily: 'gltf/pbr',
        defaultShaderId: 'gltf/pbr',
        defaultTemplateId: 'pbr-standard',
        stages: buildStagesFromSlots(pbrSlots),
        outputSlots: pbrSlots,
        passPlan: pbrSurfacePasses(),
        capabilities: makeCapabilities(CAP_SUPPORTED, CAP_PARTIAL, {
            standard: 'Surface, AO, opacity map, and advanced lobes compile end-to-end; Vertex Offset runs in generated shaders.',
            minimal: 'Reduced light budget; clearcoat, sheen, anisotropy, subsurface, iridescence, and transmission are dropped.',
            native: 'Native consumes core PBR only; advanced slots await native wave.',
        }, CAP_PARTIAL),
    },
    {
        contractVersion: CONTRACT_VERSION,
        id: 'unlit',
        label: 'Unlit',
        description: 'Shading-free surface model driven by base color, opacity/mask, opacity map, and emission.',
        domain: 'surface',
        compilerFamily: 'gltf/unlit',
        defaultShaderId: 'gltf/unlit',
        defaultTemplateId: 'unlit-emissive-fx',
        stages: buildStagesFromSlots(unlitSlots),
        outputSlots: unlitSlots,
        passPlan: [
            { id: 'main', phase: 'default', required: true },
            { id: 'shadow-caster', phase: 'shadow-caster' },
        ],
        capabilities: makeCapabilities(CAP_SUPPORTED, CAP_SUPPORTED, {
            standard: 'Surface, opacity map, and emission compile across generated and stock shaders.',
            minimal: 'Minimal profile matches standard unlit output.',
            native: 'Native renders unlit base surface without graph-authored Vertex Offset.',
        }, CAP_PARTIAL),
    },
    {
        contractVersion: CONTRACT_VERSION,
        id: 'toon',
        label: 'Toon',
        description: 'Cel-shaded model with shadow/highlight/rim bands, ambient occlusion, opacity map, and inverted-hull outline pass.',
        domain: 'surface',
        compilerFamily: 'gltf/toon',
        defaultShaderId: 'gltf/toon',
        defaultTemplateId: 'toon-character',
        stages: buildStagesFromSlots(toonSlots),
        outputSlots: toonSlots,
        passPlan: [
            ...standardSurfacePasses(),
            {
                id: 'outline',
                phase: 'outline',
                shaderId: 'gltf/toon-outline',
                cullMode: 'front',
                depthTest: true,
                depthWrite: true,
                enabledWhenUniformNonZero: '_OutlineWidth',
            },
        ],
        capabilities: makeCapabilities(CAP_SUPPORTED, CAP_UNSUPPORTED, {
            standard: 'Toon shading bands, AO, opacity map, and inverted-hull outline pass execute end to end.',
            minimal: 'Minimal WebGL2 profile omits toon multi-pass shading.',
            native: NATIVE_PENDING_NOTE,
        }),
    },
    {
        contractVersion: CONTRACT_VERSION,
        id: 'hair',
        label: 'Hair',
        description: 'Kajiya-Kay anisotropic dual-highlight hair strand shading with transmission scatter.',
        domain: 'surface',
        compilerFamily: 'gltf/hair',
        defaultShaderId: 'gltf/hair',
        defaultTemplateId: 'hair-anisotropic',
        stages: buildStagesFromSlots(hairSlots),
        outputSlots: hairSlots,
        passPlan: standardSurfacePasses(),
        capabilities: makeCapabilities(CAP_SUPPORTED, CAP_PARTIAL, {
            standard: 'Primary/secondary shifted strand specular and scatter tint execute via gltf/hair.',
            minimal: 'Minimal profile reduces hair shading to single-lobe approximation.',
            native: NATIVE_PENDING_NOTE,
        }),
    },
    {
        contractVersion: CONTRACT_VERSION,
        id: 'cloth',
        label: 'Cloth',
        description: 'Microfiber Charlie-sheen and subsurface fabric BRDF for velvet, woven textiles, and silk.',
        domain: 'surface',
        compilerFamily: 'gltf/cloth',
        defaultShaderId: 'gltf/cloth',
        defaultTemplateId: 'cloth-velvet',
        stages: buildStagesFromSlots(clothSlots),
        outputSlots: clothSlots,
        passPlan: standardSurfacePasses(),
        capabilities: makeCapabilities(CAP_SUPPORTED, CAP_PARTIAL, {
            standard: 'Charlie fuzz sheen and fabric wrap subsurface execute via gltf/cloth.',
            minimal: 'Minimal profile simplifies microfiber sheen.',
            native: NATIVE_PENDING_NOTE,
        }),
    },
    {
        contractVersion: CONTRACT_VERSION,
        id: 'water',
        label: 'Water',
        description: 'Wave-displaced animated water surface with Fresnel reflection tint, depth absorption, and edge foam.',
        domain: 'surface',
        compilerFamily: 'gltf/water',
        defaultShaderId: 'gltf/water',
        defaultTemplateId: 'water-stylized-ocean',
        stages: buildStagesFromSlots(waterSlots, false),
        outputSlots: waterSlots,
        passPlan: [{ id: 'main', phase: 'default', blend: true, depthWrite: false, required: true }],
        capabilities: makeCapabilities(CAP_SUPPORTED, CAP_PARTIAL, {
            standard: 'Vertex wave displacement, scrolling ripples, Fresnel, and foam execute via gltf/water.',
            minimal: 'Minimal profile simplifies multi-wave ripples.',
            native: NATIVE_PENDING_NOTE,
        }),
    },
    {
        contractVersion: CONTRACT_VERSION,
        id: 'foliage',
        label: 'Foliage',
        description: 'Double-sided wind-animated vegetation model with backlit wrap translucency and alpha cutout.',
        domain: 'surface',
        compilerFamily: 'gltf/foliage',
        defaultShaderId: 'gltf/foliage',
        defaultTemplateId: 'foliage-wind-canopy',
        stages: buildStagesFromSlots(foliageSlots, false),
        outputSlots: foliageSlots,
        passPlan: [
            { id: 'main', phase: 'default', cullMode: 'none', required: true },
            { id: 'shadow-caster', phase: 'shadow-caster' },
        ],
        capabilities: makeCapabilities(CAP_SUPPORTED, CAP_PARTIAL, {
            standard: 'Double-sided lighting, wind sway vertex animation, and foliage translucency execute via gltf/foliage.',
            minimal: 'Minimal profile omits foliage subsurface scatter.',
            native: NATIVE_PENDING_NOTE,
        }),
    },
    {
        contractVersion: CONTRACT_VERSION,
        id: 'sprite',
        label: 'Sprite',
        description: '2D sprite surface model with tint, atlas/flipbook UV framing, opacity map, and alpha blending.',
        domain: 'surface',
        compilerFamily: 'sprite',
        defaultShaderId: 'Render2D/Sprite',
        defaultTemplateId: 'sprite-lit-fx',
        stages: buildStagesFromSlots(spriteSlots),
        outputSlots: spriteSlots,
        passPlan: [
            { id: 'main', phase: 'default', cullMode: 'none', blend: true, depthWrite: false, required: true },
        ],
        capabilities: makeCapabilities(CAP_SUPPORTED, CAP_SUPPORTED, {
            standard: 'Sprite tint, opacity map, and flipbook controls map cleanly onto the 2D sprite pipeline.',
            minimal: 'Full sprite parity on minimal profile.',
            native: NATIVE_PENDING_NOTE,
        }),
    },
    {
        contractVersion: CONTRACT_VERSION,
        id: 'particle',
        label: 'Particle',
        description: 'Additive/alpha VFX particle surface with soft edge falloff, flipbook blending, and emissive boost.',
        domain: 'surface',
        compilerFamily: 'particle',
        defaultShaderId: 'gltf/particle',
        defaultTemplateId: 'particle-soft-additive',
        stages: buildStagesFromSlots(particleSlots),
        outputSlots: particleSlots,
        passPlan: [
            { id: 'main', phase: 'default', cullMode: 'none', blend: true, depthWrite: false, required: true },
        ],
        capabilities: makeCapabilities(CAP_SUPPORTED, CAP_SUPPORTED, {
            standard: 'Softness, emissive boost, and additive mix execute via gltf/particle.',
            minimal: 'Core blended particle shading supported.',
            native: NATIVE_PENDING_NOTE,
        }),
    },
    {
        contractVersion: CONTRACT_VERSION,
        id: 'composable',
        label: 'Composable',
        description: 'Modular Surface Attributes bundle and ordered Material Layering model built on top of PBR.',
        domain: 'surface',
        compilerFamily: 'gltf/composable',
        defaultShaderId: 'gltf/pbr',
        defaultTemplateId: 'composable-layered-metal',
        stages: buildStagesFromSlots(composableSlots, true, 'Composable Stage'),
        outputSlots: composableSlots,
        passPlan: pbrSurfacePasses(),
        capabilities: makeCapabilities(CAP_SUPPORTED, CAP_PARTIAL, {
            standard: 'Surface Attributes node bundles and ordered layer stacks lower directly to PBR bindings/shaders.',
            minimal: 'Advanced PBR sections trimmed in minimal profile.',
            native: NATIVE_PENDING_NOTE,
        }),
    },
    {
        contractVersion: CONTRACT_VERSION,
        id: 'decal',
        label: 'Decal',
        description: 'Projected overlay decal domain with angle attenuation, roughness/normal override, and depth bias.',
        domain: 'decal',
        compilerFamily: 'gltf/decal',
        defaultShaderId: 'gltf/decal',
        defaultTemplateId: 'decal-weathering',
        stages: buildStagesFromSlots(decalSlots, true, 'Decal Stage'),
        outputSlots: decalSlots,
        passPlan: [
            {
                id: 'main',
                phase: 'decal',
                shaderId: 'gltf/decal',
                cullMode: 'back',
                depthTest: true,
                depthWrite: false,
                blend: true,
                required: true,
            },
        ],
        capabilities: makeCapabilities(CAP_SUPPORTED, CAP_UNSUPPORTED, {
            standard: 'Decal blending, angle fade, and depth bias execute via gltf/decal.',
            minimal: 'Projected decals disabled on minimal profile.',
            native: NATIVE_PENDING_NOTE,
        }),
    },
    {
        contractVersion: CONTRACT_VERSION,
        id: 'post-process',
        label: 'Post-Process',
        description: 'Fullscreen color grading, vignette, tint, and blend contract integrated with PostProcessStack.',
        domain: 'post-process',
        compilerFamily: 'post-process',
        defaultShaderId: 'post-process/contract',
        defaultTemplateId: 'post-process-vignette-grade',
        stages: buildStagesFromSlots(postProcessSlots, true, 'Post-Process Stage'),
        outputSlots: postProcessSlots,
        passPlan: [
            {
                id: 'main',
                phase: 'post-process',
                shaderId: 'post-process/contract',
                cullMode: 'none',
                depthTest: false,
                depthWrite: false,
                blend: true,
                required: true,
            },
        ],
        capabilities: makeCapabilities(CAP_SUPPORTED, CAP_PARTIAL, {
            standard: 'Fullscreen tint, vignette, saturation, contrast, and blend execute via post-process/contract.',
            minimal: 'Simplified tint and opacity compositing on minimal profile.',
            native: NATIVE_PENDING_NOTE,
        }),
    },
    {
        contractVersion: CONTRACT_VERSION,
        id: 'volume',
        label: 'Volume',
        description:
            'Volumetric raymarched medium with Beer-Lambert extinction, 3D FBM density advection, and Henyey-Greenstein phase scattering.',
        domain: 'volume',
        compilerFamily: 'gltf/volume',
        defaultShaderId: 'gltf/volume',
        defaultTemplateId: 'volume-fog-cloud',
        stages: buildStagesFromSlots(volumeSlots, true, 'Volume Raymarch Stage'),
        outputSlots: volumeSlots,
        passPlan: [
            {
                id: 'volume-raymarch',
                phase: 'volume',
                shaderId: 'gltf/volume',
                cullMode: 'front',
                depthTest: true,
                depthWrite: false,
                blend: true,
                required: true,
            },
        ],
        capabilities: makeCapabilities(CAP_SUPPORTED, CAP_UNSUPPORTED, {
            standard: '16-step volumetric raymarch, Beer-Lambert optical absorption, and phase scattering execute via gltf/volume.',
            minimal: 'Volumetric raymarching is omitted on the minimal WebGL2 profile.',
            native: NATIVE_PENDING_NOTE,
        }),
    },
]);

export const MATERIAL_MODEL_REGISTRY: ReadonlyMap<MaterialModelId, MaterialModelDefinition> =
    new Map<MaterialModelId, MaterialModelDefinition>(
        BUILTIN_MATERIAL_MODELS.map((definition) => [definition.id, definition])
    );

const MATERIAL_DOMAINS_BY_ID: ReadonlyMap<MaterialDomainId, MaterialDomainDefinition> = new Map<
    MaterialDomainId,
    MaterialDomainDefinition
>(MATERIAL_DOMAINS.map((domain) => [domain.id, domain]));

const MINIMAL_STRIPPED_PBR_SECTIONS = new Set([
    'clearcoat',
    'sheen',
    'anisotropy',
    'subsurface',
    'iridescence',
    'transmission',
]);

export const listMaterialModelDefinitions = (): readonly MaterialModelDefinition[] =>
    BUILTIN_MATERIAL_MODELS;

export const getMaterialModelDefinition = (
    id: string
): MaterialModelDefinition | undefined => MATERIAL_MODEL_REGISTRY.get(id as MaterialModelId);

export const listMaterialDomains = (): readonly MaterialDomainDefinition[] => MATERIAL_DOMAINS;

export const getMaterialDomainDefinition = (
    id: string
): MaterialDomainDefinition | undefined => MATERIAL_DOMAINS_BY_ID.get(id as MaterialDomainId);

export const resolveModelOutputSlot = (
    modelId: string,
    slotKey: string
): MaterialOutputSlotDefinition | undefined =>
    getMaterialModelDefinition(modelId)?.outputSlots.find((slot) => slot.key === slotKey);

export const resolveModelStageSlots = (
    modelId: string,
    stage: MaterialStageId
): readonly string[] =>
    getMaterialModelDefinition(modelId)?.stages.find((entry) => entry.stage === stage)?.slots ??
    [];

export const resolveMaterialModelCapability = (
    modelId: string,
    profile: MaterialRenderProfileId
): MaterialModelCapabilityMatrixEntry | undefined =>
    getMaterialModelDefinition(modelId)?.capabilities.find(
        (entry) => entry.profile === profile
    );

export const resolveOutputSlotCapability = (
    modelId: string,
    slotKey: string,
    profile: MaterialRenderProfileId
): MaterialCapabilityStatus => {
    const model = getMaterialModelDefinition(modelId);
    const slot = model?.outputSlots.find((entry) => entry.key === slotKey);
    if (!model || !slot) {
        return CAP_UNSUPPORTED;
    }

    const modelCapability =
        model.capabilities.find((entry) => entry.profile === profile)?.status ?? CAP_UNSUPPORTED;
    if (modelCapability === CAP_UNSUPPORTED || slot.capability === CAP_UNSUPPORTED) {
        return CAP_UNSUPPORTED;
    }

    if (profile === 'native') {
        return slot.stage === 'fragment' &&
            (model.id === 'pbr' || model.id === 'unlit') &&
            slot.section === 'surface' &&
            slot.key !== 'opacityMap'
            ? CAP_PARTIAL
            : CAP_UNSUPPORTED;
    }

    if (profile === 'webgl2-minimal') {
        if (model.id === 'pbr' && MINIMAL_STRIPPED_PBR_SECTIONS.has(slot.section)) {
            return CAP_UNSUPPORTED;
        }
        if (modelCapability === CAP_PARTIAL && slot.section !== 'surface') {
            return CAP_PARTIAL;
        }
    }

    return slot.capability;
};

export const resolveModelIdFromLegacyShaderId = (shaderId: string): MaterialModelId => {
    const normalized = shaderId.trim();
    if (normalized === 'Render2D/Sprite' || normalized.startsWith('sprite/')) {
        return 'sprite';
    }
    if (normalized === 'gltf/particle' || normalized === 'scene/particle-point') {
        return 'particle';
    }
    if (normalized === 'gltf/unlit' || normalized.startsWith('gltf/unlit/')) {
        return 'unlit';
    }
    if (normalized === 'gltf/toon' || normalized.startsWith('gltf/toon/')) {
        return 'toon';
    }
    if (normalized === 'gltf/hair' || normalized.startsWith('gltf/hair/')) {
        return 'hair';
    }
    if (normalized === 'gltf/cloth' || normalized.startsWith('gltf/cloth/')) {
        return 'cloth';
    }
    if (normalized === 'gltf/water' || normalized.startsWith('gltf/water/')) {
        return 'water';
    }
    if (normalized === 'gltf/foliage' || normalized.startsWith('gltf/foliage/')) {
        return 'foliage';
    }
    if (normalized === 'gltf/decal' || normalized.startsWith('gltf/decal/')) {
        return 'decal';
    }
    if (normalized === 'post-process/contract' || normalized.startsWith('post-process/')) {
        return 'post-process';
    }
    if (normalized === 'gltf/volume' || normalized.startsWith('gltf/volume/')) {
        return 'volume';
    }
    return 'pbr';
};

export const resolveShaderIdFromModelId = (
    modelId: MaterialModelId,
    currentShaderId?: string
): string => {
    if (modelId === 'unlit' && currentShaderId === 'Render2D/Sprite') {
        return currentShaderId;
    }
    return getMaterialModelDefinition(modelId)?.defaultShaderId ?? 'gltf/pbr';
};


export const serializeMaterialModels = (): string =>
    serializeMaterialContractDocument(CONTRACT_VERSION, BUILTIN_MATERIAL_MODELS, MATERIAL_DOMAINS);

export const validateBuiltinMaterialModels = (): MaterialContractValidationResult => {
    const errors: string[] = [];

    for (const definition of BUILTIN_MATERIAL_MODELS) {
        errors.push(...validateMaterialModelDefinition(definition, { allowCurrentContract: true }).errors);
    }

    return { valid: errors.length === 0, errors };
};

/**
 * Which pass owns the value of an engine-supplied uniform: `frame` uniforms
 * hold one value for the whole frame (shared by every draw), `object` uniforms
 * are rewritten for every draw item.
 */
export type MaterialExternalUniformScope = 'frame' | 'object';

export type MaterialExternalUniformValueType = Extract<MaterialSlotValueType, 'vec2' | 'vec3'>;

/**
 * A shader input whose value comes from the renderer rather than from a
 * material. Output slots describe what an author can tune; external uniforms
 * describe what the engine guarantees to feed, so a generated shader can
 * sample them without the author declaring or binding a value themselves.
 */
export interface MaterialExternalUniformDefinition {
    readonly name: string;
    readonly label: string;
    readonly valueType: MaterialExternalUniformValueType;
    readonly scope: MaterialExternalUniformScope;
    readonly semantic: string;
    readonly stages: readonly MaterialStageId[];
    readonly defaultValue: readonly number[];
    readonly provider: string;
    readonly description: string;
}

const FRAGMENT_ONLY_STAGES: readonly MaterialStageId[] = Object.freeze(['fragment']);
const VERTEX_AND_FRAGMENT_STAGES: readonly MaterialStageId[] = Object.freeze([
    'vertex',
    'fragment',
]);

const EXTERNAL_UNIFORM_COMPONENT_COUNT: Readonly<
    Record<MaterialExternalUniformValueType, number>
> = Object.freeze({ vec2: 2, vec3: 3 });

export const MATERIAL_EXTERNAL_UNIFORM_RENDER_TARGET_SIZE = '_RenderTargetSize';
export const MATERIAL_EXTERNAL_UNIFORM_OBJECT_BOUNDS_CENTER = '_ObjectBoundsCenter';
export const MATERIAL_EXTERNAL_UNIFORM_OBJECT_BOUNDS_SIZE = '_ObjectBoundsSize';
export const MATERIAL_EXTERNAL_UNIFORM_MAIN_LIGHT_DIRECTION = '_MainLightDirection';
export const MATERIAL_EXTERNAL_UNIFORM_MAIN_LIGHT_COLOR = '_MainLightColor';

export const MATERIAL_EXTERNAL_UNIFORMS: readonly MaterialExternalUniformDefinition[] =
    Object.freeze([
        Object.freeze({
            name: MATERIAL_EXTERNAL_UNIFORM_RENDER_TARGET_SIZE,
            label: 'Render Target Size',
            valueType: 'vec2' as const,
            scope: 'frame' as const,
            semantic: 'screen.renderTargetSize',
            stages: FRAGMENT_ONLY_STAGES,
            defaultValue: Object.freeze([1, 1]),
            provider: 'scene-runtime: SceneExternalUniformBinder.applyFrame',
            description:
                'Width and height in pixels of the render target the draw is currently rasterizing into. Screen-space effects divide gl_FragCoord by it to recover normalised UVs.',
        }),
        Object.freeze({
            name: MATERIAL_EXTERNAL_UNIFORM_MAIN_LIGHT_DIRECTION,
            label: 'Main Light Direction',
            valueType: 'vec3' as const,
            scope: 'frame' as const,
            semantic: 'lighting.mainLightDirection',
            stages: VERTEX_AND_FRAGMENT_STAGES,
            defaultValue: Object.freeze([0, 1, 0]),
            provider: 'scene-runtime: SceneExternalUniformBinder.applyFrame',
            description:
                'Normalised direction from the shaded surface toward the primary directional light, so dot(normal, _MainLightDirection) is a ready NdotL. Falls back to (0, 1, 0) while the frame has no directional light.',
        }),
        Object.freeze({
            name: MATERIAL_EXTERNAL_UNIFORM_MAIN_LIGHT_COLOR,
            label: 'Main Light Color',
            valueType: 'vec3' as const,
            scope: 'frame' as const,
            semantic: 'lighting.mainLightColor',
            stages: VERTEX_AND_FRAGMENT_STAGES,
            defaultValue: Object.freeze([1, 1, 1]),
            provider: 'scene-runtime: SceneExternalUniformBinder.applyFrame',
            description:
                'Linear colour of the primary directional light premultiplied by its intensity. Falls back to (1, 1, 1) while the frame has no directional light.',
        }),
        Object.freeze({
            name: MATERIAL_EXTERNAL_UNIFORM_OBJECT_BOUNDS_CENTER,
            label: 'Object Bounds Center',
            valueType: 'vec3' as const,
            scope: 'object' as const,
            semantic: 'object.boundsCenter',
            stages: VERTEX_AND_FRAGMENT_STAGES,
            defaultValue: Object.freeze([0, 0, 0]),
            provider: 'scene-runtime: SceneExternalUniformBinder.applyObjectBounds',
            description:
                'Centre of the drawn mesh axis-aligned bounding box in object space, so it can be combined with a_Position or a pre-transform localPosition. Stays at the default when the mesh publishes no bounds.',
        }),
        Object.freeze({
            name: MATERIAL_EXTERNAL_UNIFORM_OBJECT_BOUNDS_SIZE,
            label: 'Object Bounds Size',
            valueType: 'vec3' as const,
            scope: 'object' as const,
            semantic: 'object.boundsSize',
            stages: VERTEX_AND_FRAGMENT_STAGES,
            defaultValue: Object.freeze([1, 1, 1]),
            provider: 'scene-runtime: SceneExternalUniformBinder.applyObjectBounds',
            description:
                'Edge lengths of the drawn mesh axis-aligned bounding box in object space. A unit default keeps size-normalised effects meaningful for meshes without bounds.',
        }),
    ]);

const MATERIAL_EXTERNAL_UNIFORMS_BY_NAME: ReadonlyMap<
    string,
    MaterialExternalUniformDefinition
> = new Map<string, MaterialExternalUniformDefinition>(
    MATERIAL_EXTERNAL_UNIFORMS.map((uniform) => [uniform.name, uniform])
);

export const listMaterialExternalUniforms = (
    scope?: MaterialExternalUniformScope
): readonly MaterialExternalUniformDefinition[] =>
    scope === undefined
        ? MATERIAL_EXTERNAL_UNIFORMS
        : MATERIAL_EXTERNAL_UNIFORMS.filter((uniform) => uniform.scope === scope);

export const getMaterialExternalUniform = (
    name: string
): MaterialExternalUniformDefinition | undefined =>
    MATERIAL_EXTERNAL_UNIFORMS_BY_NAME.get(name);

export const isMaterialExternalUniformName = (name: string): boolean =>
    MATERIAL_EXTERNAL_UNIFORMS_BY_NAME.has(name);

export const listMaterialExternalUniformNames = (): readonly string[] =>
    MATERIAL_EXTERNAL_UNIFORMS.map((uniform) => uniform.name);

export const validateMaterialExternalUniforms = (): MaterialContractValidationResult => {
    const errors: string[] = [];
    const seen = new Set<string>();

    for (const uniform of MATERIAL_EXTERNAL_UNIFORMS) {
        if (!uniform.name.startsWith('_')) {
            errors.push(`external uniform ${uniform.name} must start with '_'`);
        }
        if (seen.has(uniform.name)) {
            errors.push(`duplicate external uniform ${uniform.name}`);
        }
        seen.add(uniform.name);
        if (!isMaterialSlotValueType(uniform.valueType)) {
            errors.push(`external uniform ${uniform.name} has an unsupported value type`);
        }
        if (uniform.defaultValue.length !== EXTERNAL_UNIFORM_COMPONENT_COUNT[uniform.valueType]) {
            errors.push(`external uniform ${uniform.name} default width does not match its type`);
        }
        if (uniform.stages.length === 0) {
            errors.push(`external uniform ${uniform.name} must reach at least one stage`);
        }
        if (uniform.provider.length === 0) {
            errors.push(`external uniform ${uniform.name} must name its runtime provider`);
        }
    }

    return { valid: errors.length === 0, errors };
};
