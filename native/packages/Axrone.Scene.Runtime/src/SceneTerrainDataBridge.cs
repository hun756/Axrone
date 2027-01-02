namespace Axrone.Scene.Runtime;

using Axrone.Terrain;

/// <summary>
/// Wraps a resolved <see cref="TerrainDataDocument"/> heightmap as an
/// <see cref="ITerrainSurface"/> so authored <c>.terrain.json</c> and <c>.wfz</c>
/// assets plug directly into <see cref="TerrainChunkEngine"/> and
/// <see cref="SceneTerrainRuntime"/>.
/// </summary>
public sealed class TerrainDataSurface : ITerrainSurface
{
    private readonly TerrainHeightmap _heightmap;
    private readonly TerrainDescriptor _descriptor;

    /// <summary>Creates a surface sampler over a heightmap and descriptor.</summary>
    public TerrainDataSurface(TerrainHeightmap heightmap, TerrainDescriptor descriptor)
    {
        ArgumentNullException.ThrowIfNull(heightmap);
        descriptor.Validate();
        _heightmap = heightmap;
        _descriptor = descriptor;
    }

    /// <summary>Gets the backing heightmap.</summary>
    public TerrainHeightmap Heightmap => _heightmap;

    /// <summary>Gets the terrain descriptor.</summary>
    public TerrainDescriptor Descriptor => _descriptor;

    /// <inheritdoc/>
    public float SampleHeight(float worldX, float worldZ)
    {
        float u = (worldX / _descriptor.Width) + 0.5f;
        float v = (worldZ / _descriptor.Length) + 0.5f;
        return _heightmap.SampleHeight(u, v);
    }

    /// <inheritdoc/>
    public void SampleRow(float startX, float worldZ, float stepX, Span<float> destination)
    {
        float v = (worldZ / _descriptor.Length) + 0.5f;
        for (var i = 0; i < destination.Length; i++)
        {
            float worldX = startX + (i * stepX);
            float u = (worldX / _descriptor.Width) + 0.5f;
            destination[i] = _heightmap.SampleHeight(u, v);
        }
    }
}

/// <summary>Factory helpers connecting <see cref="TerrainDataDocument"/> assets to <see cref="SceneTerrainRuntime"/>.</summary>
public static class SceneTerrainDataBridge
{
    /// <summary>
    /// Creates a <see cref="TerrainChunkEngine"/> backed by an authored
    /// <see cref="TerrainDataDocument"/> (`.terrain.json`).
    /// </summary>
    public static TerrainChunkEngine CreateEngine(
        TerrainDataDocument document,
        int poolCapacity = 64)
    {
        ArgumentNullException.ThrowIfNull(document);
        TerrainHeightmap heightmap = document.ResolveHeightmap();
        TerrainDescriptor descriptor = document.Descriptor;
        float cellSize = descriptor.Width / Math.Max(descriptor.Resolution - 1, 1);

        return new TerrainChunkEngine(new TerrainChunkEngineOptions
        {
            Surface = new TerrainDataSurface(heightmap, descriptor),
            CellSize = cellSize,
            MaxHeight = descriptor.MaxHeight,
            PoolCapacity = poolCapacity,
        });
    }
}
