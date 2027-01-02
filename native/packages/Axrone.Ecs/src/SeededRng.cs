namespace Axrone.Ecs;

/// <summary>
/// Fast, deterministic Mulberry32 PRNG struct suitable for per-entity gameplay
/// randomness, replays, and rollback netcode (zero heap allocation).
/// </summary>
[StructLayout(LayoutKind.Sequential)]
public struct SeededRng
{
    private uint _state;

    /// <summary>Creates a deterministic generator with the given seed.</summary>
    public SeededRng(uint seed = 0x12345678u) => _state = seed;

    /// <summary>Current internal state.</summary>
    public readonly uint State => _state;

    /// <summary>Resets the internal state.</summary>
    public void SetSeed(uint seed) => _state = seed;

    /// <summary>Returns a float in [0, 1).</summary>
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public float NextFloat()
    {
        uint t = _state += 0x6D2B79F5u;
        t = (t ^ (t >> 15)) * (t | 1u);
        t ^= t + ((t ^ (t >> 7)) * (t | 61u));
        return ((t ^ (t >> 14)) >> 0) / 4294967296.0f;
    }

    /// <summary>Returns a float in [min, max).</summary>
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public float Range(float min, float max) => min + (NextFloat() * (max - min));

    /// <summary>Returns an integer in [min, max] inclusive.</summary>
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public int NextInt(int min, int max) => (int)MathF.Floor(min + (NextFloat() * (max - min + 1)));

    /// <summary>Returns true with the given probability in [0, 1].</summary>
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public bool Chance(float probability) => NextFloat() < probability;
}
