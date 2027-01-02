namespace Axrone.Terrain;

/// <summary>Integer sector coordinate in a multi-sector <see cref="WorldSectorGrid"/>.</summary>
public readonly record struct WorldSectorCoord(int SectorX, int SectorZ);

/// <summary>Budgeted load/evict plan produced by <see cref="WorldSectorGrid.PlanStreaming"/>.</summary>
public sealed class WorldSectorStreamingPlan
{
    /// <summary>Gets nearest-first missing sectors to load.</summary>
    public IReadOnlyList<WorldSectorCoord> ToLoad { get; init; } = [];

    /// <summary>Gets farthest-first out-of-range sectors to evict.</summary>
    public IReadOnlyList<WorldSectorCoord> ToEvict { get; init; } = [];

    /// <summary>Gets the number of currently resident sectors.</summary>
    public int LoadedCount { get; init; }
}

/// <summary>
/// Multi-sector open-world terrain partition manager matching TypeScript
/// <c>WorldSectorGrid</c>. Provides crack-free N/S/E/W border stitching,
/// global world-space height sampling, and budgeted streaming plans.
/// </summary>
public sealed class WorldSectorGrid
{
    private readonly float _sectorSize;
    private readonly float _maxHeight;
    private readonly int _resolution;
    private readonly int _viewRadius;
    private readonly int _maxLoads;
    private readonly int _maxEvicts;
    private readonly Dictionary<WorldSectorCoord, float[]> _sectors = [];

    /// <summary>Creates a multi-sector world grid.</summary>
    public WorldSectorGrid(
        float sectorSize,
        float maxHeight,
        int sectorResolution,
        int viewRadiusSectors = 1,
        int maxLoadsPerUpdate = 2,
        int maxEvictsPerUpdate = 4)
    {
        if (!float.IsFinite(sectorSize) || sectorSize <= 0f)
        {
            throw new TerrainException("Sector size must be finite and positive.", TerrainErrorCode.InvalidDimensions);
        }

        if (!float.IsFinite(maxHeight) || maxHeight <= 0f)
        {
            throw new TerrainException("Max height must be finite and positive.", TerrainErrorCode.InvalidDimensions);
        }

        TerrainLimits.AssertResolution(sectorResolution);
        _sectorSize = sectorSize;
        _maxHeight = maxHeight;
        _resolution = sectorResolution;
        _viewRadius = Math.Max(0, viewRadiusSectors);
        _maxLoads = Math.Max(1, maxLoadsPerUpdate);
        _maxEvicts = Math.Max(1, maxEvictsPerUpdate);
    }

    /// <summary>Gets the currently resident sector count.</summary>
    public int LoadedCount => _sectors.Count;

    /// <summary>Maps global <c>(worldX, worldZ)</c> to its owning sector coordinate.</summary>
    public WorldSectorCoord WorldToSector(float worldX, float worldZ) =>
        new((int)MathF.Floor(worldX / _sectorSize), (int)MathF.Floor(worldZ / _sectorSize));

    /// <summary>Registers a sector heightmap and optionally stitches borders against loaded neighbors.</summary>
    public void SetSector(WorldSectorCoord coord, TerrainHeightmap heightmap, bool stitchNeighbors = true)
    {
        ArgumentNullException.ThrowIfNull(heightmap);
        if (heightmap.Resolution != _resolution)
        {
            throw new TerrainException(
                "Sector heightmap resolution does not match WorldSectorGrid resolution.",
                TerrainErrorCode.HeightmapSizeMismatch);
        }

        _sectors[coord] = heightmap.Heights.ToArray();
        if (stitchNeighbors)
        {
            StitchSectorBorders(coord);
        }
    }

    /// <summary>Returns a snapshot heightmap for a resident sector, or <see langword="null"/>.</summary>
    public TerrainHeightmap? GetSector(WorldSectorCoord coord) =>
        _sectors.TryGetValue(coord, out float[]? heights)
            ? TerrainHeightmap.FromRawHeights(_resolution, heights)
            : null;

    /// <summary>Removes a sector from residency.</summary>
    public bool RemoveSector(WorldSectorCoord coord) => _sectors.Remove(coord);

    /// <summary>Averages shared border vertices with loaded N/S/E/W neighbors to eliminate cracks.</summary>
    public int StitchSectorBorders(WorldSectorCoord coord)
    {
        if (!_sectors.TryGetValue(coord, out float[]? c))
        {
            return 0;
        }

        int res = _resolution;
        int last = res - 1;
        var stitched = 0;

        if (_sectors.TryGetValue(new WorldSectorCoord(coord.SectorX + 1, coord.SectorZ), out float[]? east))
        {
            for (var z = 0; z < res; z++)
            {
                float avg = (c[(z * res) + last] + east[z * res]) * 0.5f;
                c[(z * res) + last] = avg;
                east[z * res] = avg;
            }
            stitched++;
        }

        if (_sectors.TryGetValue(new WorldSectorCoord(coord.SectorX - 1, coord.SectorZ), out float[]? west))
        {
            for (var z = 0; z < res; z++)
            {
                float avg = (c[z * res] + west[(z * res) + last]) * 0.5f;
                c[z * res] = avg;
                west[(z * res) + last] = avg;
            }
            stitched++;
        }

        if (_sectors.TryGetValue(new WorldSectorCoord(coord.SectorX, coord.SectorZ + 1), out float[]? south))
        {
            int lastRow = last * res;
            for (var x = 0; x < res; x++)
            {
                float avg = (c[lastRow + x] + south[x]) * 0.5f;
                c[lastRow + x] = avg;
                south[x] = avg;
            }
            stitched++;
        }

        if (_sectors.TryGetValue(new WorldSectorCoord(coord.SectorX, coord.SectorZ - 1), out float[]? north))
        {
            int lastRow = last * res;
            for (var x = 0; x < res; x++)
            {
                float avg = (c[x] + north[lastRow + x]) * 0.5f;
                c[x] = avg;
                north[lastRow + x] = avg;
            }
            stitched++;
        }

        return stitched;
    }

    /// <summary>Samples world-space Y height at <c>(worldX, worldZ)</c>, or <see langword="null"/> if unloaded.</summary>
    public float? SampleWorldHeight(float worldX, float worldZ)
    {
        WorldSectorCoord coord = WorldToSector(worldX, worldZ);
        if (!_sectors.TryGetValue(coord, out float[]? h))
        {
            return null;
        }

        float u = (worldX - (coord.SectorX * _sectorSize)) / _sectorSize;
        float v = (worldZ - (coord.SectorZ * _sectorSize)) / _sectorSize;
        int last = _resolution - 1;
        float gx = TerrainMath.Clamp01(u) * last;
        float gz = TerrainMath.Clamp01(v) * last;
        int x0 = (int)MathF.Floor(gx);
        int z0 = (int)MathF.Floor(gz);
        int x1 = Math.Min(last, x0 + 1);
        int z1 = Math.Min(last, z0 + 1);
        float tx = gx - x0;
        float tz = gz - z0;

        float top = (h[(z0 * _resolution) + x0] * (1f - tx)) + (h[(z0 * _resolution) + x1] * tx);
        float bot = (h[(z1 * _resolution) + x0] * (1f - tx)) + (h[(z1 * _resolution) + x1] * tx);
        return ((top * (1f - tz)) + (bot * tz)) * _maxHeight;
    }

    /// <summary>Computes nearest-first load and farthest-first evict lists around <c>(worldX, worldZ)</c>.</summary>
    public WorldSectorStreamingPlan PlanStreaming(float worldX, float worldZ)
    {
        WorldSectorCoord center = WorldToSector(worldX, worldZ);
        var desired = new HashSet<WorldSectorCoord>();
        var missing = new List<(WorldSectorCoord Coord, int DistSq)>();

        for (var dz = -_viewRadius; dz <= _viewRadius; dz++)
        {
            for (var dx = -_viewRadius; dx <= _viewRadius; dx++)
            {
                var coord = new WorldSectorCoord(center.SectorX + dx, center.SectorZ + dz);
                desired.Add(coord);
                if (!_sectors.ContainsKey(coord))
                {
                    missing.Add((coord, (dx * dx) + (dz * dz)));
                }
            }
        }

        missing.Sort(static (a, b) => a.DistSq.CompareTo(b.DistSq));
        var toLoad = new List<WorldSectorCoord>(Math.Min(_maxLoads, missing.Count));
        for (var i = 0; i < Math.Min(_maxLoads, missing.Count); i++)
        {
            toLoad.Add(missing[i].Coord);
        }

        var evict = new List<(WorldSectorCoord Coord, int DistSq)>();
        foreach (WorldSectorCoord loaded in _sectors.Keys)
        {
            if (!desired.Contains(loaded))
            {
                int dx = loaded.SectorX - center.SectorX;
                int dz = loaded.SectorZ - center.SectorZ;
                evict.Add((loaded, (dx * dx) + (dz * dz)));
            }
        }

        evict.Sort(static (a, b) => b.DistSq.CompareTo(a.DistSq));
        var toEvict = new List<WorldSectorCoord>(Math.Min(_maxEvicts, evict.Count));
        for (var i = 0; i < Math.Min(_maxEvicts, evict.Count); i++)
        {
            toEvict.Add(evict[i].Coord);
        }

        return new WorldSectorStreamingPlan
        {
            ToLoad = toLoad,
            ToEvict = toEvict,
            LoadedCount = _sectors.Count,
        };
    }
}
