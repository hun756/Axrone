namespace Axrone.Terrain.Tests;

public sealed class TerrainAdvancedTests
{
    private static readonly TerrainDescriptor s_descriptor = new(100f, 100f, 30f, 33);

    [Fact]
    public void Hydraulic_And_Thermal_Erosion_Are_Deterministic_And_Bounded()
    {
        TerrainHeightmap hmA = TerrainNoiseGenerator.Generate(s_descriptor, new TerrainNoiseOptions { Seed = 11, Octaves = 3 });
        TerrainHeightmap hmB = TerrainNoiseGenerator.Generate(s_descriptor, new TerrainNoiseOptions { Seed = 11, Octaves = 3 });
        float[] a = hmA.Heights.ToArray();
        float[] b = hmB.Heights.ToArray();

        TerrainErosion.ApplyHydraulic(a, s_descriptor, new HydraulicErosionOptions { Seed = 7, Droplets = 500 });
        TerrainErosion.ApplyHydraulic(b, s_descriptor, new HydraulicErosionOptions { Seed = 7, Droplets = 500 });
        Assert.Equal(a, b);

        TerrainErosion.ApplyThermal(a, s_descriptor, new ThermalErosionOptions { Iterations = 8, TalusAngleDeg = 30f });
        for (var i = 0; i < a.Length; i++)
        {
            Assert.InRange(a[i], 0f, 1f);
        }
    }

    [Fact]
    public void HoleMask_Cuts_Encodes_Decodes_And_Restores()
    {
        byte[] holes = TerrainHoles.CreateMask(33);
        Assert.Equal(string.Empty, TerrainHoles.Encode(holes));

        var brush = new TerrainBrushOptions { Radius = 12f, Strength = 1f };
        Assert.True(TerrainHoles.ApplyBrushStamp(holes, s_descriptor, brush, 0f, 0f, erase: false));

        string encoded = TerrainHoles.Encode(holes);
        Assert.True(TerrainHoles.IsPayload(encoded));
        Assert.Equal(holes, TerrainHoles.Decode(encoded, 33));

        Assert.True(TerrainHoles.ApplyBrushStamp(holes, s_descriptor, brush, 0f, 0f, erase: true));
        Assert.Equal(string.Empty, TerrainHoles.Encode(holes));
    }

    [Fact]
    public void ShaperCorridor_Carves_River_And_Paints_Splat_Layer()
    {
        var heights = new float[33 * 33];
        Array.Fill(heights, 0.5f);

        var splat = new byte[64 * 64 * 4];
        for (var i = 0; i < splat.Length; i += 4)
        {
            splat[i] = 255;
        }

        int modified = ShaperCorridor.ApplyCarve(
            heights,
            s_descriptor,
            new CorridorCarveOptions
            {
                Points = [new CorridorControlPoint(0.15f, 0.5f), new CorridorControlPoint(0.85f, 0.5f)],
                HalfWidth = 5f,
                Feather = 6f,
                DepthOffset = -0.15f,
                PaintLayerIndex = 1,
                Splat = splat,
                SplatResolution = 64,
            });

        Assert.True(modified > 0);
        // Center vertex (16, 16) sits directly on v = 0.5 centerline and should be carved down to ~0.35
        Assert.InRange(heights[(16 * 33) + 16], 0.34f, 0.36f);
        // Center splat texel should be painted to channel 1
        int centerSplatOff = ((32 * 64) + 32) * 4;
        Assert.True(splat[centerSplatOff + 1] > 200);
        Assert.Equal(255, splat[centerSplatOff] + splat[centerSplatOff + 1] + splat[centerSplatOff + 2] + splat[centerSplatOff + 3]);
    }

    [Fact]
    public void TerrainDataDocument_RoundTrips_HoleData_And_ShaperStack()
    {
        byte[] holes = TerrainHoles.CreateMask(33);
        holes[0] = 1;
        holes[17] = 1;
        string holePayload = TerrainHoles.Encode(holes);

        var stack = new ShaperStackDocument
        {
            BaseHeight = 0.12f,
            Ops =
            [
                new ShaperNoiseOp
                {
                    Id = "n1",
                    Blend = ShaperBlendMode.Add,
                    Opacity = 0.75f,
                    Noise = new TerrainNoiseOptions { Seed = 99, Frequency = 0.03f, Octaves = 3 },
                },
                new ShaperRadialStampOp
                {
                    Id = "r1",
                    Blend = ShaperBlendMode.Max,
                    Opacity = 1f,
                    U = 0.4f,
                    V = 0.6f,
                    Radius = 25f,
                    Height = 0.6f,
                    Falloff = 1.5f,
                },
                new ShaperFlattenPadOp
                {
                    Id = "p1",
                    Blend = ShaperBlendMode.Set,
                    Opacity = 0.9f,
                    U = 0.5f,
                    V = 0.5f,
                    HalfWidthU = 0.08f,
                    HalfLengthV = 0.08f,
                    Feather = 0.05f,
                    TargetHeight = 0.3f,
                },
            ],
        };

        var doc = new TerrainDataDocument
        {
            Descriptor = s_descriptor,
            HoleData = holePayload,
            ShaperStack = stack,
        };

        string json = doc.Serialize(indented: false);
        TerrainDataDocument parsed = TerrainDataDocument.Parse(json);

        Assert.Equal(holePayload, parsed.HoleData);
        Assert.Equal(holes, TerrainHoles.Decode(parsed.HoleData, 33));
        Assert.NotNull(parsed.ShaperStack);
        Assert.Equal(0.12f, parsed.ShaperStack!.BaseHeight, precision: 4);
        Assert.Equal(3, parsed.ShaperStack.Ops.Count);
        Assert.IsType<ShaperNoiseOp>(parsed.ShaperStack.Ops[0]);
        Assert.IsType<ShaperRadialStampOp>(parsed.ShaperStack.Ops[1]);
        Assert.IsType<ShaperFlattenPadOp>(parsed.ShaperStack.Ops[2]);

        var invalid = new TerrainDataDocument { Descriptor = s_descriptor, HoleData = "bad:123" };
        Assert.Throws<TerrainException>(() => invalid.Validate());
    }

    [Fact]
    public void TerrainBiomeField_Rebuilds_Only_Touched_Tiles_And_Culls_By_Distance_And_Frustum()
    {
        TerrainHeightmap hm = TerrainNoiseGenerator.Generate(s_descriptor, new TerrainNoiseOptions { Seed = 42, Octaves = 3 });
        var density = new byte[64 * 64];
        Array.Fill(density, (byte)200);
        var layer = new TerrainFoliageLayer
        {
            Id = "grass",
            Name = "Grass",
            Density = 0.8f,
            MinScale = 0.8f,
            MaxScale = 1.4f,
            AlignToNormal = true,
            MaxSlopeDeg = 50f,
        };

        var field = new TerrainBiomeField(s_descriptor, layer, seed: 4242, tilesPerSide: 8);
        Assert.Equal(64, field.Sync(hm, density, 64));
        Assert.True(field.TotalInstances > 100);
        Assert.Equal(0, field.Sync(hm, density, 64));

        int marked = field.InvalidateRegion(15f, -10f, 6f);
        Assert.InRange(marked, 1, 9);
        Assert.Equal(marked, field.Sync(hm, density, 64));

        var near = field.QueryVisibleBatches(0f, 5f, 0f, maxDrawDistance: 25f, lodFalloffStart: 8f);
        var all = field.QueryVisibleBatches(0f, 5f, 0f, maxDrawDistance: 300f, lodFalloffStart: 300f);
        Assert.True(near.Count > 0 && near.Count < all.Count);

        TerrainBiomeCullPlane[] planes = [new TerrainBiomeCullPlane(1f, 0f, 0f, 0f)];
        var posX = field.QueryVisibleBatches(0f, 5f, 0f, maxDrawDistance: 300f, frustumPlanes: planes);
        Assert.True(posX.Count < all.Count);
    }

    [Fact]
    public void TerrainLodGrid_Assigns_LODs_Cuts_Triangles_And_Rebuilds_Only_Dirty_Tiles()
    {
        var desc = new TerrainDescriptor(256f, 256f, 40f, 257);
        TerrainHeightmap hm = TerrainNoiseGenerator.Generate(desc, new TerrainNoiseOptions { Seed = 77, Octaves = 4 });
        var grid = new TerrainLodGrid(desc, tileSegments: 32, lod0Distance: 70f, lod1Distance: 140f);

        var (_, stats) = grid.UpdateForCamera(hm, default, -110f, 25f, -110f);
        Assert.Equal(64, stats.RebuiltTiles);
        Assert.True(stats.Lod0Count > 0 && stats.Lod1Count > 0 && stats.Lod2Count > 0);
        Assert.True(stats.DrawnTriangles < stats.FullResolutionTriangles / 2);

        var (_, idle) = grid.UpdateForCamera(hm, default, -110f, 25f, -110f);
        Assert.Equal(0, idle.RebuiltTiles);

        int marked = grid.InvalidateRegion(-90f, -90f, 8f);
        Assert.InRange(marked, 1, 4);
        var (_, partial) = grid.UpdateForCamera(hm, default, -110f, 25f, -110f);
        Assert.Equal(marked, partial.RebuiltTiles);
    }

    [Fact]
    public void Heightfield_Respects_Holes_And_Updates_Regions_In_Place()
    {
        TerrainHeightmap hm = TerrainHeightmap.CreateFlat(33, 0.5f);
        byte[] holes = TerrainHoles.CreateMask(33);
        TerrainHoles.ApplyBrushStamp(holes, s_descriptor, new TerrainBrushOptions { Radius = 10f, Strength = 1f }, 0f, 0f, erase: false);

        var source = new TerrainHeightfieldSource(
            hm.Heights.ToArray(),
            33,
            33,
            s_descriptor.Width / 32f,
            s_descriptor.MaxHeight,
            s_descriptor.Length / 32f,
            holes);

        Assert.False(source.IsCellSolid(16, 16));
        Assert.True(source.IsCellSolid(0, 0));
        Assert.Null(source.SampleCollisionHeight(0f, 0f));
        Assert.InRange(source.SampleCollisionHeight(-45f, -45f)!.Value, 14.9f, 15.1f);

        float[] edited = hm.Heights.ToArray();
        edited[0] = 0.8f;
        int updated = source.UpdateRegion(edited, -50f, -50f, 4f);
        Assert.True(updated > 0);
        Assert.Equal(0.8f, source.Heights[0], precision: 4);
    }

    [Fact]
    public void WorldSectorGrid_Stitches_Cross_Sector_Seams_And_Plans_Streaming()
    {
        var world = new WorldSectorGrid(100f, 40f, 33, viewRadiusSectors: 1, maxLoadsPerUpdate: 3, maxEvictsPerUpdate: 2);
        world.SetSector(new WorldSectorCoord(0, 0), TerrainHeightmap.CreateFlat(33, 0.2f));
        world.SetSector(new WorldSectorCoord(1, 0), TerrainHeightmap.CreateFlat(33, 0.6f));

        TerrainHeightmap s0 = world.GetSector(new WorldSectorCoord(0, 0))!;
        TerrainHeightmap s1 = world.GetSector(new WorldSectorCoord(1, 0))!;
        for (var z = 0; z < 33; z++)
        {
            Assert.Equal(0.4f, s0.GetHeight(32, z), precision: 4);
            Assert.Equal(0.4f, s1.GetHeight(0, z), precision: 4);
        }

        Assert.InRange(world.SampleWorldHeight(50f, 50f)!.Value, 7.9f, 8.1f);
        Assert.InRange(world.SampleWorldHeight(150f, 50f)!.Value, 23.9f, 24.1f);
        Assert.Null(world.SampleWorldHeight(500f, 500f));

        WorldSectorStreamingPlan nearPlan = world.PlanStreaming(50f, 50f);
        Assert.Equal(3, nearPlan.ToLoad.Count);
        Assert.Empty(nearPlan.ToEvict);

        WorldSectorStreamingPlan farPlan = world.PlanStreaming(1000f, 1000f);
        Assert.Equal(2, farPlan.ToEvict.Count);
    }

    [Fact]
    public void TerrainDataDocument_RoundTrips_ExtendedLayerMaterialMetadata()
    {
        var doc = new TerrainDataDocument
        {
            Descriptor = s_descriptor,
            Layers =
            [
                new TerrainLayer
                {
                    Id = "cliff",
                    Name = "Cliff",
                    TextureAsset = "Assets/Textures/cliff_albedo.png",
                    Tiling = 8f,
                    HeightTextureAsset = "Assets/Textures/cliff_height.png",
                    TintHex = "#8fa07c",
                    Roughness = 0.61f,
                    BlendContrast = 0.37f,
                },
            ],
        };

        string json = doc.Serialize(indented: false);
        TerrainDataDocument parsed = TerrainDataDocument.Parse(json);

        Assert.Contains("\"heightTextureAsset\":\"Assets/Textures/cliff_height.png\"", json, StringComparison.Ordinal);
        Assert.Contains("\"tintHex\":\"#8fa07c\"", json, StringComparison.Ordinal);
        Assert.Contains("\"roughness\":0.61", json, StringComparison.Ordinal);
        Assert.Contains("\"blendContrast\":0.37", json, StringComparison.Ordinal);
        Assert.Single(parsed.Layers);
        Assert.Equal("Assets/Textures/cliff_height.png", parsed.Layers[0].HeightTextureAsset);
        Assert.Equal("#8fa07c", parsed.Layers[0].TintHex);
        Assert.Equal(0.61f, parsed.Layers[0].Roughness, precision: 4);
        Assert.Equal(0.37f, parsed.Layers[0].BlendContrast, precision: 4);
    }

    [Fact]
    public void TerrainDataDocument_RoundTrips_PBR_Normal_And_Orm_Layer_Slots()
    {
        var doc = new TerrainDataDocument
        {
            Descriptor = s_descriptor,
            Layers =
            [
                new TerrainLayer
                {
                    Id = "rock",
                    Name = "Cliff Rock",
                    TextureAsset = "Assets/Textures/rock_albedo.png",
                    Tiling = 8f,
                    NormalTextureAsset = "Assets/Textures/rock_normal.png",
                    OrmTextureAsset = "Assets/Textures/rock_orm.png",
                    NormalStrength = 1.35f,
                },
            ],
        };

        TerrainDataDocument parsed = TerrainDataDocument.Parse(doc.Serialize(indented: false));
        Assert.Single(parsed.Layers);
        Assert.Equal("Assets/Textures/rock_normal.png", parsed.Layers[0].NormalTextureAsset);
        Assert.Equal("Assets/Textures/rock_orm.png", parsed.Layers[0].OrmTextureAsset);
        Assert.Equal(1.35f, parsed.Layers[0].NormalStrength, precision: 4);
    }

    [Fact]
    public void TerrainDataDocument_RoundTrips_FoliageMetadataAndWindStrength()
    {
        var doc = new TerrainDataDocument
        {
            Descriptor = s_descriptor,
            FoliageSeed = 1234,
            FoliageWindStrength = 0.26f,
            FoliageLayers =
            [
                new TerrainFoliageLayer
                {
                    Id = "fern",
                    Name = "Fern",
                    MeshAsset = "Assets/Meshes/fern.fbx",
                    Density = 0.75f,
                    MinScale = 0.7f,
                    MaxScale = 1.3f,
                    AlignToNormal = true,
                    MaxSlopeDeg = 42f,
                    TintHex = "#6fa84b",
                    Lod0Distance = 32f,
                    Lod1Distance = 84f,
                    CullDistance = 170f,
                },
            ],
        };

        string json = doc.Serialize(indented: false);
        TerrainDataDocument parsed = TerrainDataDocument.Parse(json);

        Assert.Contains("\"foliageWindStrength\":0.26", json, StringComparison.Ordinal);
        Assert.Contains("\"tintHex\":\"#6fa84b\"", json, StringComparison.Ordinal);
        Assert.Contains("\"lod0Distance\":32", json, StringComparison.Ordinal);
        Assert.Contains("\"lod1Distance\":84", json, StringComparison.Ordinal);
        Assert.Contains("\"cullDistance\":170", json, StringComparison.Ordinal);
        Assert.Equal(0.26f, parsed.FoliageWindStrength, precision: 4);
        Assert.Single(parsed.FoliageLayers);
        Assert.Equal("#6fa84b", parsed.FoliageLayers[0].TintHex);
        Assert.Equal(32f, parsed.FoliageLayers[0].Lod0Distance, precision: 4);
        Assert.Equal(84f, parsed.FoliageLayers[0].Lod1Distance, precision: 4);
        Assert.Equal(170f, parsed.FoliageLayers[0].CullDistance, precision: 4);
    }

    [Fact]
    public void Simd_TerrainMeshUpdater_Matches_Full_Build_Across_Center_And_Edges()
    {
        var desc = new TerrainDescriptor(100f, 80f, 30f, 65);
        TerrainHeightmap hm = TerrainNoiseGenerator.Generate(desc, new TerrainNoiseOptions { Seed = 19, Octaves = 3 });
        float[] heights = hm.Heights.ToArray();
        TerrainMeshData mesh = TerrainMeshUpdater.Build(heights, desc);

        // Mutate interior + corner regions
        heights[(32 * 65) + 32] = 0.95f;
        heights[(32 * 65) + 33] = 0.92f;
        heights[0] = 0.1f;

        TerrainMeshRegionRange centerRange = TerrainMeshUpdater.UpdateRegion(mesh, heights, desc, 0f, 0f, 12f);
        TerrainMeshUpdater.UpdateRegion(mesh, heights, desc, 0, 1, 0, 1);

        Assert.True(centerRange.FloatCount > 0 && centerRange.FloatCount < mesh.Positions.Length);

        TerrainMeshData full = TerrainMeshUpdater.Build(heights, desc);
        for (int i = 0; i < full.Positions.Length; i++)
        {
            Assert.Equal(full.Positions[i], mesh.Positions[i], precision: 4);
            Assert.Equal(full.Normals[i], mesh.Normals[i], precision: 4);
        }
    }

    [Fact]
    public void Pooled_TerrainDeltaHistory_Swaps_Losslessly_And_Enforces_Memory_Budget()
    {
        var desc = new TerrainDescriptor(200f, 200f, 36f, 129);
        var heights = new float[129 * 129];
        Array.Fill(heights, 0.25f);
        float[] before = [.. heights];

        using var history = new TerrainDeltaHistory<float>(maxEntries: 8, maxMemoryBytes: 256 * 1024);
        var stroke = new TerrainDeltaStroke<float>(TerrainDeltaChannel.Sculpt, 129);
        stroke.Capture(heights, desc, 0.5f, 0.5f, 6f);
        heights[(64 * 129) + 64] = 0.85f;
        float[] after = [.. heights];

        history.Push(stroke);
        Assert.True(history.CanUndo);
        Assert.True(history.TotalBytes > 0 && history.TotalBytes < heights.Length * sizeof(float) / 4);

        TerrainDeltaStroke<float> undoEntry = history.PopUndo()!;
        undoEntry.Swap(heights);
        Assert.Equal(before, heights);

        TerrainDeltaStroke<float> redoEntry = history.PopRedo()!;
        redoEntry.Swap(heights);
        Assert.Equal(after, heights);
    }

    [Fact]
    public async Task TerrainJobScheduler_Runs_MultiCore_Thermal_Hydraulic_And_Wfz_Async()
    {
        var desc = new TerrainDescriptor(100f, 100f, 30f, 65);
        TerrainHeightmap hm = TerrainNoiseGenerator.Generate(desc, new TerrainNoiseOptions { Seed = 55, Octaves = 4 });
        float[] h1 = hm.Heights.ToArray();
        float[] h2 = hm.Heights.ToArray();

        await TerrainJobScheduler.RunHydraulicErosionAsync(h1, desc, new HydraulicErosionOptions { Seed = 7, Droplets = 400 });
        await TerrainJobScheduler.RunThermalErosionParallelAsync(h2, desc, new ThermalErosionOptions { Iterations = 10, TalusAngleDeg = 28f });

        for (int i = 0; i < h2.Length; i++)
        {
            Assert.InRange(h1[i], 0f, 1f);
            Assert.InRange(h2[i], 0f, 1f);
        }

        byte[] wfz = await TerrainJobScheduler.RunWfzEncodeAsync(h2, 65);
        (float[] decoded, int res) = await TerrainJobScheduler.RunWfzDecodeAsync(wfz);
        Assert.Equal(65, res);
        Assert.Equal(h2.Length, decoded.Length);
    }

    [Fact]
    public void TerrainLodGrid_ZeroAlloc_Overload_Reuses_Caller_List_And_Tile_Instances()
    {
        var desc = new TerrainDescriptor(128f, 128f, 30f, 129);
        TerrainHeightmap hm = TerrainNoiseGenerator.Generate(desc, new TerrainNoiseOptions { Seed = 3, Octaves = 3 });
        var grid = new TerrainLodGrid(desc, tileSegments: 32);
        var reusable = new List<TerrainLodTileData>(16);

        TerrainLodFrameStats first = grid.UpdateForCamera(hm, default, 0f, 20f, 0f, reusable);
        Assert.Equal(16, first.VisibleTiles);
        TerrainLodTileData firstRef = reusable[0];

        TerrainLodFrameStats second = grid.UpdateForCamera(hm, default, 0f, 20f, 0f, reusable);
        Assert.Equal(0, second.RebuiltTiles);
        Assert.Same(firstRef, reusable[0]);
    }

    [Fact]
    public void TerrainFrameProfiler_Tracks_Rolling_P95_And_Triangle_Reduction()
    {
        var profiler = new TerrainFrameProfiler(16);
        for (int i = 1; i <= 20; i++)
        {
            profiler.Record(new TerrainFrameSample(
                i, 0.2, 0.3, 0.1, 0.05,
                16, 48, 4, 6, 6, 65000, 524288, 32768));
        }

        TerrainProfilerSummary summary = profiler.GetSummary();
        Assert.Equal(16, summary.SampleCount);
        Assert.Equal(20.0, summary.MaxFrameMs, precision: 3);
        Assert.True(summary.P95FrameMs >= 19.0);
        Assert.True(summary.TriangleReductionPct > 85.0);
    }
}
