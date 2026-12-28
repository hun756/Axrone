export {
    script,
    Script,
    getComponentMetadata,
    setComponentMetadata,
    getAllScripts,
    getDependencyTree,
    validateAllScripts,
    getScriptMetrics,
    clearScriptCaches,
    clearScriptRegistry,
    __debugScriptSystem,
} from './script';

export {
    property,
    getComponentPropertyMetadata,
    getComponentPropertyMetadataByKey,
    setComponentPropertyMetadata,
    clearComponentPropertyMetadataCaches,
} from './property';

export type { ScriptMetadata, ScriptDecoratorOptions, ValidationResult } from './script';
export type {
    PropertyMetadata,
    PropertyDecoratorOptions,
    PropertyTypeId,
    PropertyTypeReference,
} from './property';

export {
    useInputMap,
    input,
    onInput,
    scheduledTask,
    getUseInputMaps,
    getInputActionBindings,
    getInputFieldBindings,
    getScheduledTaskBindings,
} from './bindings';

export type {
    InputActionBindingMetadata,
    InputFieldBindingMetadata,
    ScheduledTaskMetadata,
    UseInputMapMetadata,
} from './bindings';
