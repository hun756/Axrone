using System.Collections.Generic;

namespace Axrone.Ecs;

/// <summary>
/// Strongly-typed, zero-string signal with a single-listener fast path and
/// optional deferred queue to avoid re-entrancy spikes during physics/ECS steps.
/// </summary>
public sealed class Signal<T>
{
    private Action<T>? _single;
    private List<Action<T>>? _listeners;
    private Queue<T>? _deferred;
    private int _count;

    /// <summary>Number of active listeners.</summary>
    public int ListenerCount => _count;

    /// <summary>Subscribes a listener and returns an unsubscribe handle.</summary>
    public IDisposable Subscribe(Action<T> listener)
    {
        ArgumentNullException.ThrowIfNull(listener);

        if (_count == 0)
        {
            _single = listener;
            _count = 1;
        }
        else if (_listeners is null)
        {
            _listeners = new List<Action<T>>(2) { _single!, listener };
            _single = null;
            _count = 2;
        }
        else
        {
            _listeners.Add(listener);
            _count++;
        }

        return new Subscription(this, listener);
    }

    /// <summary>Unsubscribes a previously registered listener.</summary>
    public bool Unsubscribe(Action<T> listener)
    {
        if (_count == 0) return false;
        if (_count == 1)
        {
            if (!ReferenceEquals(_single, listener)) return false;
            _single = null;
            _count = 0;
            return true;
        }

        if (_listeners is null) return false;
        int idx = _listeners.IndexOf(listener);
        if (idx < 0) return false;

        _listeners.RemoveAt(idx);
        _count--;
        if (_count == 1)
        {
            _single = _listeners[0];
            _listeners = null;
        }

        return true;
    }

    /// <summary>Emits immediately to all active listeners.</summary>
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public void Emit(T payload)
    {
        if (_count == 0) return;
        if (_single is not null)
        {
            _single(payload);
            return;
        }

        List<Action<T>>? list = _listeners;
        if (list is null) return;
        int snapshotCount = list.Count;
        for (int i = 0; i < snapshotCount; i++)
        {
            list[i](payload);
        }
    }

    /// <summary>Queues a payload for deferred dispatch via <see cref="FlushDeferred"/>.</summary>
    public void EmitDeferred(T payload)
    {
        _deferred ??= new Queue<T>();
        _deferred.Enqueue(payload);
    }

    /// <summary>Dispatches all queued deferred payloads in FIFO order.</summary>
    public int FlushDeferred()
    {
        if (_deferred is null || _deferred.Count == 0) return 0;
        int flushed = 0;
        while (_deferred.Count > 0)
        {
            Emit(_deferred.Dequeue());
            flushed++;
        }

        return flushed;
    }

    /// <summary>Removes all listeners and pending deferred payloads.</summary>
    public void Clear()
    {
        _single = null;
        _listeners = null;
        _deferred?.Clear();
        _count = 0;
    }

    private sealed class Subscription(Signal<T> owner, Action<T> listener) : IDisposable
    {
        private Signal<T>? _owner = owner;
        private Action<T>? _listener = listener;

        public void Dispose()
        {
            Signal<T>? owner = Interlocked.Exchange(ref _owner, null);
            Action<T>? listener = _listener;
            _listener = null;
            if (owner is not null && listener is not null)
            {
                owner.Unsubscribe(listener);
            }
        }
    }
}
