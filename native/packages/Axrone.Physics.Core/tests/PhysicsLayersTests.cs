namespace Axrone.Physics.Core.Tests;

public class PhysicsLayersTests
{
    [Fact]
    public void Computes_Symmetric_Collision_Matrix_And_Filters()
    {
        PhysicsLayers layers = new();
        const int Player = 1;
        const int Ground = 2;
        const int Projectile = 3;

        PhysicsLayers.Bit(Player).Should().Be(1u << 1);
        PhysicsLayers.Mask(Ground, Projectile).Should().Be((1u << 2) | (1u << 3));

        layers.SetCollision(Player, Projectile, false);
        layers.CanCollide(Player, Projectile).Should().BeFalse();
        layers.CanCollide(Projectile, Player).Should().BeFalse();
        layers.CanCollide(Player, Ground).Should().BeTrue();

        CollisionFilter playerFilter = layers.FilterFor(Player);
        CollisionFilter projFilter = layers.FilterFor(Projectile);
        CollisionFilter groundFilter = layers.FilterFor(Ground);

        CollisionFilter.ShouldCollide(playerFilter, projFilter).Should().BeFalse();
        CollisionFilter.ShouldCollide(playerFilter, groundFilter).Should().BeTrue();
    }
}
