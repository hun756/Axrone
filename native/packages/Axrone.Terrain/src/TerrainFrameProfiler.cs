namespace Axrone.Terrain;

/// <summary>Per-frame terrain CPU/GPU telemetry sample.</summary>
public readonly record struct TerrainFrameSample(
    double TotalFrameMs,
    double LodEvalMs,
    double MeshUploadMs,
    double FoliageMs,
    double SculptMs,
    int VisibleTiles,
    int CulledTiles,
    int Lod0Count,
    int Lod1Count,
    int Lod2Count,
    int DrawnTriangles,
    int FullTriangles,
    long GpuUploadBytes);

/// <summary>Aggregated rolling telemetry summary produced by <see cref="TerrainFrameProfiler"/>.</summary>
public readonly record struct TerrainProfilerSummary(
    int SampleCount,
    double AvgFrameMs,
    double P95FrameMs,
    double MaxFrameMs,
    double AvgLodEvalMs,
    double AvgMeshUploadMs,
    double AvgSculptMs,
    double EstimatedFps,
    int LastVisibleTiles,
    int LastCulledTiles,
    int LastLod0Count,
    int LastLod1Count,
    int LastLod2Count,
    int LastDrawnTriangles,
    int LastFullTriangles,
    double TriangleReductionPct,
    long LastGpuUploadBytes);

/// <summary>
/// Zero-allocation ring-buffer terrain frame profiler matching TypeScript
/// <c>TerrainFrameProfiler</c>.
/// </summary>
public sealed class TerrainFrameProfiler
{
    private readonly double[] _totalMs;
    private readonly double[] _lodMs;
    private readonly double[] _uploadMs;
    private readonly double[] _sculptMs;
    private readonly double[] _scratchSort;
    private int _cursor;
    private int _count;

    private int _lastVisible;
    private int _lastCulled;
    private int _lastLod0;
    private int _lastLod1;
    private int _lastLod2;
    private int _lastDrawnTris;
    private int _lastFullTris;
    private long _lastUploadBytes;

    /// <summary>Creates a fixed-window ring-buffer profiler.</summary>
    public TerrainFrameProfiler(int windowSize = 64)
    {
        if (windowSize is < 4 or > 1024)
        {
            throw new TerrainException(
                FormattableString.Invariant($"Invalid profiler windowSize: {windowSize}."),
                TerrainErrorCode.ValidationFailed);
        }

        _totalMs = new double[windowSize];
        _lodMs = new double[windowSize];
        _uploadMs = new double[windowSize];
        _sculptMs = new double[windowSize];
        _scratchSort = new double[windowSize];
    }

    /// <summary>Gets the number of recorded samples currently in the window.</summary>
    public int SampleCount => _count;

    /// <summary>Records one terrain frame telemetry sample with zero heap allocation.</summary>
    public void Record(in TerrainFrameSample sample)
    {
        int idx = _cursor;
        _totalMs[idx] = Math.Max(0.0, sample.TotalFrameMs);
        _lodMs[idx] = Math.Max(0.0, sample.LodEvalMs);
        _uploadMs[idx] = Math.Max(0.0, sample.MeshUploadMs);
        _sculptMs[idx] = Math.Max(0.0, sample.SculptMs);

        _cursor = (idx + 1) % _totalMs.Length;
        if (_count < _totalMs.Length)
        {
            _count++;
        }

        _lastVisible = sample.VisibleTiles;
        _lastCulled = sample.CulledTiles;
        _lastLod0 = sample.Lod0Count;
        _lastLod1 = sample.Lod1Count;
        _lastLod2 = sample.Lod2Count;
        _lastDrawnTris = sample.DrawnTriangles;
        _lastFullTris = sample.FullTriangles;
        _lastUploadBytes = sample.GpuUploadBytes;
    }

    /// <summary>Computes rolling avg, p95, max, estimated FPS, and triangle reduction percentage.</summary>
    public TerrainProfilerSummary GetSummary()
    {
        int n = _count;
        if (n == 0)
        {
            return default;
        }

        double sumTotal = 0.0, sumLod = 0.0, sumUpload = 0.0, sumSculpt = 0.0, maxTotal = 0.0;
        for (int i = 0; i < n; i++)
        {
            double t = _totalMs[i];
            _scratchSort[i] = t;
            sumTotal += t;
            sumLod += _lodMs[i];
            sumUpload += _uploadMs[i];
            sumSculpt += _sculptMs[i];
            if (t > maxTotal) maxTotal = t;
        }

        Array.Sort(_scratchSort, 0, n);
        int p95Idx = Math.Min(n - 1, (int)(n * 0.95));
        double avg = sumTotal / n;
        double fps = avg > 1e-4 ? Math.Min(999.0, 1000.0 / avg) : 999.0;
        double triRed = _lastFullTris > 0 ? Math.Max(0.0, (1.0 - (_lastDrawnTris / (double)_lastFullTris)) * 100.0) : 0.0;

        return new TerrainProfilerSummary(
            n, avg, _scratchSort[p95Idx], maxTotal,
            sumLod / n, sumUpload / n, sumSculpt / n, fps,
            _lastVisible, _lastCulled, _lastLod0, _lastLod1, _lastLod2,
            _lastDrawnTris, _lastFullTris, triRed, _lastUploadBytes);
    }
}
