namespace Axrone.Terrain.Tests;

public sealed class ShaperStackTests
{
    [Fact]
    public void Composes_Ops_Deterministically_And_Supports_NonDestructive_Toggle()
    {
        var ops = new List<ShaperOp>
        {
            new ShaperNoiseOp
            {
                Id = "base-noise",
                Opacity = 0.4f,
                Blend = ShaperBlendMode.Add,
                Noise = new TerrainNoiseOptions { Seed = 42, Frequency = 0.03f, Octaves = 3 },
            },
            new ShaperRadialStampOp
            {
                Id = "center-peak",
                Opacity = 1f,
                Blend = ShaperBlendMode.Add,
                U = 0.5f,
                V = 0.5f,
                Radius = 30f,
                Height = 0.45f,
                Falloff = 1f,
            },
            new ShaperFlattenPadOp
            {
                Id = "town-pad",
                Opacity = 1f,
                Blend = ShaperBlendMode.Set,
                U = 0.5f,
                V = 0.5f,
                HalfWidthU = 0.08f,
                HalfLengthV = 0.08f,
                Feather = 0.05f,
                TargetHeight = 0.25f,
            },
        };

        var stack = new ShaperStackDocument { BaseHeight = 0.1f, Ops = ops };

        TerrainHeightmap low = ShaperStackEvaluator.Evaluate(stack, new TerrainDescriptor(100f, 100f, 30f, 33));
        TerrainHeightmap high = ShaperStackEvaluator.Evaluate(stack, new TerrainDescriptor(100f, 100f, 30f, 65));

        Assert.InRange(low.Heights[(16 * 33) + 16], 0.249f, 0.251f);
        Assert.InRange(high.Heights[(32 * 65) + 32], 0.249f, 0.251f);

        var withoutPad = new ShaperStackDocument
        {
            BaseHeight = 0.1f,
            Ops = [ops[0], ops[1], ops[2] with { Enabled = false }],
        };
        TerrainHeightmap peak = ShaperStackEvaluator.Evaluate(withoutPad, new TerrainDescriptor(100f, 100f, 30f, 33));
        Assert.True(peak.Heights[(16 * 33) + 16] > 0.5f);
    }
}
