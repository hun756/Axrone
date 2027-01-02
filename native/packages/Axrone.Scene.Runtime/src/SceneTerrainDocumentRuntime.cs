namespace Axrone.Scene.Runtime;

/// <summary>
/// High-level authoring runtime that turns a validated <see cref="TerrainDataDocument"/>
/// into a scene-bound terrain: resolves the source heightmap, builds the chunk engine,
/// creates the four-layer splat material and binds chunks through <see cref="SceneTerrainRuntime"/>.
/// </summary>
public sealed class SceneTerrainDocumentRuntime : IDisposable
{
    private readonly TerrainChunkEngine _engine;
    private readonly SceneTerrainRuntime _runtime;
    private readonly SceneAssetId<MaterialAssetTag> _materialId;
    private readonly SceneAssetId<MaterialAssetTag>[] _foliageMaterialIds;
    private bool _disposed;

    /// <summary>Creates a scene terrain runtime from an authored terrain document.</summary>
    /// <param name="world">Scene world that receives chunk entities.</param>
    /// <param name="assets">Asset catalog for meshes, shaders, textures and materials.</param>
    /// <param name="document">Validated terrain data document to instantiate.</param>
    /// <param name="options">Optional terrain presentation options.</param>
    /// <param name="poolCapacity">Chunk pool capacity for the underlying engine.</param>
    /// <param name="physics">Optional physics bridge for per-chunk heightfields.</param>
    public SceneTerrainDocumentRuntime(
        SceneWorld world,
        SceneAssetRegistry assets,
        TerrainDataDocument document,
        SceneTerrainRuntimeOptions? options = null,
        int poolCapacity = 64,
        ScenePhysicsBridge3D? physics = null)
    {
        ArgumentNullException.ThrowIfNull(world);
        ArgumentNullException.ThrowIfNull(assets);
        ArgumentNullException.ThrowIfNull(document);
        document.Validate();

        _engine = CreateEngine(document, poolCapacity);
        try
        {
            byte[] splat = ResolveSplat(document);
            _materialId = SceneTerrainSplatMaterialFactory.Ensure(
                assets,
                document.Layers,
                splat,
                document.SplatResolution);

            _foliageMaterialIds = new SceneAssetId<MaterialAssetTag>[document.FoliageLayers.Length];
            for (var index = 0; index < document.FoliageLayers.Length; index++)
            {
                _foliageMaterialIds[index] = SceneTerrainFoliageMaterialFactory.Ensure(
                    assets,
                    document.FoliageLayers[index],
                    index,
                    document.FoliageWindStrength);
            }

            var resolvedOptions = new SceneTerrainRuntimeOptions
            {
                TerrainId = options?.TerrainId ?? 1,
                MaterialId = _materialId,
                PassId = options?.PassId ?? SceneRenderPassIds.Main,
                AttachPhysics = options?.AttachPhysics ?? true,
            };
            _runtime = new SceneTerrainRuntime(world, assets, _engine, resolvedOptions, physics);
        }
        catch
        {
            _engine.Dispose();
            throw;
        }
    }

    /// <summary>Gets the underlying chunk engine.</summary>
    public TerrainChunkEngine Engine => _engine;

    /// <summary>Gets the scene-bound terrain runtime.</summary>
    public SceneTerrainRuntime Runtime => _runtime;

    /// <summary>Gets the splat material created for this terrain.</summary>
    public SceneAssetId<MaterialAssetTag> MaterialId => _materialId;

    /// <summary>Gets the per-layer foliage material ids created for this terrain.</summary>
    public IReadOnlyList<SceneAssetId<MaterialAssetTag>> FoliageMaterialIds => _foliageMaterialIds;

    /// <summary>Gets the number of scene-bound chunks.</summary>
    public int ChunkCount => _runtime.ChunkCount;

    /// <summary>Commits a terrain chunk at LOD zero.</summary>
    /// <param name="coord">Chunk coordinate.</param>
    /// <returns><see langword="true"/> when the chunk was bound.</returns>
    public bool CommitChunk(TerrainChunkCoord coord) => _runtime.CommitChunk(coord);

    /// <summary>Commits a terrain chunk at an explicit LOD level.</summary>
    /// <param name="coord">Chunk coordinate.</param>
    /// <param name="lodLevel">Mesh LOD level in <c>[0, 2]</c>.</param>
    /// <returns><see langword="true"/> when the chunk was bound.</returns>
    public bool CommitChunk(TerrainChunkCoord coord, int lodLevel) => _runtime.CommitChunk(coord, lodLevel);

    /// <summary>Removes a scene-bound chunk and releases its resources.</summary>
    /// <param name="coord">Chunk coordinate.</param>
    /// <returns><see langword="true"/> when the chunk was bound.</returns>
    public bool DecommitChunk(TerrainChunkCoord coord) => _runtime.DecommitChunk(coord);

    /// <summary>Rebuilds a bound chunk's mesh at a new LOD.</summary>
    /// <param name="coord">Chunk coordinate.</param>
    /// <param name="lodLevel">New LOD level in <c>[0, 2]</c>.</param>
    /// <returns><see langword="true"/> when the chunk was bound and rebuilt.</returns>
    public bool RebuildChunk(TerrainChunkCoord coord, int lodLevel) => _runtime.RebuildChunk(coord, lodLevel);

    /// <summary>Reads the scene handle for a bound chunk.</summary>
    /// <param name="coord">Chunk coordinate.</param>
    /// <param name="handle">Receives the entity, physics attachment and LOD.</param>
    /// <returns><see langword="true"/> when the chunk is bound.</returns>
    public bool TryGetChunk(TerrainChunkCoord coord, out SceneTerrainChunkHandle handle) =>
        _runtime.TryGetChunk(coord, out handle);

    /// <inheritdoc/>
    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;
        _runtime.Dispose();
        _engine.Dispose();
    }

    private static TerrainChunkEngine CreateEngine(TerrainDataDocument document, int poolCapacity) =>
        SceneTerrainDataBridge.CreateEngine(document, poolCapacity);

    private static byte[] ResolveSplat(TerrainDataDocument document)
    {
        int resolution = document.SplatResolution;
        if (!string.IsNullOrEmpty(document.SplatData))
        {
            return TerrainSplatCodec.Decode(document.SplatData, resolution);
        }

        var splat = new byte[resolution * resolution * 4];
        for (var offset = 0; offset < splat.Length; offset += 4)
        {
            splat[offset] = TerrainSplatMath.WeightTotal;
        }

        return splat;
    }
}
