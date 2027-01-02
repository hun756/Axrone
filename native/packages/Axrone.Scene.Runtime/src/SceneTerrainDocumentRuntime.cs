namespace Axrone.Scene.Runtime;

/// <summary>
/// High-level authoring runtime that turns a validated <see cref="TerrainDataDocument"/>
/// into a scene-bound terrain: resolves the source heightmap, builds the chunk engine,
/// creates splat and per-layer foliage materials, binds chunks through
/// <see cref="SceneTerrainRuntime"/> and scatters authored foliage into scene entities.
/// </summary>
public sealed class SceneTerrainDocumentRuntime : IDisposable
{
    private readonly SceneWorld _world;
    private readonly SceneAssetRegistry _assets;
    private readonly TerrainChunkEngine _engine;
    private readonly SceneTerrainRuntime _runtime;
    private readonly SceneAssetId<MaterialAssetTag> _materialId;
    private readonly SceneAssetId<MaterialAssetTag>[] _foliageMaterialIds;
    private readonly TerrainFoliageLayer[] _foliageLayers;
    private readonly byte[][] _foliageDensity;
    private readonly int _foliageDensityResolution;
    private readonly ulong _foliageSeed;
    private readonly uint _terrainId;
    private readonly SceneAssetId<RenderPassAssetTag> _passId;
    private readonly Dictionary<TerrainChunkCoord, List<FoliageBinding>> _foliage = [];
    private bool _disposed;

    /// <summary>Creates a scene terrain runtime from an authored terrain document.</summary>
    /// <param name="world">Scene world that receives chunk and foliage entities.</param>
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

        _world = world;
        _assets = assets;
        _terrainId = options?.TerrainId ?? 1;
        _passId = options?.PassId ?? SceneRenderPassIds.Main;
        _foliageLayers = document.FoliageLayers;
        _foliageSeed = (ulong)(uint)document.FoliageSeed;
        _foliageDensityResolution = document.SplatResolution;
        _foliageDensity = DecodeFoliageDensity(document);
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
                TerrainId = _terrainId,
                MaterialId = _materialId,
                PassId = _passId,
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

    /// <summary>Gets the number of live foliage entities spawned for resident chunks.</summary>
    public int FoliageEntityCount
    {
        get
        {
            var count = 0;
            foreach (List<FoliageBinding> bindings in _foliage.Values)
            {
                count += bindings.Count;
            }

            return count;
        }
    }

    /// <summary>Commits a terrain chunk at LOD zero.</summary>
    /// <param name="coord">Chunk coordinate.</param>
    /// <returns><see langword="true"/> when the chunk was bound.</returns>
    public bool CommitChunk(TerrainChunkCoord coord) => CommitChunk(coord, 0);

    /// <summary>Commits a terrain chunk at an explicit LOD level.</summary>
    /// <param name="coord">Chunk coordinate.</param>
    /// <param name="lodLevel">Mesh LOD level in <c>[0, 2]</c>.</param>
    /// <returns><see langword="true"/> when the chunk was bound.</returns>
    public bool CommitChunk(TerrainChunkCoord coord, int lodLevel)
    {
        if (!_runtime.CommitChunk(coord, lodLevel))
        {
            return false;
        }

        try
        {
            SpawnChunkFoliage(coord);
        }
        catch
        {
            RemoveChunkFoliage(coord);
            _runtime.DecommitChunk(coord);
            throw;
        }

        return true;
    }

    /// <summary>Removes a scene-bound chunk and releases its meshes, entities and foliage.</summary>
    /// <param name="coord">Chunk coordinate.</param>
    /// <returns><see langword="true"/> when the chunk was bound.</returns>
    public bool DecommitChunk(TerrainChunkCoord coord)
    {
        if (!_runtime.DecommitChunk(coord))
        {
            return false;
        }

        RemoveChunkFoliage(coord);
        return true;
    }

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
        foreach (TerrainChunkCoord coord in new List<TerrainChunkCoord>(_foliage.Keys))
        {
            RemoveChunkFoliage(coord);
        }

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

    private static byte[][] DecodeFoliageDensity(TerrainDataDocument document)
    {
        var result = new byte[document.FoliageLayers.Length][];
        for (var index = 0; index < result.Length; index++)
        {
            string payload = index < document.FoliageData.Length ? document.FoliageData[index] : string.Empty;
            result[index] = string.IsNullOrEmpty(payload)
                ? Array.Empty<byte>()
                : TerrainFoliageDensityCodec.Decode(payload, document.SplatResolution);
        }

        return result;
    }

    private void SpawnChunkFoliage(TerrainChunkCoord coord)
    {
        if (_foliageLayers.Length == 0)
        {
            return;
        }

        var bindings = new List<FoliageBinding>();
        var instances = new TerrainFoliageInstance[TerrainLimits.MaxFoliageInstances];
        _foliage[coord] = bindings;
        try
        {
            for (var layerIndex = 0; layerIndex < _foliageLayers.Length && layerIndex < TerrainLimits.MaxFoliageLayers; layerIndex++)
            {
                byte[] density = _foliageDensity[layerIndex];
                if (density.Length == 0)
                {
                    continue;
                }

                if (!_engine.LoadChunkFoliageDensity(coord, layerIndex, density, _foliageDensityResolution))
                {
                    continue;
                }

                int count = _engine.ScatterChunkFoliage(
                    coord,
                    layerIndex,
                    _foliageLayers[layerIndex],
                    _foliageSeed,
                    instances);
                if (count == 0)
                {
                    continue;
                }

                TerrainMeshData batch = TerrainFoliageMesh.BuildBatch(instances.AsSpan(0, count));
                string name = FormattableString.Invariant(
                    $"terrain/{_terrainId}/foliage/{coord.X}/{coord.Z}/{layerIndex}");
                SceneAssetId<MeshAssetTag> meshId = _assets.CreateId<MeshAssetTag>(name);
                _assets.Meshes.Register(TerrainFoliageMeshAdapter.Create(meshId, batch));

                SceneEntity entity = _world.CreateEntity(new SceneEntityConfig(name));
                if (_world.HasTransform3D)
                {
                    _world.GetTransform3D(entity).SetPosition(Vec3.Zero);
                }

                SceneMeshRenderer renderer = SceneMeshRenderer.Default;
                renderer.MeshId = meshId;
                renderer.MaterialId = _foliageMaterialIds[layerIndex];
                renderer.PassId = _passId;
                renderer.RenderOrder = 14;
                _world.AddData(entity, renderer);

                bindings.Add(new FoliageBinding(entity, meshId));
            }
        }
        catch
        {
            RemoveChunkFoliage(coord);
            throw;
        }
    }

    private void RemoveChunkFoliage(TerrainChunkCoord coord)
    {
        if (!_foliage.Remove(coord, out List<FoliageBinding>? bindings))
        {
            return;
        }

        for (var index = bindings.Count - 1; index >= 0; index--)
        {
            FoliageBinding binding = bindings[index];
            _world.DestroyEntity(binding.Entity);
            _assets.Meshes.Remove(binding.MeshId, out _);
        }
    }

    private readonly record struct FoliageBinding(SceneEntity Entity, SceneAssetId<MeshAssetTag> MeshId);
}
