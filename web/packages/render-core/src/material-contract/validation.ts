import type {
    MaterialCapabilityStatus,
    MaterialCompilerFamily,
    MaterialContractValidationResult,
    MaterialDomainId,
    MaterialModelCapabilityMatrixEntry,
    MaterialModelDefinition,
    MaterialModelId,
    MaterialModelValidationOptions,
    MaterialOutputSlotDefinition,
    MaterialPassPlanEntryDefinition,
    MaterialSlotValueType,
    MaterialStageContractDefinition,
    MaterialStageId,
} from './types';
import { BUILTIN_MATERIAL_MODELS } from './models';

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
const DOMAIN_ID_VALUES: readonly MaterialDomainId[] = [
    'surface',
    'decal',
    'post-process',
    'volume',
];
const STAGE_ID_VALUES: readonly MaterialStageId[] = ['vertex', 'fragment'];
const SLOT_VALUE_TYPE_VALUES: readonly MaterialSlotValueType[] = [
    'float',
    'vec2',
    'vec3',
    'vec4',
    'tex',
    'bool',
    'surfaceAttributes',
];
const CAPABILITY_STATUS_VALUES: readonly MaterialCapabilityStatus[] = [
    'supported',
    'partial',
    'unsupported',
];
const COMPILER_FAMILY_VALUES: readonly MaterialCompilerFamily[] = [
    'gltf/pbr',
    'gltf/unlit',
    'gltf/toon',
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

export const isMaterialSlotValueType = (value: unknown): value is MaterialSlotValueType =>
    typeof value === 'string' && SLOT_VALUE_TYPE_VALUES.includes(value as MaterialSlotValueType);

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
    errors: string[]
): ReadonlyMap<string, MaterialOutputSlotDefinition> => {
    const slotsByKey = new Map<string, MaterialOutputSlotDefinition>();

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
        if (!SLOT_VALUE_TYPE_VALUES.includes(slot.valueType)) {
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
        if (slot.defaultValue !== undefined && !isMaterialSlotValueType(slot.valueType)) {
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

export const validateMaterialModelDefinition = (
    definition: MaterialModelDefinition,
    _options: MaterialModelValidationOptions = {}
): MaterialContractValidationResult => {
    const errors: string[] = [];

    if (definition.contractVersion !== 1 && definition.contractVersion !== 2) {
        errors.push(
            `material model '${definition.id}' has contractVersion ${String(
                definition.contractVersion
            )}; expected 1 or 2.`
        );
    }
    if (definition.id.length === 0) {
        errors.push('material model has an empty id.');
    } else if (!MODEL_ID_VALUES.includes(definition.id)) {
        errors.push(`material model id '${definition.id}' is not a valid model id.`);
    }
    if (definition.label.length === 0) {
        errors.push(`material model '${definition.id}' has an empty label.`);
    }
    if (definition.description.length === 0) {
        errors.push(`material model '${definition.id}' has an empty description.`);
    }
    if (!DOMAIN_ID_VALUES.includes(definition.domain)) {
        errors.push(`material model '${definition.id}' has invalid domain '${definition.domain}'.`);
    }
    if (!COMPILER_FAMILY_VALUES.includes(definition.compilerFamily)) {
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

    const slotsByKey = validateOutputSlots(definition, errors);
    validateStageContracts(definition, slotsByKey, errors);
    validatePassPlan(definition, errors);
    validateCapabilities(definition, errors);

    return { valid: errors.length === 0, errors };
};

export const validateBuiltinMaterialModels = (): MaterialContractValidationResult => {
    const errors: string[] = [];

    for (const definition of BUILTIN_MATERIAL_MODELS) {
        errors.push(...validateMaterialModelDefinition(definition).errors);
    }

    return { valid: errors.length === 0, errors };
};
