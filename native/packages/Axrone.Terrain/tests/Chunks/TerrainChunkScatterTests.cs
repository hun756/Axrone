using Axrone.Terrain;
using FluentAssertions;
using Xunit;

namespace Axrone.Terrain.Tests;

public sealed class TerrainChunkScatterTests
{
    private static void PaintDensity(TerrainChunkEngine engine, int layerIndex = 0)
    {
        var brush = new TerrainBrushOptions { Radius = 100f, Strength = 1f };
        for (var stamp = 0; stamp < 12; stamp++)
        {
            engine.ApplyFoliageDensityBrush(16f, 16f, brush, layerIndex);
        }
    }

    [Fact]
    public void ScatterIsDeterministicForIdenticalSeeds()
    {
        using TerrainChunkEngine engine = TestEngine.Create();
        var coord = new TerrainChunkCoord(0, 0);
        engine.CommitChunk(coord);
        PaintDensity(engine);

        var first = new TerrainFoliageInstance[1_000];
        var second = new TerrainFoliageInstance[1_000];
        TerrainFoliageLayer layer = TestEngine.FoliageLayer();

        int firstCount = engine.ScatterChunkFoliage(coord, 0, layer, 42, first);
        int secondCount = engine.ScatterChunkFoliage(coord, 0, layer, 42, second);

        firstCount.Should().BeGreaterThan(0);
        secondCount.Should().Be(firstCount);
        second.AsSpan(0, firstCount).SequenceEqual(first.AsSpan(0, firstCount)).Should().BeTrue();
    }

    [Fact]
    public void ScatterChangesWithTheSeed()
    {
        using TerrainChunkEngine engine = TestEngine.Create();
        var coord = new TerrainChunkCoord(0, 0);
        engine.CommitChunk(coord);
        PaintDensity(engine);

        var first = new TerrainFoliageInstance[1_000];
        var second = new TerrainFoliageInstance[1_000];
        TerrainFoliageLayer layer = TestEngine.FoliageLayer();

        engine.ScatterChunkFoliage(coord, 0, layer, 42, first);
        engine.ScatterChunkFoliage(coord, 0, layer, 7331, second);

        first.AsSpan().SequenceEqual(second.AsSpan()).Should().BeFalse();
    }

    [Fact]
    public void ScatterPrefixIsIndependentOfDestinationLength()
    {
        using TerrainChunkEngine engine = TestEngine.Create();
        var coord = new TerrainChunkCoord(0, 0);
        engine.CommitChunk(coord);
        PaintDensity(engine);
        TerrainFoliageLayer layer = TestEngine.FoliageLayer();

        var small = new TerrainFoliageInstance[10];
        var large = new TerrainFoliageInstance[1_000];

        int smallCount = engine.ScatterChunkFoliage(coord, 0, layer, 7, small);
        int largeCount = engine.ScatterChunkFoliage(coord, 0, layer, 7, large);

        smallCount.Should().Be(10);
        largeCount.Should().BeGreaterThanOrEqualTo(smallCount);
        large.AsSpan(0, smallCount).SequenceEqual(small.AsSpan(0, smallCount)).Should().BeTrue();
    }

    [Fact]
    public void LoadingAuthoredDensityPopulatesResidentChunkForScatter()
    {
        using TerrainChunkEngine engine = TestEngine.Create();
        var coord = new TerrainChunkCoord(0, 0);
        engine.CommitChunk(coord);

        var authored = new byte[64 * 64];
        Array.Fill(authored, (byte)255);
        authored[0] = 0;

        engine.LoadChunkFoliageDensity(coord, 1, authored, 64).Should().BeTrue();

        var chunkDensity = new byte[TerrainChunkLayout.VertexCount];
        engine.TryCopyChunkFoliageDensity(coord, 1, chunkDensity).Should().BeTrue();
        chunkDensity[0].Should().Be(0);
        chunkDensity[^1].Should().Be(255);

        var instances = new TerrainFoliageInstance[1_000];
        int count = engine.ScatterChunkFoliage(coord, 1, TestEngine.FoliageLayer(), 42, instances);
        count.Should().BeGreaterThan(0);
    }

    [Fact]
    public void LoadingAuthoredDensityRejectsInvalidInputsAndMissingChunks()
    {
        using TerrainChunkEngine engine = TestEngine.Create();
        var coord = new TerrainChunkCoord(0, 0);
        var authored = new byte[64 * 64];

        engine.LoadChunkFoliageDensity(coord, 0, authored, 64).Should().BeFalse();
        engine.CommitChunk(coord);
        engine.Invoking(e => e.LoadChunkFoliageDensity(coord, 4, authored, 64))
            .Should().Throw<TerrainException>()
            .Which.Code.Should().Be(TerrainErrorCode.ValidationFailed);
        engine.Invoking(e => e.LoadChunkFoliageDensity(coord, 0, authored, 1))
            .Should().Throw<TerrainException>();
        engine.Invoking(e => e.LoadChunkFoliageDensity(coord, 0, authored.AsSpan(0, 10), 64))
            .Should().Throw<TerrainException>();
    }

    [Fact]
    public void UnpaintedChunksProduceNoInstances()
    {
        using TerrainChunkEngine engine = TestEngine.Create();
        var coord = new TerrainChunkCoord(0, 0);
        engine.CommitChunk(coord);

        var instances = new TerrainFoliageInstance[128];
        int count = engine.ScatterChunkFoliage(coord, 0, TestEngine.FoliageLayer(), 42, instances);

        count.Should().Be(0);
    }

    [Fact]
    public void ZeroLayerDensityProducesNoInstances()
    {
        using TerrainChunkEngine engine = TestEngine.Create();
        var coord = new TerrainChunkCoord(0, 0);
        engine.CommitChunk(coord);
        PaintDensity(engine);

        var instances = new TerrainFoliageInstance[128];
        int count = engine.ScatterChunkFoliage(coord, 0, TestEngine.FoliageLayer(density: 0f), 42, instances);

        count.Should().Be(0);
    }

    [Fact]
    public void SlopeFilterReducesInstances()
    {
        using TerrainChunkEngine engine = TestEngine.Create(new RampSurface(0.5f), maxHeight: 10f);
        var coord = new TerrainChunkCoord(0, 0);
        engine.CommitChunk(coord);
        PaintDensity(engine);

        var permissive = new TerrainFoliageInstance[1_000];
        var blocked = new TerrainFoliageInstance[1_000];

        int permissiveCount = engine.ScatterChunkFoliage(
            coord,
            0,
            TestEngine.FoliageLayer(maxSlopeDeg: 90f),
            42,
            permissive);
        int blockedCount = engine.ScatterChunkFoliage(
            coord,
            0,
            TestEngine.FoliageLayer(maxSlopeDeg: 5f),
            42,
            blocked);

        permissiveCount.Should().BeGreaterThan(0);
        blockedCount.Should().BeLessThan(permissiveCount);
    }

    [Fact]
    public void InstancesStayInsideTheChunkAndOnTheSurface()
    {
        using TerrainChunkEngine engine = TestEngine.Create();
        var coord = new TerrainChunkCoord(0, 0);
        engine.CommitChunk(coord);
        PaintDensity(engine);

        var instances = new TerrainFoliageInstance[1_000];
        int count = engine.ScatterChunkFoliage(coord, 0, TestEngine.FoliageLayer(minScale: 0.5f, maxScale: 2f), 99, instances);

        count.Should().BeGreaterThan(0);
        for (var index = 0; index < count; index++)
        {
            TerrainFoliageInstance instance = instances[index];
            instance.X.Should().BeInRange(0f, 32f);
            instance.Z.Should().BeInRange(0f, 32f);
            instance.Y.Should().BeApproximately(5f, 1e-4f);
            instance.Scale.Should().BeInRange(0.5f, 2f);
            instance.RotationY.Should().BeInRange(0f, MathF.PI * 2f);
        }
    }

    [Fact]
    public void ScatterRejectsInvalidLayerIndex()
    {
        using TerrainChunkEngine engine = TestEngine.Create();
        var coord = new TerrainChunkCoord(0, 0);
        engine.CommitChunk(coord);
        var instances = new TerrainFoliageInstance[8];

        engine.Invoking(e => e.ScatterChunkFoliage(coord, 4, TestEngine.FoliageLayer(), 1, instances))
            .Should().Throw<TerrainException>()
            .Which.Code.Should().Be(TerrainErrorCode.ValidationFailed);
    }

    [Fact]
    public void AlignToNormalStoresTheSurfaceNormal()
    {
        using TerrainChunkEngine engine = TestEngine.Create(new RampSurface(0.02f), maxHeight: 10f);
        var coord = new TerrainChunkCoord(0, 0);
        engine.CommitChunk(coord);
        PaintDensity(engine);

        var aligned = new TerrainFoliageInstance[1_000];
        var upright = new TerrainFoliageInstance[1_000];

        int alignedCount = engine.ScatterChunkFoliage(
            coord,
            0,
            TestEngine.FoliageLayer(alignToNormal: true),
            42,
            aligned);
        int uprightCount = engine.ScatterChunkFoliage(
            coord,
            0,
            TestEngine.FoliageLayer(alignToNormal: false),
            42,
            upright);

        alignedCount.Should().BeGreaterThan(0);
        uprightCount.Should().Be(alignedCount);
        aligned[0].Normal.Y.Should().BeLessThan(1f);
        upright[0].Normal.Y.Should().BeApproximately(1f, 1e-6f);
    }

    [Fact]
    public void ScatterOnMissingChunkReturnsZero()
    {
        using TerrainChunkEngine engine = TestEngine.Create();
        var instances = new TerrainFoliageInstance[8];

        engine.ScatterChunkFoliage(new TerrainChunkCoord(3, 4), 0, TestEngine.FoliageLayer(), 1, instances)
            .Should().Be(0);
    }
}
