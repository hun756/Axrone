using System.Collections.Generic;

namespace Axrone.GameLoop.Tests;

public class TaskSchedulerTests
{
    [Fact]
    public void Fires_Tasks_In_Fifo_Order_With_Payload()
    {
        TaskScheduler scheduler = new(tickMs: 4f, wheelSize: 32, ordering: TaskOrdering.Fifo);
        List<double> fired = new();
        ushort cb = scheduler.RegisterCallback((payload, _) => fired.Add(payload));

        scheduler.After(8f, cb, payload: 1);
        scheduler.After(8f, cb, payload: 2);
        scheduler.Step(8f);

        fired.Should().Equal(1, 2);
        scheduler.ActiveCount.Should().Be(0);
    }

    [Fact]
    public void Cancels_Stale_Handles_And_Scopes_Safely()
    {
        TaskScheduler scheduler = new(tickMs: 4f, wheelSize: 32);
        List<double> fired = new();
        ushort cb = scheduler.RegisterCallback((p, _) => fired.Add(p));

        TaskHandle h1 = scheduler.After(8f, cb, payload: 1);
        scheduler.Cancel(h1).Should().BeTrue();
        scheduler.Cancel(h1).Should().BeFalse();

        scheduler.After(8f, cb, payload: 2, scopeId: 99);
        scheduler.After(8f, cb, payload: 3, scopeId: 99);
        scheduler.After(8f, cb, payload: 4, scopeId: 50);

        scheduler.CancelScope(99).Should().Be(2);
        scheduler.Step(12f);
        fired.Should().Equal(4);
    }

    [Fact]
    public void HitStop_Freezes_Wheel_In_O1()
    {
        TaskScheduler scheduler = new(tickMs: 4f, wheelSize: 32);
        int count = 0;
        ushort cb = scheduler.RegisterCallback((_, _) => count++);

        scheduler.After(12f, cb);
        scheduler.HitStop(50f);

        scheduler.Step(40f);
        count.Should().Be(0);

        scheduler.Step(20f);
        count.Should().Be(0);

        scheduler.Step(12f);
        count.Should().Be(1);
    }
}
