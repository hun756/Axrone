namespace Axrone.Terrain;

/// <summary>Adaptive LOD level for a <see cref="TerrainLodGrid"/> tile (<c>0</c> finest, <c>2</c> coarsest).</summary>
public enum TerrainLodLevel
{
    /// <summary>Full resolution (stride 1).</summary>
    Lod0 = 0,

    /// <summary>Half resolution (stride 2).</summary>
    Lod1 = 1,

    /// <summary>Quarter resolution (stride 4).</summary>
    Lod2 = 2,
}

/// <summary>Tight world-space bounds for a terrain LOD tile.</summary>
public readonly record struct TerrainLodTileBounds(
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

/// <summary>Visible tile snapshot returned by <see cref="TerrainLodGrid"/>.</summary>
public sealed class TerrainLodTileData
{
    /// <summary>Gets the tile X coordinate.</summary>
    public int TileX { get; init; }

    /// <summary>Gets the tile Z coordinate.</summary>
    public int TileZ { get; init; }

    /// <summary>Gets the active LOD level.</summary>
    public TerrainLodLevel Lod { get; init; }

    /// <summary>Gets the monotonic geometry version (upload VBO only when changed).</summary>
    public int Version { get; init; }

    /// <summary>Gets the interleaved XYZ positions.</summary>
    public float[] Positions { get; init; } = [];

    /// <summary>Gets the interleaved XYZ normals.</summary>
    public float[] Normals { get; init; } = [];

    /// <summary>Gets the interleaved UV coordinates.</summary>
    public float[] Uvs { get; init; } = [];

    /// <summary>Gets the triangle index array.</summary>
    public uint[] Indices { get; init; } = [];

    /// <summary>Gets the active index count.</summary>
    public int IndexCount { get; init; }

    /// <summary>Gets the tight world-space bounds.</summary>
    public TerrainLodTileBounds Bounds { get; init; }

    /// <summary>Gets the camera distance.</summary>
    public float Distance { get; internal set; }
}

/// <summary>Frame telemetry returned by <see cref="TerrainLodGrid"/>.</summary>
public readonly record struct TerrainLodFrameStats(
    int TotalTiles,
    int VisibleTiles,
    int CulledTiles,
    int RebuiltTiles,
    int Lod0Count,
    int Lod1Count,
    int Lod2Count,
    int DrawnTriangles,
    int FullResolutionTriangles);

/// <summary>
/// Adaptive multi-LOD terrain tile grid matching TypeScript <c>TerrainLodMeshGrid</c>
/// with crack-free neighbor edge stitching, hole-aware tile indices, 6-plane frustum
/// culling, and <c>O(touchedTiles)</c> regional invalidation.
/// </summary>
public sealed class TerrainLodGrid
{
    private readonly TerrainDescriptor _descriptor;
    private readonly int _tileSegments;
    private readonly int _tilesPerSide;
    private readonly float _lod0Distance;
    private readonly float _lod1Distance;
    private readonly TileState[] _tiles;
    private readonly TerrainLodLevel[] _desiredLods;
    private readonly uint[][] _sharedIndices;

    private sealed class TileState
    {
        public int TileX;
        public int TileZ;
        public int OriginCellX;
        public int OriginCellZ;
        public float NominalCenterX;
        public float NominalCenterZ;
        public TerrainLodLevel Lod;
        public int NeighborSig = -1;
        public int Version;
        public bool Dirty = true;
        public TerrainLodTileData? Data;
    }

    /// <summary>Creates an adaptive multi-LOD tile grid for <paramref name="descriptor"/>.</summary>
    public TerrainLodGrid(
        TerrainDescriptor descriptor,
        int tileSegments = 32,
        float? lod0Distance = null,
        float? lod1Distance = null)
    {
        descriptor.Validate();
        int cellsPerSide = descriptor.Resolution - 1;
        if (tileSegments < 4 || tileSegments % 4 != 0 || cellsPerSide % tileSegments != 0)
        {
            throw new TerrainException(
                FormattableString.Invariant($"Invalid tileSegments {tileSegments} for resolution {descriptor.Resolution}."),
                TerrainErrorCode.ValidationFailed);
        }

        _descriptor = descriptor;
        _tileSegments = tileSegments;
        _tilesPerSide = cellsPerSide / tileSegments;
        int count = _tilesPerSide * _tilesPerSide;

        float tileSpan = MathF.Max(descriptor.Width / _tilesPerSide, descriptor.Length / _tilesPerSide);
        _lod0Distance = lod0Distance ?? (tileSpan * 2.1f);
        _lod1Distance = lod1Distance ?? (tileSpan * 4.2f);

        _sharedIndices =
        [
            BuildGridIndices(tileSegments, TerrainLodLevel.Lod0),
            BuildGridIndices(tileSegments, TerrainLodLevel.Lod1),
            BuildGridIndices(tileSegments, TerrainLodLevel.Lod2),
        ];

        _tiles = new TileState[count];
        _desiredLods = new TerrainLodLevel[count];

        float invN = 1f / _tilesPerSide;
        for (var tz = 0; tz < _tilesPerSide; tz++)
        {
            for (var tx = 0; tx < _tilesPerSide; tx++)
            {
                _tiles[(tz * _tilesPerSide) + tx] = new TileState
                {
                    TileX = tx,
                    TileZ = tz,
                    OriginCellX = tx * tileSegments,
                    OriginCellZ = tz * tileSegments,
                    NominalCenterX = (((tx + 0.5f) * invN) - 0.5f) * descriptor.Width,
                    NominalCenterZ = (((tz + 0.5f) * invN) - 0.5f) * descriptor.Length,
                };
            }
        }
    }

    /// <summary>Gets the number of tiles along each axis.</summary>
    public int TilesPerSide => _tilesPerSide;

    /// <summary>Gets the total tile count.</summary>
    public int TotalTiles => _tiles.Length;

    /// <summary>Marks every tile dirty.</summary>
    public void InvalidateAll()
    {
        for (var i = 0; i < _tiles.Length; i++)
        {
            _tiles[i].Dirty = true;
        }
    }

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
                _tiles[(tz * n) + tx].Dirty = true;
                marked++;
            }
        }

        return marked;
    }

    /// <summary>Evaluates adaptive LODs, stitches borders, rebuilds dirty tiles, and frustum-culls.</summary>
    public (List<TerrainLodTileData> VisibleTiles, TerrainLodFrameStats Stats) UpdateForCamera(
        TerrainHeightmap heightmap,
        ReadOnlySpan<byte> holeMask,
        float cameraX,
        float cameraY,
        float cameraZ,
        ReadOnlySpan<TerrainBiomeCullPlane> frustumPlanes = default)
    {
        var visible = new List<TerrainLodTileData>(_tiles.Length);
        TerrainLodFrameStats stats = UpdateForCamera(
            heightmap,
            holeMask,
            cameraX,
            cameraY,
            cameraZ,
            visible,
            frustumPlanes);
        return (visible, stats);
    }

    /// <summary>
    /// Zero-allocation render-loop overload: populates <paramref name="visibleDestination"/>
    /// in place with cached <see cref="TerrainLodTileData"/> references (0 bytes allocated on steady frames).
    /// </summary>
    public TerrainLodFrameStats UpdateForCamera(
        TerrainHeightmap heightmap,
        ReadOnlySpan<byte> holeMask,
        float cameraX,
        float cameraY,
        float cameraZ,
        List<TerrainLodTileData> visibleDestination,
        ReadOnlySpan<TerrainBiomeCullPlane> frustumPlanes = default)
    {
        ArgumentNullException.ThrowIfNull(heightmap);
        ArgumentNullException.ThrowIfNull(visibleDestination);
        if (heightmap.Resolution != _descriptor.Resolution)
        {
            throw new TerrainException(
                "Heightmap resolution does not match TerrainLodGrid descriptor.",
                TerrainErrorCode.HeightmapSizeMismatch);
        }

        visibleDestination.Clear();
        int n = _tilesPerSide;
        int totalCells = _descriptor.Resolution - 1;

        for (var i = 0; i < _tiles.Length; i++)
        {
            TileState tile = _tiles[i];
            float dx = tile.NominalCenterX - cameraX;
            float dz = tile.NominalCenterZ - cameraZ;
            float dist = MathF.Sqrt((dx * dx) + (dz * dz));
            _desiredLods[i] = dist <= _lod0Distance
                ? TerrainLodLevel.Lod0
                : dist <= _lod1Distance
                    ? TerrainLodLevel.Lod1
                    : TerrainLodLevel.Lod2;
        }

        var rebuilt = 0;
        var lod0 = 0;
        var lod1 = 0;
        var lod2 = 0;
        var culled = 0;
        var drawnTris = 0;

        for (var tz = 0; tz < n; tz++)
        {
            for (var tx = 0; tx < n; tx++)
            {
                int idx = (tz * n) + tx;
                TileState tile = _tiles[idx];
                TerrainLodLevel lod = _desiredLods[idx];

                int north = tz > 0 ? (int)_desiredLods[((tz - 1) * n) + tx] : 3;
                int south = tz < n - 1 ? (int)_desiredLods[((tz + 1) * n) + tx] : 3;
                int west = tx > 0 ? (int)_desiredLods[(tz * n) + (tx - 1)] : 3;
                int east = tx < n - 1 ? (int)_desiredLods[(tz * n) + (tx + 1)] : 3;
                int sig = (north << 6) | (south << 4) | (west << 2) | east;

                if (tile.Dirty || tile.Data is null || tile.Lod != lod || tile.NeighborSig != sig)
                {
                    tile.Version++;
                    tile.Lod = lod;
                    tile.NeighborSig = sig;
                    tile.Data = BuildTile(tile, heightmap, holeMask, lod, north, south, west, east, totalCells);
                    tile.Dirty = false;
                    rebuilt++;
                }

                TerrainLodTileData data = tile.Data;
                TerrainLodTileBounds b = data.Bounds;
                var isCulled = false;
                for (var p = 0; p < frustumPlanes.Length; p++)
                {
                    TerrainBiomeCullPlane plane = frustumPlanes[p];
                    if (((plane.Nx * b.CenterX) + (plane.Ny * b.CenterY) + (plane.Nz * b.CenterZ) + plane.D) < -b.Radius)
                    {
                        isCulled = true;
                        break;
                    }
                }

                if (isCulled)
                {
                    culled++;
                    continue;
                }

                if (lod == TerrainLodLevel.Lod0) lod0++;
                else if (lod == TerrainLodLevel.Lod1) lod1++;
                else lod2++;

                drawnTris += data.IndexCount / 3;
                data.Distance = MathF.Sqrt(((b.CenterX - cameraX) * (b.CenterX - cameraX)) + ((b.CenterY - cameraY) * (b.CenterY - cameraY)) + ((b.CenterZ - cameraZ) * (b.CenterZ - cameraZ)));
                visibleDestination.Add(data);
            }
        }

        visibleDestination.Sort(static (a, b) => a.Distance.CompareTo(b.Distance));
        return new TerrainLodFrameStats(
            _tiles.Length,
            visibleDestination.Count,
            culled,
            rebuilt,
            lod0,
            lod1,
            lod2,
            drawnTris,
            totalCells * totalCells * 2);
    }

    private TerrainLodTileData BuildTile(
        TileState tile,
        TerrainHeightmap heightmap,
        ReadOnlySpan<byte> holeMask,
        TerrainLodLevel lod,
        int northLod,
        int southLod,
        int westLod,
        int eastLod,
        int totalCells)
    {
        int stride = 1 << (int)lod;
        int cells = _tileSegments / stride;
        int verts = cells + 1;
        int vertCount = verts * verts;

        int res = _descriptor.Resolution;
        int last = res - 1;
        ReadOnlySpan<float> heights = heightmap.Heights;
        float stepX = _descriptor.Width / last;
        float stepZ = _descriptor.Length / last;

        var positions = new float[vertCount * 3];
        var normals = new float[vertCount * 3];
        var uvs = new float[vertCount * 2];

        float minX = float.PositiveInfinity, minY = float.PositiveInfinity, minZ = float.PositiveInfinity;
        float maxX = float.NegativeInfinity, maxY = float.NegativeInfinity, maxZ = float.NegativeInfinity;

        var outIdx = 0;
        for (var lz = 0; lz <= cells; lz++)
        {
            int gz = Math.Clamp(tile.OriginCellZ + (lz * stride), 0, last);
            float v = gz / (float)last;
            float wz = (v - 0.5f) * _descriptor.Length;
            int nearZ = Math.Max(0, gz - 1);
            int farZ = Math.Min(last, gz + 1);

            for (var lx = 0; lx <= cells; lx++)
            {
                int gx = Math.Clamp(tile.OriginCellX + (lx * stride), 0, last);
                float u = gx / (float)last;
                float wx = (u - 0.5f) * _descriptor.Width;
                float wy = heights[(gz * res) + gx] * _descriptor.MaxHeight;

                int pOff = outIdx * 3;
                positions[pOff] = wx;
                positions[pOff + 1] = wy;
                positions[pOff + 2] = wz;
                uvs[outIdx * 2] = u;
                uvs[(outIdx * 2) + 1] = v;

                int leftX = Math.Max(0, gx - 1);
                int rightX = Math.Min(last, gx + 1);
                float sx = ((heights[(gz * res) + rightX] - heights[(gz * res) + leftX]) * _descriptor.MaxHeight) / (Math.Max(rightX - leftX, 1) * stepX);
                float sz = ((heights[(farZ * res) + gx] - heights[(nearZ * res) + gx]) * _descriptor.MaxHeight) / (Math.Max(farZ - nearZ, 1) * stepZ);
                float inv = 1f / MathF.Sqrt((sx * sx) + 1f + (sz * sz));
                normals[pOff] = -sx * inv;
                normals[pOff + 1] = inv;
                normals[pOff + 2] = -sz * inv;

                if (wx < minX) minX = wx;
                if (wx > maxX) maxX = wx;
                if (wy < minY) minY = wy;
                if (wy > maxY) maxY = wy;
                if (wz < minZ) minZ = wz;
                if (wz > maxZ) maxZ = wz;
                outIdx++;
            }
        }

        // Crack-free edge stitching against coarser neighbors
        int curLod = (int)lod;
        if (northLod < 3 && northLod > curLod) StitchEdge(positions, normals, cells, 1 << (northLod - curLod), static (i, _) => i);
        if (southLod < 3 && southLod > curLod) StitchEdge(positions, normals, cells, 1 << (southLod - curLod), (i, vSide) => (cells * vSide) + i, verts);
        if (westLod < 3 && westLod > curLod) StitchEdge(positions, normals, cells, 1 << (westLod - curLod), static (i, vSide) => i * vSide, verts);
        if (eastLod < 3 && eastLod > curLod) StitchEdge(positions, normals, cells, 1 << (eastLod - curLod), (i, vSide) => (i * vSide) + cells, verts);

        uint[] indices = _sharedIndices[curLod];
        int indexCount = indices.Length;
        if (holeMask.Length == totalCells * totalCells)
        {
            (indices, indexCount) = BuildHoleAwareIndices(tile.OriginCellX, tile.OriginCellZ, stride, cells, verts, holeMask, totalCells, indices);
        }

        var bounds = new TerrainLodTileBounds(
            minX, minY, minZ, maxX, maxY, maxZ,
            (minX + maxX) * 0.5f, (minY + maxY) * 0.5f, (minZ + maxZ) * 0.5f,
            MathF.Sqrt(((maxX - minX) * (maxX - minX)) + ((maxY - minY) * (maxY - minY)) + ((maxZ - minZ) * (maxZ - minZ))) * 0.5f);

        return new TerrainLodTileData
        {
            TileX = tile.TileX,
            TileZ = tile.TileZ,
            Lod = lod,
            Version = tile.Version,
            Positions = positions,
            Normals = normals,
            Uvs = uvs,
            Indices = indices,
            IndexCount = indexCount,
            Bounds = bounds,
        };
    }

    private static void StitchEdge(float[] pos, float[] norm, int cells, int ratio, Func<int, int, int> indexAt, int vertsPerSide = 0)
    {
        if (ratio <= 1) return;
        for (var i = 0; i < cells; i += ratio)
        {
            int next = Math.Min(cells, i + ratio);
            int a = indexAt(i, vertsPerSide) * 3;
            int b = indexAt(next, vertsPerSide) * 3;
            for (var k = i + 1; k < next; k++)
            {
                float t = (k - i) / (float)(next - i);
                int dst = indexAt(k, vertsPerSide) * 3;
                pos[dst + 1] = pos[a + 1] + ((pos[b + 1] - pos[a + 1]) * t);
                float nx = norm[a] + ((norm[b] - norm[a]) * t);
                float ny = norm[a + 1] + ((norm[b + 1] - norm[a + 1]) * t);
                float nz = norm[a + 2] + ((norm[b + 2] - norm[a + 2]) * t);
                float inv = 1f / MathF.Max(MathF.Sqrt((nx * nx) + (ny * ny) + (nz * nz)), 1e-6f);
                norm[dst] = nx * inv;
                norm[dst + 1] = ny * inv;
                norm[dst + 2] = nz * inv;
            }
        }
    }

    private static (uint[] Indices, int Count) BuildHoleAwareIndices(
        int originX,
        int originZ,
        int stride,
        int cells,
        int verts,
        ReadOnlySpan<byte> holes,
        int totalCells,
        uint[] shared)
    {
        var anyHole = false;
        int span = cells * stride;
        for (var dz = 0; dz < span && !anyHole; dz++)
        {
            int row = ((originZ + dz) * totalCells) + originX;
            for (var dx = 0; dx < span; dx++)
            {
                if (holes[row + dx] != 0)
                {
                    anyHole = true;
                    break;
                }
            }
        }

        if (!anyHole) return (shared, shared.Length);

        var outIdx = new uint[cells * cells * 6];
        var off = 0;
        for (var z = 0; z < cells; z++)
        {
            for (var x = 0; x < cells; x++)
            {
                var cellHole = false;
                int bz = originZ + (z * stride);
                int bx = originX + (x * stride);
                for (var sz = 0; sz < stride && !cellHole; sz++)
                {
                    int row = ((bz + sz) * totalCells) + bx;
                    for (var sx = 0; sx < stride; sx++)
                    {
                        if (holes[row + sx] != 0)
                        {
                            cellHole = true;
                            break;
                        }
                    }
                }

                if (cellHole) continue;
                uint tl = (uint)((z * verts) + x);
                uint tr = tl + 1;
                uint bl = tl + (uint)verts;
                uint br = bl + 1;
                outIdx[off++] = tl;
                outIdx[off++] = bl;
                outIdx[off++] = tr;
                outIdx[off++] = tr;
                outIdx[off++] = bl;
                outIdx[off++] = br;
            }
        }

        return (outIdx, off);
    }

    private static uint[] BuildGridIndices(int tileSegments, TerrainLodLevel lod)
    {
        int stride = 1 << (int)lod;
        int cells = tileSegments / stride;
        int verts = cells + 1;
        var indices = new uint[cells * cells * 6];
        var off = 0;
        for (var z = 0; z < cells; z++)
        {
            for (var x = 0; x < cells; x++)
            {
                uint tl = (uint)((z * verts) + x);
                uint tr = tl + 1;
                uint bl = tl + (uint)verts;
                uint br = bl + 1;
                indices[off++] = tl;
                indices[off++] = bl;
                indices[off++] = tr;
                indices[off++] = tr;
                indices[off++] = bl;
                indices[off++] = br;
            }
        }

        return indices;
    }
}
