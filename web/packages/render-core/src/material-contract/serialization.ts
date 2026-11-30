import type {
    MaterialCapabilityStatus,
    MaterialDomainDefinition,
    MaterialModelCapabilityMatrixEntry,
    MaterialModelDefinition,
    MaterialOutputSlotDefinition,
    MaterialPassPlanEntryDefinition,
    MaterialStageContractDefinition,
} from './types';
import { CONTRACT_VERSION } from './slots';
import { MATERIAL_DOMAINS } from './domains';
import { BUILTIN_MATERIAL_MODELS } from './models';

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

export const serializeMaterialModels = (): string =>
    serializeMaterialContractDocument(CONTRACT_VERSION, BUILTIN_MATERIAL_MODELS, MATERIAL_DOMAINS);
