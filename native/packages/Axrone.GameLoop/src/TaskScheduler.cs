using System.Collections.Generic;

namespace Axrone.GameLoop;

/// <summary>Execution priority lane for <see cref="TaskScheduler"/>.</summary>
public enum TaskPriority : byte
{
    Critical = 0,
    Gameplay = 1,
    AI = 2,
    Cosmetic = 3,
}

/// <summary>Bucket ordering for tasks expiring on the same tick.</summary>
public enum TaskOrdering : byte
{
    Fifo = 0,
    Lifo = 1,
}

/// <summary>Generational handle identifying a scheduled task in <see cref="TaskScheduler"/>.</summary>
public readonly record struct TaskHandle(uint Value)
{
    public static readonly TaskHandle Invalid = new(0);
    public bool IsValid => Value != 0;
}

/// <summary>
/// Data-oriented 2-level hierarchical timing-wheel scheduler with SoA flat arrays,
/// generational handles, zero-closure callback IDs, O(1) insert/cancel, intrusive
/// per-scope cancellation, FIFO/LIFO ordering, frame budget deferral, and O(1) hit-stop.
/// </summary>
public sealed class TaskScheduler
{
    private const int IndexMask = 0xFFFF;
    private const int GenerationShift = 16;

    private readonly float _tickMs;
    private readonly int _wheelSize;
    private readonly int _wheelMask;
    private readonly TaskOrdering _ordering;
    private readonly Func<double> _clockMs;
    private double _frameBudgetMs;

    private float _timeScale = 1.0f;
    private float _hitStopRemainingMs;
    private float _accumulatorMs;
    private int _currentTick;
    private int _coarseTick;
    private int _coarseTicksSinceAdvance;

    private readonly int[] _fineHeads;
    private readonly int[] _fineTails;
    private readonly int[] _coarseHeads;
    private readonly int[] _coarseTails;

    private int _capacity;
    private byte[] _active;
    private ushort[] _generation;
    private int[] _bucketOf;
    private int[] _nextInBucket;
    private int[] _prevInBucket;
    private int[] _nextInScope;
    private int[] _prevInScope;
    private int[] _rounds;
    private float[] _intervalMs;
    private int[] _repeatLeft;
    private byte[] _priority;
    private ushort[] _callbackId;
    private int[] _scopeId;
    private double[] _payload;

    private int[] _freeStack;
    private int _freeTop;
    private int _activeCount;

    private readonly Dictionary<int, int> _scopeHeads = new();
    private readonly List<Action<double, int>> _callbacks = new();
    private readonly List<uint>[] _readyQueues = [new(), new(), new(), new()];

    public TaskScheduler(
        float tickMs = 4.0f,
        int wheelSize = 256,
        int initialCapacity = 1024,
        double frameBudgetMs = double.PositiveInfinity,
        TaskOrdering ordering = TaskOrdering.Fifo,
        Func<double>? clockMs = null)
    {
        _tickMs = MathF.Max(0.5f, tickMs);
        _wheelSize = NextPowerOfTwo(Math.Max(16, wheelSize));
        _wheelMask = _wheelSize - 1;
        _frameBudgetMs = frameBudgetMs > 0 ? frameBudgetMs : double.PositiveInfinity;
        _ordering = ordering;
        _clockMs = clockMs ?? (() => Stopwatch.GetTimestamp() * (1000.0 / Stopwatch.Frequency));

        _fineHeads = new int[_wheelSize];
        _fineTails = new int[_wheelSize];
        _coarseHeads = new int[_wheelSize];
        _coarseTails = new int[_wheelSize];
        Array.Fill(_fineHeads, -1);
        Array.Fill(_fineTails, -1);
        Array.Fill(_coarseHeads, -1);
        Array.Fill(_coarseTails, -1);

        _capacity = Math.Clamp(initialCapacity, 32, IndexMask);
        _active = new byte[_capacity];
        _generation = new ushort[_capacity];
        _bucketOf = new int[_capacity];
        _nextInBucket = new int[_capacity];
        _prevInBucket = new int[_capacity];
        _nextInScope = new int[_capacity];
        _prevInScope = new int[_capacity];
        _rounds = new int[_capacity];
        _intervalMs = new float[_capacity];
        _repeatLeft = new int[_capacity];
        _priority = new byte[_capacity];
        _callbackId = new ushort[_capacity];
        _scopeId = new int[_capacity];
        _payload = new double[_capacity];

        Array.Fill(_bucketOf, -1);
        Array.Fill(_nextInBucket, -1);
        Array.Fill(_prevInBucket, -1);
        Array.Fill(_nextInScope, -1);
        Array.Fill(_prevInScope, -1);

        _freeStack = new int[_capacity];
        for (int i = _capacity - 1; i >= 1; i--)
        {
            _freeStack[_freeTop++] = i;
        }
    }

    public int ActiveCount => _activeCount;

    public int DeferredCount =>
        _readyQueues[0].Count + _readyQueues[1].Count + _readyQueues[2].Count + _readyQueues[3].Count;

    public float TimeScale
    {
        get => _timeScale;
        set => _timeScale = float.IsFinite(value) && value >= 0.0f ? value : 1.0f;
    }

    public double FrameBudgetMs
    {
        get => _frameBudgetMs;
        set => _frameBudgetMs = value > 0 ? value : double.PositiveInfinity;
    }

    /// <summary>Freezes the entire timing wheel in O(1) for the given duration.</summary>
    public void HitStop(float durationMs)
    {
        if (durationMs > _hitStopRemainingMs)
        {
            _hitStopRemainingMs = durationMs;
        }
    }

    /// <summary>Registers a reusable zero-closure callback once at load time.</summary>
    public ushort RegisterCallback(Action<double, int> callback)
    {
        ArgumentNullException.ThrowIfNull(callback);
        int id = _callbacks.Count;
        if (id >= 0xFFFF)
        {
            throw new InvalidOperationException("TaskScheduler callback table overflow.");
        }

        _callbacks.Add(callback);
        return (ushort)id;
    }

    /// <summary>Schedules a zero-closure task in O(1).</summary>
    public TaskHandle After(
        float delayMs,
        ushort callbackId,
        double payload = 0.0,
        int scopeId = 0,
        TaskPriority priority = TaskPriority.Gameplay,
        int repeat = 1,
        float? intervalMs = null)
    {
        if (callbackId >= _callbacks.Count)
        {
            throw new ArgumentOutOfRangeException(nameof(callbackId));
        }

        int slot = AllocateSlot();
        ushort gen = (ushort)((_generation[slot] + 1) & 0x7FFF);
        if (gen == 0) gen = 1;

        _generation[slot] = gen;
        _active[slot] = 1;
        _callbackId[slot] = callbackId;
        _payload[slot] = payload;
        _priority[slot] = (byte)priority;
        _repeatLeft[slot] = repeat == 0 ? -1 : Math.Max(1, repeat);
        _intervalMs[slot] = MathF.Max(0.0f, intervalMs ?? delayMs);
        _scopeId[slot] = scopeId;

        if (scopeId != 0)
        {
            LinkIntoScope(slot, scopeId);
        }

        InsertIntoWheel(slot, MathF.Max(0.0f, delayMs));
        _activeCount++;
        return new TaskHandle(((uint)gen << GenerationShift) | (uint)slot);
    }

    /// <summary>Cancels a task in O(1). Safe with stale handles.</summary>
    public bool Cancel(TaskHandle handle)
    {
        if (!handle.IsValid) return false;
        int slot = (int)(handle.Value & IndexMask);
        ushort gen = (ushort)(handle.Value >> GenerationShift);
        if (slot <= 0 || slot >= _capacity || _active[slot] == 0 || _generation[slot] != gen)
        {
            return false;
        }

        FreeSlot(slot);
        return true;
    }

    /// <summary>Cancels all active tasks belonging to a scope.</summary>
    public int CancelScope(int scopeId)
    {
        if (!_scopeHeads.TryGetValue(scopeId, out int head))
        {
            return 0;
        }

        int cancelled = 0;
        while (head != -1)
        {
            int next = _nextInScope[head];
            FreeSlot(head);
            cancelled++;
            head = next;
        }

        _scopeHeads.Remove(scopeId);
        return cancelled;
    }

    /// <summary>Advances the wheel and runs due tasks within the configured frame budget.</summary>
    public void Step(float deltaMs)
    {
        if (_hitStopRemainingMs > 0.0f)
        {
            _hitStopRemainingMs = MathF.Max(0.0f, _hitStopRemainingMs - MathF.Max(0.0f, deltaMs));
            return;
        }

        _accumulatorMs += MathF.Max(0.0f, deltaMs) * _timeScale;
        while (_accumulatorMs >= _tickMs)
        {
            _accumulatorMs -= _tickMs;
            _currentTick++;
            _coarseTicksSinceAdvance++;
            if (_coarseTicksSinceAdvance >= _wheelSize)
            {
                _coarseTicksSinceAdvance = 0;
                _coarseTick++;
                CascadeCoarseBucket(_coarseTick & _wheelMask);
            }

            DrainFineBucket(_currentTick & _wheelMask);
        }

        bool hasBudget = double.IsFinite(_frameBudgetMs);
        double startMs = hasBudget ? _clockMs() : 0.0;

        for (int p = 0; p < 4; p++)
        {
            List<uint> queue = _readyQueues[p];
            if (queue.Count == 0) continue;

            int i = 0;
            while (i < queue.Count)
            {
                if (p > 0 && hasBudget && _clockMs() - startMs >= _frameBudgetMs)
                {
                    break;
                }

                ExecuteHandle(queue[i++]);
            }

            if (i > 0)
            {
                queue.RemoveRange(0, i);
            }
        }
    }

    private void CascadeCoarseBucket(int coarseIndex)
    {
        int slot = _coarseHeads[coarseIndex];
        int keepHead = -1;
        int keepTail = -1;

        while (slot != -1)
        {
            int next = _nextInBucket[slot];
            if (_rounds[slot] > 0)
            {
                _rounds[slot]--;
                _nextInBucket[slot] = -1;
                _prevInBucket[slot] = keepTail;
                if (keepTail != -1) _nextInBucket[keepTail] = slot;
                else keepHead = slot;
                keepTail = slot;
            }
            else
            {
                _bucketOf[slot] = -1;
                int fineTicks = Math.Max(1, (int)MathF.Round(_intervalMs[slot] / _tickMs) & _wheelMask);
                InsertIntoFineBucket(slot, fineTicks);
            }

            slot = next;
        }

        _coarseHeads[coarseIndex] = keepHead;
        _coarseTails[coarseIndex] = keepTail;
    }

    private void DrainFineBucket(int bucketIndex)
    {
        int slot = _fineHeads[bucketIndex];
        while (slot != -1)
        {
            int next = _nextInBucket[slot];
            _bucketOf[slot] = -1;
            _nextInBucket[slot] = -1;
            _prevInBucket[slot] = -1;
            uint packed = ((uint)_generation[slot] << GenerationShift) | (uint)slot;
            _readyQueues[_priority[slot]].Add(packed);
            slot = next;
        }

        _fineHeads[bucketIndex] = -1;
        _fineTails[bucketIndex] = -1;
    }

    private void ExecuteHandle(uint packed)
    {
        int slot = (int)(packed & IndexMask);
        ushort gen = (ushort)(packed >> GenerationShift);
        if (slot <= 0 || slot >= _capacity || _active[slot] == 0 || _generation[slot] != gen)
        {
            return;
        }

        Action<double, int> cb = _callbacks[_callbackId[slot]];
        double payload = _payload[slot];
        int scopeId = _scopeId[slot];
        int repeatLeft = _repeatLeft[slot];

        if (repeatLeft == 1)
        {
            FreeSlot(slot);
        }
        else
        {
            if (repeatLeft > 1) _repeatLeft[slot] = repeatLeft - 1;
            InsertIntoWheel(slot, _intervalMs[slot]);
        }

        cb(payload, scopeId);
    }

    private void InsertIntoWheel(int slot, float delayMs)
    {
        int ticks = Math.Max(1, (int)MathF.Ceiling(delayMs / _tickMs));
        if (ticks <= _wheelSize)
        {
            _rounds[slot] = 0;
            InsertIntoFineBucket(slot, ticks);
            return;
        }

        int coarseTicks = (ticks - 1) / _wheelSize;
        int coarseRounds = (coarseTicks - 1) / _wheelSize;
        int coarseBucket = (_coarseTick + coarseTicks) & _wheelMask;
        _rounds[slot] = coarseRounds;
        _bucketOf[slot] = -2 - coarseBucket;
        LinkIntoBucket(_coarseHeads, _coarseTails, coarseBucket, slot);
    }

    private void InsertIntoFineBucket(int slot, int ticks)
    {
        int bucket = (_currentTick + ticks) & _wheelMask;
        _bucketOf[slot] = bucket;
        LinkIntoBucket(_fineHeads, _fineTails, bucket, slot);
    }

    private void LinkIntoBucket(int[] heads, int[] tails, int bucket, int slot)
    {
        if (_ordering == TaskOrdering.Fifo)
        {
            int tail = tails[bucket];
            _nextInBucket[slot] = -1;
            _prevInBucket[slot] = tail;
            if (tail != -1) _nextInBucket[tail] = slot;
            else heads[bucket] = slot;
            tails[bucket] = slot;
        }
        else
        {
            int head = heads[bucket];
            _prevInBucket[slot] = -1;
            _nextInBucket[slot] = head;
            if (head != -1) _prevInBucket[head] = slot;
            else tails[bucket] = slot;
            heads[bucket] = slot;
        }
    }

    private void UnlinkFromBucket(int slot)
    {
        int encoded = _bucketOf[slot];
        if (encoded == -1) return;
        int prev = _prevInBucket[slot];
        int next = _nextInBucket[slot];

        if (encoded >= 0)
        {
            if (prev != -1) _nextInBucket[prev] = next;
            else _fineHeads[encoded] = next;
            if (next != -1) _prevInBucket[next] = prev;
            else _fineTails[encoded] = prev;
        }
        else
        {
            int coarse = -2 - encoded;
            if (prev != -1) _nextInBucket[prev] = next;
            else _coarseHeads[coarse] = next;
            if (next != -1) _prevInBucket[next] = prev;
            else _coarseTails[coarse] = prev;
        }

        _bucketOf[slot] = -1;
        _prevInBucket[slot] = -1;
        _nextInBucket[slot] = -1;
    }

    private void LinkIntoScope(int slot, int scopeId)
    {
        int head = _scopeHeads.TryGetValue(scopeId, out int h) ? h : -1;
        _prevInScope[slot] = -1;
        _nextInScope[slot] = head;
        if (head != -1) _prevInScope[head] = slot;
        _scopeHeads[scopeId] = slot;
    }

    private void UnlinkFromScope(int slot)
    {
        int scopeId = _scopeId[slot];
        if (scopeId == 0) return;

        int prev = _prevInScope[slot];
        int next = _nextInScope[slot];
        if (prev != -1) _nextInScope[prev] = next;
        else if (next != -1) _scopeHeads[scopeId] = next;
        else _scopeHeads.Remove(scopeId);

        if (next != -1) _prevInScope[next] = prev;
        _prevInScope[slot] = -1;
        _nextInScope[slot] = -1;
        _scopeId[slot] = 0;
    }

    private void FreeSlot(int slot)
    {
        UnlinkFromBucket(slot);
        UnlinkFromScope(slot);
        _active[slot] = 0;
        _activeCount--;
        _freeStack[_freeTop++] = slot;
    }

    private int AllocateSlot()
    {
        if (_freeTop == 0) Grow();
        return _freeStack[--_freeTop];
    }

    private void Grow()
    {
        int oldCap = _capacity;
        int newCap = Math.Min(IndexMask, oldCap * 2);
        if (newCap <= oldCap) throw new InvalidOperationException("TaskScheduler reached max capacity.");

        Array.Resize(ref _active, newCap);
        Array.Resize(ref _generation, newCap);
        Array.Resize(ref _bucketOf, newCap);
        Array.Resize(ref _nextInBucket, newCap);
        Array.Resize(ref _prevInBucket, newCap);
        Array.Resize(ref _nextInScope, newCap);
        Array.Resize(ref _prevInScope, newCap);
        Array.Resize(ref _rounds, newCap);
        Array.Resize(ref _intervalMs, newCap);
        Array.Resize(ref _repeatLeft, newCap);
        Array.Resize(ref _priority, newCap);
        Array.Resize(ref _callbackId, newCap);
        Array.Resize(ref _scopeId, newCap);
        Array.Resize(ref _payload, newCap);
        Array.Resize(ref _freeStack, newCap);

        Array.Fill(_bucketOf, -1, oldCap, newCap - oldCap);
        Array.Fill(_nextInBucket, -1, oldCap, newCap - oldCap);
        Array.Fill(_prevInBucket, -1, oldCap, newCap - oldCap);
        Array.Fill(_nextInScope, -1, oldCap, newCap - oldCap);
        Array.Fill(_prevInScope, -1, oldCap, newCap - oldCap);

        for (int i = newCap - 1; i >= oldCap; i--)
        {
            _freeStack[_freeTop++] = i;
        }

        _capacity = newCap;
    }

    private static int NextPowerOfTwo(int value)
    {
        int n = 1;
        while (n < value) n <<= 1;
        return n;
    }
}
