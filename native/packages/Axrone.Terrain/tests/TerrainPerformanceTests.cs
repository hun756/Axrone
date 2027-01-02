using System.Diagnostics;

namespace Axrone.Terrain.Tests;

public sealed class TerrainPerformanceTests
{
    private static double MeasureAverageMs(Action action, int iterations)
    {
        action();
        long start = Stopwatch.GetTimestamp();
        for (var i = 0; i < iterations; i++)
        {
            action();
        }

        return Stopwatch.GetElapsedTime(start).TotalMilliseconds / iterations;
    }

    [Fact]
    public void IncrementalMeshUpdateIsFasterThanFullBuild()
    {
        var descriptor = new TerrainDescriptor(200f, 200f, 40f, 257);
        TerrainHeightmap heightmap = TerrainNoiseGenerator.Generate(
            descriptor,
            new TerrainNoiseOptions { Seed = 91, Octaves = 4 });
        float[] heights = heightmap.Heights.ToArray();
        TerrainMeshData mesh = TerrainMeshUpdater.Build(heights, descriptor);
        heights[(128 * 257) + 128] = 0.9f;

        double fullMs = MeasureAverageMs(() => TerrainMeshUpdater.Build(heights, descriptor), 3);
        double regionMs = MeasureAverageMs(
            () => TerrainMeshUpdater.UpdateRegion(mesh, heights, descriptor, 0f, 0f, 8f),
            25);

        Assert.True(
            regionMs < fullMs,
            FormattableString.Invariant($"Regional update {regionMs:F3} ms should be faster than full build {fullMs:F3} ms."));
    }

    [Fact]
    public void BiomeFieldRegionalSyncIsFasterThanFullSync()
    {
        var descriptor = new TerrainDescriptor(100f, 100f, 30f, 129);
        TerrainHeightmap heightmap = TerrainNoiseGenerator.Generate(
            descriptor,
            new TerrainNoiseOptions { Seed = 42, Octaves = 3 });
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

        double fullMs = MeasureAverageMs(
            () =>
            {
                var fullField = new TerrainBiomeField(descriptor, layer, seed: 4242, tilesPerSide: 8);
                fullField.Sync(heightmap, density, 64);
            },
            5);

        var regionalField = new TerrainBiomeField(descriptor, layer, seed: 4242, tilesPerSide: 8);
        regionalField.Sync(heightmap, density, 64);
        double regionalMs = MeasureAverageMs(
            () =>
            {
                regionalField.InvalidateRegion(15f, -10f, 6f);
                regionalField.Sync(heightmap, density, 64);
            },
            25);

        Assert.True(
            regionalMs < fullMs,
            FormattableString.Invariant($"Regional sync {regionalMs:F3} ms should be faster than full sync {fullMs:F3} ms."));
    }

    [Fact]
    public void LodGrid513SteadyFrameAndTriangleReductionStayWithinBudget()
    {
        var descriptor = new TerrainDescriptor(512f, 512f, 64f, 513);
        TerrainHeightmap heightmap = TerrainNoiseGenerator.Generate(
            descriptor,
            new TerrainNoiseOptions { Seed = 77, Octaves = 4 });
        var grid = new TerrainLodGrid(descriptor, tileSegments: 32, lod0Distance: 120f, lod1Distance: 240f);

        var (_, stats) = grid.UpdateForCamera(heightmap, default, -220f, 40f, -220f);
        Assert.True(stats.RebuiltTiles > 0);
        Assert.True(stats.DrawnTriangles < stats.FullResolutionTriangles / 2);

        var (_, idle) = grid.UpdateForCamera(heightmap, default, -220f, 40f, -220f);
        Assert.Equal(0, idle.RebuiltTiles);
    }

    [Fact]
    public void Wfz513CompressionKeepsStrongRatioBudget()
    {
        var descriptor = new TerrainDescriptor(512f, 512f, 64f, 513);
        TerrainHeightmap heightmap = TerrainNoiseGenerator.Generate(
            descriptor,
            new TerrainNoiseOptions { Seed = 42, Frequency = 0.012f, Octaves = 4 });

        int legacyBytes = TerrainHeightCodec.Encode(heightmap.Heights).Length;
        byte[] wfzBytes = WfzCodec.Encode(heightmap.Heights, 513, compress: true);

        Assert.True(
            wfzBytes.Length < legacyBytes / 2,
            FormattableString.Invariant($"WFZ payload {wfzBytes.Length} bytes should stay below half of legacy {legacyBytes} bytes."));
    }
}
