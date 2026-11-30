export type MaterialModelId =
    | 'pbr'
    | 'unlit'
    | 'toon'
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


export interface MaterialModelValidationOptions {
    readonly allowCurrentContract?: boolean;
}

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
