namespace Axrone.Physics.Core;

/// <summary>
/// 32-layer collision matrix backed by a flat <c>uint[32]</c> mask table.
/// Replaces manual bitshift math with O(1) symmetric layer rules and
/// <see cref="CollisionFilter"/> generation.
/// </summary>
public sealed class PhysicsLayers
{
    private readonly uint[] _masks = new uint[32];

    /// <summary>Creates a matrix where all 32 layers initially collide with each other.</summary>
    public PhysicsLayers()
    {
        Array.Fill(_masks, uint.MaxValue);
    }

    /// <summary>Returns the single-bit category mask for a layer index (0..31).</summary>
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public static uint Bit(int layer)
    {
        ValidateLayer(layer);
        return 1u << layer;
    }

    /// <summary>Combines multiple layer indices into a single bitmask.</summary>
    public static uint Mask(params int[] layers)
    {
        ArgumentNullException.ThrowIfNull(layers);
        uint result = 0;
        for (int i = 0; i < layers.Length; i++)
        {
            result |= Bit(layers[i]);
        }

        return result;
    }

    /// <summary>Enables or disables symmetric collision between two layers.</summary>
    public void SetCollision(int layerA, int layerB, bool enabled)
    {
        ValidateLayer(layerA);
        ValidateLayer(layerB);
        uint bitA = 1u << layerA;
        uint bitB = 1u << layerB;

        if (enabled)
        {
            _masks[layerA] |= bitB;
            _masks[layerB] |= bitA;
        }
        else
        {
            _masks[layerA] &= ~bitB;
            _masks[layerB] &= ~bitA;
        }
    }

    /// <summary>Checks whether two layers collide in O(1).</summary>
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public bool CanCollide(int layerA, int layerB)
    {
        ValidateLayer(layerA);
        ValidateLayer(layerB);
        return (_masks[layerA] & (1u << layerB)) != 0;
    }

    /// <summary>Returns the precomputed collision mask for a layer.</summary>
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public uint GetMaskFor(int layer)
    {
        ValidateLayer(layer);
        return _masks[layer];
    }

    /// <summary>Builds a <see cref="CollisionFilter"/> for the given layer.</summary>
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public CollisionFilter FilterFor(int layer, int group = 0)
    {
        ValidateLayer(layer);
        return new CollisionFilter(1u << layer, _masks[layer], group);
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static void ValidateLayer(int layer)
    {
        if ((uint)layer >= 32u)
        {
            throw new ArgumentOutOfRangeException(nameof(layer), "Physics layer index must be in range 0..31.");
        }
    }
}
