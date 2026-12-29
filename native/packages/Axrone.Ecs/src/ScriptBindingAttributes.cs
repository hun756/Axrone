using System.Collections.Generic;

namespace Axrone.Ecs;

/// <summary>Input binding phase matching the engine input pipeline.</summary>
public enum ScriptInputPhase : byte
{
    Started = 0,
    Performed = 1,
    Canceled = 2,
}

/// <summary>Declares that a component consumes the named input map context.</summary>
[AttributeUsage(AttributeTargets.Class | AttributeTargets.Struct, Inherited = false, AllowMultiple = true)]
public sealed class UseInputMapAttribute(string mapId, int priority = 0, bool consumeUsed = false) : Attribute
{
    public string MapId { get; } = mapId;
    public int Priority { get; } = priority;
    public bool ConsumeUsed { get; } = consumeUsed;
}

/// <summary>Binds a component field/property directly to a typed input action.</summary>
[AttributeUsage(AttributeTargets.Field | AttributeTargets.Property, Inherited = true, AllowMultiple = false)]
public sealed class InputFieldAttribute(string mapId, string actionName) : Attribute
{
    public string MapId { get; } = mapId;
    public string ActionName { get; } = actionName;
}

/// <summary>Binds a component method to a typed input action.</summary>
[AttributeUsage(AttributeTargets.Method, Inherited = true, AllowMultiple = true)]
public sealed class OnInputAttribute(
    string mapId,
    string actionName,
    ScriptInputPhase phase = ScriptInputPhase.Started,
    bool consumeBuffer = false) : Attribute
{
    public string MapId { get; } = mapId;
    public string ActionName { get; } = actionName;
    public ScriptInputPhase Phase { get; } = phase;
    public bool ConsumeBuffer { get; } = consumeBuffer;
}

/// <summary>Registers a zero-closure method slot id for timing-wheel scheduling.</summary>
[AttributeUsage(AttributeTargets.Method, Inherited = true, AllowMultiple = false)]
public sealed class ScheduledTaskAttribute(int taskId) : Attribute
{
    public int TaskId { get; } = taskId;
}

/// <summary>Marks a class as a batch-executed hybrid script system.</summary>
[AttributeUsage(AttributeTargets.Class, Inherited = false, AllowMultiple = false)]
public sealed class ScriptSystemAttribute(string name, string phase = "gameplay", params Type[] query) : Attribute
{
    public string Name { get; } = name;
    public string Phase { get; } = phase;
    public Type[] Query { get; } = query;
}

/// <summary>Strongly-typed asset reference supporting cancellable async preload.</summary>
public sealed class AssetRef<T>(string id, PropertyAssetKind kind, Func<string, CancellationToken, ValueTask<T>>? loader = null)
{
    private T? _resolved;
    private bool _loaded;

    public string Id { get; } = id;
    public PropertyAssetKind Kind { get; } = kind;
    public bool IsLoaded => _loaded;
    public T? Value => _resolved;

    public void SetResolved(T asset)
    {
        _resolved = asset;
        _loaded = true;
    }

    public async ValueTask<T> PreloadAsync(CancellationToken cancellationToken = default)
    {
        if (_loaded) return _resolved!;
        if (loader is null)
        {
            throw new InvalidOperationException($"AssetRef '{Id}' ({Kind}) has no loader attached.");
        }

        cancellationToken.ThrowIfCancellationRequested();
        T asset = await loader(Id, cancellationToken).ConfigureAwait(false);
        cancellationToken.ThrowIfCancellationRequested();
        _resolved = asset;
        _loaded = true;
        return asset;
    }
}

/// <summary>Versioned schema migration registry for serialized component payloads.</summary>
public static class ScriptMigrationRegistry
{
    private sealed record Entry(int TargetVersion, IReadOnlyDictionary<int, Func<Dictionary<string, object?>, Dictionary<string, object?>>> Migrations);

    private static readonly Dictionary<Type, Entry> s_entries = new();

    public static void Register(
        Type componentType,
        int targetVersion,
        IReadOnlyDictionary<int, Func<Dictionary<string, object?>, Dictionary<string, object?>>> migrations)
    {
        s_entries[componentType] = new Entry(targetVersion, migrations);
    }

    public static (int Version, Dictionary<string, object?> Data) Migrate(
        Type componentType,
        int fromVersion,
        Dictionary<string, object?> raw)
    {
        if (!s_entries.TryGetValue(componentType, out Entry? entry) || fromVersion >= entry.TargetVersion)
        {
            return (entry?.TargetVersion ?? fromVersion, raw);
        }

        Dictionary<string, object?> current = new(raw);
        for (int v = fromVersion; v < entry.TargetVersion; v++)
        {
            if (entry.Migrations.TryGetValue(v, out Func<Dictionary<string, object?>, Dictionary<string, object?>>? fn))
            {
                current = fn(current);
            }
        }

        return (entry.TargetVersion, current);
    }
}
