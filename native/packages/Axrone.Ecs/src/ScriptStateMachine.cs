using System.Collections.Generic;

namespace Axrone.Ecs;

/// <summary>FSM handler lifecycle phase for <see cref="StateAttribute"/>.</summary>
public enum ScriptStatePhase : byte
{
    Enter = 0,
    Update = 1,
    Exit = 2,
}

/// <summary>
/// Registers a method as a handler for a named state in <see cref="ScriptStateMachine"/>.
/// </summary>
[AttributeUsage(AttributeTargets.Method, Inherited = true, AllowMultiple = true)]
public sealed class StateAttribute(string stateName, ScriptStatePhase phase = ScriptStatePhase.Update) : Attribute
{
    /// <summary>Logical state name.</summary>
    public string StateName { get; } = stateName ?? throw new ArgumentNullException(nameof(stateName));

    /// <summary>Lifecycle phase within the state.</summary>
    public ScriptStatePhase Phase { get; } = phase;
}

/// <summary>
/// Lightweight attribute-driven FSM runner for gameplay scripts (distinct from
/// <c>Axrone.Animation.StateMachine</c>).
/// </summary>
public sealed class ScriptStateMachine
{
    private sealed class StateBucket
    {
        public Action? Enter;
        public Action<float>? Update;
        public Action? Exit;
    }

    private readonly Dictionary<string, StateBucket> _states = new(StringComparer.Ordinal);
    private string? _currentState;

    /// <summary>Currently active state name, or null if unset.</summary>
    public string? CurrentState => _currentState;

    /// <summary>Builds state dispatch tables once from <paramref name="owner"/>'s <see cref="StateAttribute"/> methods.</summary>
    [UnconditionalSuppressMessage("Trimming", "IL2075", Justification = "StateAttribute methods are retained via script binding metadata.")]
    public ScriptStateMachine(object owner, string? initialState = null)
    {
        ArgumentNullException.ThrowIfNull(owner);
        Type type = owner.GetType();

        foreach (MethodInfo method in type.GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic))
        {
            foreach (StateAttribute attr in method.GetCustomAttributes<StateAttribute>())
            {
                if (!_states.TryGetValue(attr.StateName, out StateBucket? bucket))
                {
                    bucket = new StateBucket();
                    _states[attr.StateName] = bucket;
                }

                switch (attr.Phase)
                {
                    case ScriptStatePhase.Enter:
                        bucket.Enter = method.CreateDelegate<Action>(owner);
                        break;
                    case ScriptStatePhase.Exit:
                        bucket.Exit = method.CreateDelegate<Action>(owner);
                        break;
                    case ScriptStatePhase.Update:
                        bucket.Update = method.CreateDelegate<Action<float>>(owner);
                        break;
                }
            }
        }

        if (initialState is not null)
        {
            TransitionTo(initialState);
        }
    }

    /// <summary>Transitions to <paramref name="nextState"/>, invoking Exit then Enter.</summary>
    public bool TransitionTo(string nextState)
    {
        if (string.Equals(_currentState, nextState, StringComparison.Ordinal))
        {
            return false;
        }

        if (_currentState is not null && _states.TryGetValue(_currentState, out StateBucket? prev))
        {
            prev.Exit?.Invoke();
        }

        _currentState = nextState;
        if (_states.TryGetValue(nextState, out StateBucket? next))
        {
            next.Enter?.Invoke();
        }

        return true;
    }

    /// <summary>Runs the active state's Update handler.</summary>
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public void Update(float deltaTime)
    {
        if (_currentState is not null && _states.TryGetValue(_currentState, out StateBucket? bucket))
        {
            bucket.Update?.Invoke(deltaTime);
        }
    }
}
