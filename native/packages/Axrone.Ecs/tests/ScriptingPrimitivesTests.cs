using System.Collections.Generic;

namespace Axrone.Ecs.Tests;

public class ScriptingPrimitivesTests
{
    private sealed class FakeAudio;

    private sealed class FakeEnemy
    {
        [Inject]
        public FakeAudio? Audio { get; set; }

        public List<string> Log { get; } = new();

        [State("patrol", ScriptStatePhase.Enter)]
        public void EnterPatrol() => Log.Add("enter:patrol");

        [State("patrol", ScriptStatePhase.Update)]
        public void UpdatePatrol(float dt) => Log.Add($"update:patrol:{dt}");

        [State("patrol", ScriptStatePhase.Exit)]
        public void ExitPatrol() => Log.Add("exit:patrol");

        [State("chase", ScriptStatePhase.Enter)]
        public void EnterChase() => Log.Add("enter:chase");
    }

    [Fact]
    public void Signal_Supports_FastPath_MultiListener_And_DeferredQueue()
    {
        Signal<int> signal = new();
        List<int> received = new();

        using IDisposable sub1 = signal.Subscribe(v => received.Add(v));
        signal.Emit(1);
        received.Should().Equal(1);

        using IDisposable sub2 = signal.Subscribe(v => received.Add(v * 10));
        signal.Emit(2);
        received.Should().Equal(1, 2, 20);

        signal.EmitDeferred(3);
        received.Should().Equal(1, 2, 20);
        signal.FlushDeferred().Should().Be(1);
        received.Should().Equal(1, 2, 20, 3, 30);
    }

    [Fact]
    public void SeededRng_Is_Deterministic()
    {
        SeededRng a = new(42u);
        SeededRng b = new(42u);

        a.NextFloat().Should().Be(b.NextFloat());
        a.NextInt(1, 10).Should().Be(b.NextInt(1, 10));
        a.Range(-5f, 5f).Should().Be(b.Range(-5f, 5f));
    }

    [Fact]
    public void ServiceContainer_Injects_And_ScriptStateMachine_Transitions()
    {
        ServiceContainer container = new();
        FakeAudio audio = new();
        container.Register(audio);

        FakeEnemy enemy = new();
        container.ApplyInjections(enemy).Should().Be(1);
        enemy.Audio.Should().BeSameAs(audio);

        ScriptStateMachine fsm = new(enemy, "patrol");
        fsm.Update(0.5f);
        fsm.TransitionTo("chase");

        fsm.CurrentState.Should().Be("chase");
        enemy.Log.Should().Equal("enter:patrol", "update:patrol:0.5", "exit:patrol", "enter:chase");
    }

    [Fact]
    public async Task AssetRef_Preload_And_Migrations_Work()
    {
        AssetRef<string> asset = new("prefab/bullet", PropertyAssetKind.Prefab, (id, _) => ValueTask.FromResult(id));
        (await asset.PreloadAsync()).Should().Be("prefab/bullet");
        asset.IsLoaded.Should().BeTrue();

        ScriptMigrationRegistry.Register(typeof(FakeEnemy), 3, new Dictionary<int, Func<Dictionary<string, object?>, Dictionary<string, object?>>>
        {
            [1] = raw => new Dictionary<string, object?>(raw) { ["chaseRange"] = raw["range"] },
            [2] = raw => new Dictionary<string, object?>(raw) { ["alertRange"] = Convert.ToDouble(raw["chaseRange"]) * 2.0 },
        });

        (int version, Dictionary<string, object?> data) = ScriptMigrationRegistry.Migrate(
            typeof(FakeEnemy), 1, new Dictionary<string, object?> { ["range"] = 10 });
        version.Should().Be(3);
        data["alertRange"].Should().Be(20.0);
    }
}
