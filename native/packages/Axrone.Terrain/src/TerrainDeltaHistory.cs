using System.Buffers;
using System.Runtime.CompilerServices;

namespace Axrone.Terrain;

/// <summary>Terrain authoring channel tracked by <see cref="TerrainDeltaStroke{T}"/>.</summary>
public enum TerrainDeltaChannel
{
    /// <summary>Heightmap samples (<see cref="float"/>, stride 1).</summary>
    Sculpt,

    /// <summary>RGBA splat weights (<see cref="byte"/>, stride 4).</summary>
    Paint,

    /// <summary>Per-cell hole mask (<see cref="byte"/>, stride 1).</summary>
    Hole,

    /// <summary>Per-layer foliage density (<see cref="byte"/>, stride 1).</summary>
    Foliage,
}

/// <summary>
/// Generic, <see cref="ArrayPool{T}"/>-backed tile-delta stroke for zero-GC
/// terrain undo/redo. Specialized by NativeAOT for each unmanaged sample type
/// (<see cref="float"/> or <see cref="byte"/>) with zero boxing.
/// </summary>
/// <typeparam name="T">Unmanaged buffer element type (<see cref="float"/> or <see cref="byte"/>).</typeparam>
public sealed class TerrainDeltaStroke<T> : IDisposable where T : unmanaged
{
    private readonly Dictionary<int, (T[] Buffer, int Length)> _tiles = [];
    private readonly int _stride;
    private readonly int _tileSize;
    private bool _disposed;

    /// <summary>Creates a pooled delta stroke recorder.</summary>
    public TerrainDeltaStroke(TerrainDeltaChannel channel, int side, int layer = 0, int tileSize = 16)
    {
        if (side <= 0)
        {
            throw new TerrainException(
                FormattableString.Invariant($"Invalid delta stroke side: {side}."),
                TerrainErrorCode.ValidationFailed);
        }

        if (tileSize <= 0)
        {
            throw new TerrainException(
                FormattableString.Invariant($"Invalid delta tileSize: {tileSize}."),
                TerrainErrorCode.ValidationFailed);
        }

        Channel = channel;
        Side = side;
        Layer = layer;
        _stride = channel == TerrainDeltaChannel.Paint ? 4 : 1;
        _tileSize = tileSize;
    }

    /// <summary>Gets the channel this stroke targets.</summary>
    public TerrainDeltaChannel Channel { get; }

    /// <summary>Gets the grid width/height in samples.</summary>
    public int Side { get; }

    /// <summary>Gets the optional layer index (for foliage strokes).</summary>
    public int Layer { get; }

    /// <summary>Gets the number of unique tiles captured.</summary>
    public int TileCount => _tiles.Count;

    /// <summary>Gets the logical byte footprint of captured tile samples.</summary>
    public long ByteLength { get; private set; }

    /// <summary>Captures any untouched tiles overlapping normalized <c>(u, v)</c> + world <paramref name="radius"/>.</summary>
    public void Capture(ReadOnlySpan<T> data, TerrainDescriptor descriptor, float u, float v, float radius)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ValidateBuffer(data.Length);

        float xRadius = ((radius * Side) / descriptor.Width) + 2f;
        float zRadius = ((radius * Side) / descriptor.Length) + 2f;
        int x0 = Math.Max(0, (int)MathF.Floor(((u * Side) - xRadius) / _tileSize) * _tileSize);
        int z0 = Math.Max(0, (int)MathF.Floor(((v * Side) - zRadius) / _tileSize) * _tileSize);
        int x1 = Math.Min(Side - 1, (int)MathF.Ceiling((u * Side) + xRadius));
        int z1 = Math.Min(Side - 1, (int)MathF.Ceiling((v * Side) + zRadius));

        int elemSize = Unsafe.SizeOf<T>();
        for (int z = z0; z <= z1; z += _tileSize)
        {
            int tileHeight = Math.Min(_tileSize, Side - z);
            for (int x = x0; x <= x1; x += _tileSize)
            {
                int key = (z * Side) + x;
                if (_tiles.ContainsKey(key))
                {
                    continue;
                }

                int rowStride = Math.Min(_tileSize, Side - x) * _stride;
                int length = rowStride * tileHeight;
                T[] rented = ArrayPool<T>.Shared.Rent(length);

                for (int row = 0; row < tileHeight; row++)
                {
                    int srcStart = (key + (row * Side)) * _stride;
                    data.Slice(srcStart, rowStride).CopyTo(rented.AsSpan(row * rowStride, rowStride));
                }

                _tiles.Add(key, (rented, length));
                ByteLength += (long)length * elemSize;
            }
        }
    }

    /// <summary>Swaps captured tiles with <paramref name="data"/> in place, inverting undo/redo with zero allocation.</summary>
    public void Swap(Span<T> data)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ValidateBuffer(data.Length);

        foreach ((int key, (T[] buffer, int length)) in _tiles)
        {
            int tileX = key % Side;
            int rowStride = Math.Min(_tileSize, Side - tileX) * _stride;
            int dstStart = key * _stride;
            Span<T> tileSpan = buffer.AsSpan(0, length);

            for (int i = 0; i < length; i += rowStride, dstStart += Side * _stride)
            {
                for (int j = 0; j < rowStride; j++)
                {
                    (data[dstStart + j], tileSpan[i + j]) = (tileSpan[i + j], data[dstStart + j]);
                }
            }
        }
    }

    /// <summary>Returns all rented tile buffers to <see cref="ArrayPool{T}.Shared"/>.</summary>
    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;
        foreach ((T[] buffer, _) in _tiles.Values)
        {
            ArrayPool<T>.Shared.Return(buffer);
        }

        _tiles.Clear();
        ByteLength = 0;
    }

    private void ValidateBuffer(int actualLength)
    {
        int expected = Side * Side * _stride;
        if (actualLength != expected)
        {
            throw new TerrainException(
                FormattableString.Invariant($"Terrain delta buffer length {actualLength} does not match expected {expected}."),
                TerrainErrorCode.ValidationFailed);
        }
    }
}

/// <summary>
/// RAM-budgeted undo/redo history stack managing pooled <see cref="TerrainDeltaStroke{T}"/>
/// entries. Evicted strokes are deterministically disposed back to <see cref="ArrayPool{T}.Shared"/>.
/// </summary>
/// <typeparam name="T">Unmanaged sample type.</typeparam>
public sealed class TerrainDeltaHistory<T> : IDisposable where T : unmanaged
{
    private readonly int _maxEntries;
    private readonly long _maxMemoryBytes;
    private readonly List<TerrainDeltaStroke<T>> _undo = [];
    private readonly List<TerrainDeltaStroke<T>> _redo = [];
    private bool _disposed;

    /// <summary>Creates a bounded pooled delta history.</summary>
    public TerrainDeltaHistory(int maxEntries = 32, long maxMemoryBytes = 16 * 1024 * 1024)
    {
        _maxEntries = Math.Max(1, maxEntries);
        _maxMemoryBytes = Math.Max(4096, maxMemoryBytes);
    }

    /// <summary>Gets whether an undo stroke is available.</summary>
    public bool CanUndo => _undo.Count > 0;

    /// <summary>Gets whether a redo stroke is available.</summary>
    public bool CanRedo => _redo.Count > 0;

    /// <summary>Gets the total logical bytes retained across undo and redo stacks.</summary>
    public long TotalBytes
    {
        get
        {
            long sum = 0;
            for (int i = 0; i < _undo.Count; i++) sum += _undo[i].ByteLength;
            for (int i = 0; i < _redo.Count; i++) sum += _redo[i].ByteLength;
            return sum;
        }
    }

    /// <summary>Pushes a completed stroke, clears redo, and evicts oldest strokes beyond budget.</summary>
    public void Push(TerrainDeltaStroke<T> stroke)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ArgumentNullException.ThrowIfNull(stroke);
        if (stroke.TileCount == 0)
        {
            stroke.Dispose();
            return;
        }

        ClearList(_redo);
        _undo.Add(stroke);
        EnforceBudgets();
    }

    /// <summary>Pops the latest undo stroke and moves it to the redo stack.</summary>
    public TerrainDeltaStroke<T>? PopUndo()
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        if (_undo.Count == 0) return null;
        int last = _undo.Count - 1;
        TerrainDeltaStroke<T> entry = _undo[last];
        _undo.RemoveAt(last);
        _redo.Add(entry);
        return entry;
    }

    /// <summary>Pops the latest redo stroke and moves it back to the undo stack.</summary>
    public TerrainDeltaStroke<T>? PopRedo()
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        if (_redo.Count == 0) return null;
        int last = _redo.Count - 1;
        TerrainDeltaStroke<T> entry = _redo[last];
        _redo.RemoveAt(last);
        _undo.Add(entry);
        return entry;
    }

    /// <summary>Disposes all retained strokes and returns pooled memory.</summary>
    public void Clear()
    {
        ClearList(_undo);
        ClearList(_redo);
    }

    /// <inheritdoc />
    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        Clear();
    }

    private void EnforceBudgets()
    {
        while (_undo.Count > _maxEntries)
        {
            _undo[0].Dispose();
            _undo.RemoveAt(0);
        }

        while (_undo.Count > 1 && TotalBytes > _maxMemoryBytes)
        {
            _undo[0].Dispose();
            _undo.RemoveAt(0);
        }
    }

    private static void ClearList(List<TerrainDeltaStroke<T>> list)
    {
        for (int i = 0; i < list.Count; i++)
        {
            list[i].Dispose();
        }

        list.Clear();
    }
}
