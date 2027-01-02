using System.Collections.Generic;

namespace Axrone.Ecs;

/// <summary>
/// Marks a field or property for automatic injection from a <see cref="ServiceContainer"/>.
/// </summary>
[AttributeUsage(AttributeTargets.Field | AttributeTargets.Property, Inherited = true, AllowMultiple = false)]
public sealed class InjectAttribute(Type? token = null) : Attribute
{
    /// <summary>Optional explicit service contract type; defaults to the member's type.</summary>
    public Type? Token { get; } = token;
}

/// <summary>
/// Lightweight O(1) scoped dependency injection container for Scene/World services.
/// </summary>
public sealed class ServiceContainer
{
    private readonly Dictionary<Type, object> _services = new();

    /// <summary>Registers or replaces a service instance for <typeparamref name="T"/>.</summary>
    public void Register<T>(T instance) where T : class
    {
        ArgumentNullException.ThrowIfNull(instance);
        _services[typeof(T)] = instance;
    }

    /// <summary>Resolves a registered service or returns null.</summary>
    public T? Resolve<T>() where T : class
        => _services.TryGetValue(typeof(T), out object? instance) ? (T)instance : null;

    /// <summary>Resolves a registered service by CLR type or returns null.</summary>
    public object? Resolve(Type token)
        => _services.TryGetValue(token, out object? instance) ? instance : null;

    /// <summary>Resolves a required service or throws if missing.</summary>
    public T Require<T>() where T : class
        => Resolve<T>() ?? throw new InvalidOperationException($"Service not registered: {typeof(T).FullName}");

    /// <summary>Unregisters a service type.</summary>
    public bool Unregister<T>() where T : class => _services.Remove(typeof(T));

    /// <summary>Removes all registered services.</summary>
    public void Clear() => _services.Clear();

    /// <summary>Injects all <see cref="InjectAttribute"/> members on <paramref name="target"/> once at bind time.</summary>
    [UnconditionalSuppressMessage("Trimming", "IL2075", Justification = "InjectAttribute members are retained via script binding metadata.")]
    public int ApplyInjections(object target)
    {
        ArgumentNullException.ThrowIfNull(target);
        Type type = target.GetType();
        int count = 0;

        foreach (FieldInfo field in type.GetFields(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic))
        {
            InjectAttribute? attr = field.GetCustomAttribute<InjectAttribute>();
            if (attr is null) continue;
            object? service = Resolve(attr.Token ?? field.FieldType);
            if (service is not null)
            {
                field.SetValue(target, service);
                count++;
            }
        }

        foreach (PropertyInfo prop in type.GetProperties(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic))
        {
            InjectAttribute? attr = prop.GetCustomAttribute<InjectAttribute>();
            if (attr is null || !prop.CanWrite) continue;
            object? service = Resolve(attr.Token ?? prop.PropertyType);
            if (service is not null)
            {
                prop.SetValue(target, service);
                count++;
            }
        }

        return count;
    }
}
