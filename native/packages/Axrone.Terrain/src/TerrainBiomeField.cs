using Axrone.Numeric;

namespace Axrone.Terrain;

/// <summary>Tight world-space bounds for one <see cref="TerrainBiomeField"/> spatial tile.</summary>
public readonly record struct TerrainBiomeTileBounds(
    float MinX,
    float MinY,
    float MinZ,
    float MaxX,
    float MaxY,
    float MaxZ,
    float CenterX,
    float CenterY,
    float CenterZ,
    float Radius);

/// <summary>Immutable spatial foliage tile managed by <see cref="TerrainBiomeField"/>.</summary>
public sealed class TerrainBiomeTile
{
    /// <summary>Gets the tile X coordinate.</summary>
    public int TileX { get; init; }

    /// <summary>Gets the tile Z coordinate.</summary>
    public int TileZ { get; init; }

    /// <summary>Gets the tight world-space bounding box and sphere.</summary>
    public TerrainBiomeTileBounds Bounds { get; init; }

    /// <summary>Gets the deterministic foliage instances inside this tile.</summary>
    public TerrainFoliageInstance[] Instances { get; init; } = [];
}

/// <summary>Frustum half-space plane (<c>Nx*x + Ny*y + Nz*z + D &gt;= -radius</c> is visible).</summary>
public readonly record struct TerrainBiomeCullPlane(float Nx, float Ny, float Nz, float D);

/// <summary>Result entry from <see cref="TerrainBiomeField.QueryVisibleBatches"/>.</summary>
public readonly record struct TerrainBiomeVisibleBatch(
    TerrainBiomeTile Tile,
    int DrawInstanceCount,
    float Distance);

/// <summary>
/// Tile-hashed deterministic biome &amp; foliage field matching the TypeScript
/// <c>TerrainBiomeField</c> contract. Each tile hashes its own PRNG seed from
/// <c>(seed, tileX, tileZ)</c> so regional edits rebuild only overlapping tiles
/// in <c>O(touchedTiles)</c> time with full NativeAOT safety.
/// </summary>
public sealed class TerrainBiomeField
{
    private readonly TerrainDescriptor _descriptor;
    private readonly int _tilesPerSide;
    private readonly int _maxInstances;
    private readonly TerrainBiomeTile?[] _tiles;
    private readonly bool[] _dirty;
    private TerrainFoliageLayer _layer;
    private int _seed;

    /// <summary>Creates a tile-hashed spatial biome field.</summary>
    public TerrainBiomeField(
        TerrainDescriptor descriptor,
        TerrainFoliageLayer layer,
        int seed,
        int tilesPerSide = 8,
        int maxInstances = TerrainLimits.MaxFoliageInstances)
    {
        descriptor.Validate();
        TerrainValidation.ValidateFoliageLayers([layer]);
        if (tilesPerSide is not (4 or 8 or 16))
        {
            throw new TerrainException(
                FormattableString.Invariant($"Invalid tilesPerSide: {tilesPerSide}. Expected 4, 8, or 16."),
                TerrainErrorCode.ValidationFailed);
        }

        if (maxInstances <= 0)
        {
            throw new TerrainException(
                FormattableString.Invariant($"Invalid maxInstances: {maxInstances}."),
                TerrainErrorCode.ValidationFailed);
        }

        _descriptor = descriptor;
        _layer = layer;
        _seed = seed;
        _tilesPerSide = tilesPerSide;
        _maxInstances = maxInstances;
        int count = tilesPerSide * tilesPerSide;
        _tiles = new TerrainBiomeTile?[count];
        _dirty = new bool[count];
        Array.Fill(_dirty, true);
    }

    /// <summary>Gets the number of tiles along each axis.</summary>
    public int TilesPerSide => _tilesPerSide;

    /// <summary>Gets the total active instance count across all tiles.</summary>
    public int TotalInstances { get; private set; }

    /// <summary>Marks every tile dirty.</summary>
    public void InvalidateAll() => Array.Fill(_dirty, true);

    /// <summary>Marks only tiles overlapping terrain-local circle <c>(localX, localZ, radius)</c> dirty.</summary>
    public int InvalidateRegion(float localX, float localZ, float radius)
    {
        float haloX = (2f * _descriptor.Width) / Math.Max(_descriptor.Resolution - 1, 1);
        float haloZ = (2f * _descriptor.Length) / Math.Max(_descriptor.Resolution - 1, 1);
        float rx = MathF.Max(0f, radius) + haloX;
        float rz = MathF.Max(0f, radius) + haloZ;

        float uMin = TerrainMath.Clamp01(((localX - rx) / _descriptor.Width) + 0.5f);
        float uMax = TerrainMath.Clamp01(((localX + rx) / _descriptor.Width) + 0.5f);
        float vMin = TerrainMath.Clamp01(((localZ - rz) / _descriptor.Length) + 0.5f);
        float vMax = TerrainMath.Clamp01(((localZ + rz) / _descriptor.Length) + 0.5f);

        int n = _tilesPerSide;
        int tx0 = Math.Clamp((int)MathF.Floor(uMin * n), 0, n - 1);
        int tx1 = Math.Clamp((int)MathF.Floor(uMax * n), 0, n - 1);
        int tz0 = Math.Clamp((int)MathF.Floor(vMin * n), 0, n - 1);
        int tz1 = Math.Clamp((int)MathF.Floor(vMax * n), 0, n - 1);

        var marked = 0;
        for (var tz = tz0; tz <= tz1; tz++)
        {
            for (var tx = tx0; tx <= tx1; tx++)
            {
                _dirty[(tz * n) + tx] = true;
                marked++;
            }
        }

        return marked;
    }

    /// <summary>Rebuilds only dirty tiles and returns the number of tiles rebuilt.</summary>
    public int Sync(TerrainHeightmap heightmap, ReadOnlySpan<byte> density, int densityResolution)
    {
        ArgumentNullException.ThrowIfNull(heightmap);
        TerrainLimits.AssertSplatResolution(densityResolution);
        if (heightmap.Resolution != _descriptor.Resolution)
        {
            throw new TerrainException(
                "Heightmap resolution does not match biome field descriptor.",
                TerrainErrorCode.HeightmapSizeMismatch);
        }

        int expectedLen = densityResolution * densityResolution;
        if (density.Length != expectedLen)
        {
            throw new TerrainException(
                "Density buffer length does not match densityResolution.",
                TerrainErrorCode.SplatSizeMismatch);
        }

        int tileCount = _tilesPerSide * _tilesPerSide;
        int perTileBudget = Math.Max(1, _maxInstances / tileCount);
        int totalCandidates = Math.Min(
            (int)MathF.Ceiling(expectedLen * TerrainLimits.FoliageCandidatesPerTexel),
            _maxInstances * 4);
        int candidatesPerTile = Math.Max(1, (totalCandidates + tileCount - 1) / tileCount);

        var rebuilt = 0;
        var total = 0;
        for (var tz = 0; tz < _tilesPerSide; tz++)
        {
            for (var tx = 0; tx < _tilesPerSide; tx++)
            {
                int idx = (tz * _tilesPerSide) + tx;
                if (_dirty[idx])
                {
                    _tiles[idx] = RebuildTile(tx, tz, heightmap, density, densityResolution, candidatesPerTile, perTileBudget);
                    _dirty[idx] = false;
                    rebuilt++;
                }

                if (_tiles[idx] is { } tile)
                {
                    total += tile.Instances.Length;
                }
            }
        }

        TotalInstances = total;
        return rebuilt;
    }

    /// <summary>Performs distance + optional 6-plane frustum culling and continuous LOD thinning.</summary>
    public List<TerrainBiomeVisibleBatch> QueryVisibleBatches(
        float cameraX,
        float cameraY,
        float cameraZ,
        float maxDrawDistance,
        float? lodFalloffStart = null,
        float minLodRatio = 0.15f,
        ReadOnlySpan<TerrainBiomeCullPlane> frustumPlanes = default)
    {
        float maxDist = MathF.Max(0f, maxDrawDistance);
        float lodStart = Math.Clamp(lodFalloffStart ?? (maxDist * 0.5f), 0f, maxDist);
        float minRatio = TerrainMath.Clamp01(minLodRatio);
        var result = new List<TerrainBiomeVisibleBatch>();

        for (var i = 0; i < _tiles.Length; i++)
        {
            if (_tiles[i] is not { Instances.Length: > 0 } tile)
            {
                continue;
            }

            TerrainBiomeTileBounds b = tile.Bounds;
            float dx = b.CenterX - cameraX;
            float dy = b.CenterY - cameraY;
            float dz = b.CenterZ - cameraZ;
            float dist = MathF.Max(0f, MathF.Sqrt((dx * dx) + (dy * dy) + (dz * dz)) - b.Radius);
            if (dist > maxDist)
            {
                continue;
            }

            var culled = false;
            for (var p = 0; p < frustumPlanes.Length; p++)
            {
                TerrainBiomeCullPlane plane = frustumPlanes[p];
                if (((plane.Nx * b.CenterX) + (plane.Ny * b.CenterY) + (plane.Nz * b.CenterZ) + plane.D) < -b.Radius)
                {
                    culled = true;
                    break;
                }
            }

            if (culled)
            {
                continue;
            }

            float ratio = 1f;
            if (dist > lodStart && maxDist > lodStart)
            {
                float t = (dist - lodStart) / (maxDist - lodStart);
                ratio = 1f - (t * (1f - minRatio));
            }

            int total = tile.Instances.Length;
            int drawCount = Math.Clamp((int)MathF.Round(total * ratio), 1, total);
            result.Add(new TerrainBiomeVisibleBatch(tile, drawCount, dist));
        }

        result.Sort(static (a, b) => a.Distance.CompareTo(b.Distance));
        return result;
    }

    private TerrainBiomeTile RebuildTile(
        int tileX,
        int tileZ,
        TerrainHeightmap heightmap,
        ReadOnlySpan<byte> density,
        int densityResolution,
        int candidatesPerTile,
        int perTileBudget)
    {
        float invN = 1f / _tilesPerSide;
        float u0 = tileX * invN;
        float v0 = tileZ * invN;
        var list = new List<TerrainFoliageInstance>();

        float minX = float.PositiveInfinity, minY = float.PositiveInfinity, minZ = float.PositiveInfinity;
        float maxX = float.NegativeInfinity, maxY = float.NegativeInfinity, maxZ = float.NegativeInfinity;

        if (_layer.Density > 0f)
        {
            uint rng = HashTileSeed(_seed, tileX, tileZ);
            bool needsSurface = _layer.MaxSlopeDeg < 90f || _layer.AlignToNormal;

            for (var c = 0; c < candidatesPerTile; c++)
            {
                float u = u0 + (NextFloat01(ref rng) * invN);
                float v = v0 + (NextFloat01(ref rng) * invN);
                float acceptance = NextFloat01(ref rng);
                float rotationY = NextFloat01(ref rng) * MathF.Tau;
                float scaleT = NextFloat01(ref rng);

                float localDensity = SampleDensity(density, densityResolution, u, v) * _layer.Density;
                if (localDensity <= 0f || acceptance > localDensity)
                {
                    continue;
                }

                float nx = 0f, ny = 1f, nz = 0f;
                if (needsSurface)
                {
                    (nx, ny, nz, float slopeDeg) = SampleSurfaceNormal(heightmap, _descriptor, u, v);
                    if (_layer.MaxSlopeDeg < 90f && slopeDeg > _layer.MaxSlopeDeg)
                    {
                        continue;
                    }
                }

                float x = (u - 0.5f) * _descriptor.Width;
                float y = heightmap.SampleHeight(u, v) * _descriptor.MaxHeight;
                float z = (v - 0.5f) * _descriptor.Length;
                float scale = _layer.MinScale + ((_layer.MaxScale - _layer.MinScale) * scaleT);

                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y + scale > maxY) maxY = y + scale;
                if (z < minZ) minZ = z;
                if (z > maxZ) maxZ = z;

                list.Add(new TerrainFoliageInstance(x, y, z, rotationY, scale, new Vec3(nx, ny, nz)));
                if (list.Count >= perTileBudget)
                {
                    break;
                }
            }
        }

        TerrainBiomeTileBounds bounds = list.Count > 0
            ? new TerrainBiomeTileBounds(
                minX, minY, minZ, maxX, maxY, maxZ,
                (minX + maxX) * 0.5f, (minY + maxY) * 0.5f, (minZ + maxZ) * 0.5f,
                MathF.Sqrt(((maxX - minX) * (maxX - minX)) + ((maxY - minY) * (maxY - minY)) + ((maxZ - minZ) * (maxZ - minZ))) * 0.5f)
            : new TerrainBiomeTileBounds(
                (u0 - 0.5f) * _descriptor.Width, 0f, (v0 - 0.5f) * _descriptor.Length,
                (u0 + invN - 0.5f) * _descriptor.Width, 0f, (v0 + invN - 0.5f) * _descriptor.Length,
                (u0 + (invN * 0.5f) - 0.5f) * _descriptor.Width, 0f, (v0 + (invN * 0.5f) - 0.5f) * _descriptor.Length,
                0f);

        return new TerrainBiomeTile
        {
            TileX = tileX,
            TileZ = tileZ,
            Bounds = bounds,
            Instances = [.. list],
        };
    }

    private static float SampleDensity(ReadOnlySpan<byte> density, int resolution, float u, float v)
    {
        float gx = TerrainMath.Clamp01(u) * (resolution - 1);
        float gz = TerrainMath.Clamp01(v) * (resolution - 1);
        int x0 = (int)MathF.Floor(gx);
        int z0 = (int)MathF.Floor(gz);
        int x1 = Math.Min(x0 + 1, resolution - 1);
        int z1 = Math.Min(z0 + 1, resolution - 1);
        float tx = gx - x0;
        float tz = gz - z0;
        float top = density[(z0 * resolution) + x0] + ((density[(z0 * resolution) + x1] - density[(z0 * resolution) + x0]) * tx);
        float bot = density[(z1 * resolution) + x0] + ((density[(z1 * resolution) + x1] - density[(z1 * resolution) + x0]) * tx);
        return (top + ((bot - top) * tz)) / 255f;
    }

    private static (float Nx, float Ny, float Nz, float SlopeDeg) SampleSurfaceNormal(
        TerrainHeightmap heightmap,
        TerrainDescriptor descriptor,
        float u,
        float v)
    {
        float step = 1f / (heightmap.Resolution - 1);
        float left = heightmap.SampleHeight(u - step, v);
        float right = heightmap.SampleHeight(u + step, v);
        float near = heightmap.SampleHeight(u, v - step);
        float far = heightmap.SampleHeight(u, v + step);

        float slopeX = ((right - left) * descriptor.MaxHeight) / (2f * step * descriptor.Width);
        float slopeZ = ((far - near) * descriptor.MaxHeight) / (2f * step * descriptor.Length);
        float gradSq = (slopeX * slopeX) + (slopeZ * slopeZ);
        float invLen = 1f / MathF.Sqrt(gradSq + 1f);
        return (-slopeX * invLen, invLen, -slopeZ * invLen, MathF.Atan(MathF.Sqrt(gradSq)) * (180f / MathF.PI));
    }

    private static uint HashTileSeed(int seed, int tileX, int tileZ)
    {
        unchecked
        {
            uint h = (uint)seed ^ ((uint)(tileX + unchecked((int)0x9e3779b9)) * 0x85ebca6bu);
            h = (h ^ (h >> 13)) * 0xc2b2ae35u;
            h ^= (uint)(tileZ + 0x7f4a7c15) * 0x27d4eb2du;
            h = (h ^ (h >> 15)) * 0x1b873593u;
            return h ^ (h >> 16);
        }
    }

    private static float NextFloat01(ref uint state)
    {
        unchecked
        {
            state += 0x6d2b79f5u;
            uint t = (state ^ (state >> 15)) * (1u | state);
            t = (t + ((t ^ (t >> 7)) * (61u | t))) ^ t;
            return (t ^ (t >> 14)) / 4294967296f;
        }
    }
}
