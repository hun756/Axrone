export {
    Component,
} from './component-system/core/component';
export { Signal } from './component-system/core/signal';
export type { SignalListener, SignalUnsubscribe } from './component-system/core/signal';
export {
    script,
    property,
    useInputMap,
    input,
    onInput,
    scheduledTask,
    getUseInputMaps,
    getInputActionBindings,
    getInputFieldBindings,
    getScheduledTaskBindings,
    AssetRef,
    getRegisteredScriptSystems,
    migrateComponentData,
    registerScriptMigrations,
    scriptSystem,
    applyInjections,
    getInjectMetadata,
    getStateMetadata,
    inject,
    SeededRng,
    ServiceContainer,
    state,
    StateMachine,
    getComponentMetadata,
    getComponentPropertyMetadata,
    getComponentPropertyMetadataByKey,
    getAllScripts,
    getDependencyTree,
    getScriptMetrics,
    setComponentMetadata,
    setComponentPropertyMetadata,
    validateAllScripts,
    clearScriptCaches,
    clearScriptRegistry,
    clearComponentPropertyMetadataCaches,
    __debugScriptSystem,
} from './component-system/decorators';
export type {
    ComponentConfig,
    ComponentDebug,
    ComponentLifecycle,
    ComponentSerialization,
    ComponentState,
    ComponentValidation,
} from './component-system/core/component';
export type {
    ScriptDecoratorOptions,
    ScriptMetadata,
    ValidationResult,
    PropertyAssetKind,
    PropertyMetadata,
    PropertyDecoratorOptions,
    PropertyTypeId,
    PropertyTypeReference,
    InputActionBindingMetadata,
    InputFieldBindingMetadata,
    ScheduledTaskMetadata,
    UseInputMapMetadata,
    AssetRefOptions,
    ScriptMigrationFn,
    ScriptMigrationsMap,
    ScriptSystemMetadata,
    InjectMetadata,
    ServiceToken,
    StateMetadata,
} from './component-system/decorators';

export { Entity, EntityLifecycleError } from './component-system/core/entity';
export type {
    EntityComponentEntry,
    EntityConfig,
    EntityLayer,
    EntityState,
    EntityTag,
    EventBus,
} from './component-system/core/entity';

export { World, EntityError, WorldError } from './component-system/core/world';
export type {
    WorldState,
} from './component-system/core/world';
export {
    createRenderMutationClock,
    bumpRenderMutationClock,
} from './component-system/core/render-mutation-clock';
export type { RenderMutationClock } from './component-system/core/render-mutation-clock';
export {
    getCreationTimestamp,
    isCreationBatchOpen,
    runWithinCreationBatch,
} from './component-system/core/creation-clock';

export { WorldEntityRegistry } from './component-system/core/world-entity-registry';
export { WorldDiagnostics } from './component-system/core/world-diagnostics';
export { WorldMetricsService } from './component-system/core/world-diagnostics';
export type { WorldMetrics } from './component-system/core/world-diagnostics';
export { WorldEventRuntime } from './component-system/core/world-event-runtime';
export { WorldMutationRuntime } from './component-system/core/world-mutation-runtime';
export { WorldQueryExecutionRuntime } from './component-system/core/world-query-execution-runtime';
export { WorldQueryRuntime } from './component-system/core/world-query-runtime';
export { WorldSingletonRegistry } from './component-system/core/world-singleton-registry';
export { WorldStorageRuntime } from './component-system/core/world-storage-runtime';
export type {
    WorldArchetypeResolution,
    WorldDestroyedEntity,
    WorldStorageDebugInfo,
} from './component-system/core/world-storage-runtime';

export { Hierarchy } from './component-system/components/hierarchy';
export { Transform } from './component-system/components/transform';

export { SystemManager, SystemPhase } from './component-system/systems/system-manager';

export { ECSObservables } from './component-system/observers/ecs-observer';

export { Archetype } from './component-system/archetype/archetype';
export { OptimizedQueryCache } from './component-system/archetype/query-cache';
export { ComponentPool } from './component-system/memory/component-pool';
export type { ComponentPoolConfig } from './component-system/memory/component-pool';

export type {
    EntityUid,
    ArchetypeId,
    ArchetypeSignature,
    BitMask,
    ComponentConstructor,
    ComponentId,
    ComponentInstance,
    ComponentMask,
    ComponentRegistry,
    EntityId,
    EventType,
    SystemId,
} from './component-system/types/core';
export type {
    ComponentMetadata,
    ComponentType,
    IComponentPool,
} from './component-system/types/component';
export type {
    ECSEventMap,
    WorldEvents,
} from './component-system/types/events';
export type {
    QueryChunkCallback,
    QueryComponentTuple,
    QueryForEachCallback,
    QueryPoolTuple,
    QueryResult,
    QueryView,
    System,
    SystemQuery,
} from './component-system/types/system';
