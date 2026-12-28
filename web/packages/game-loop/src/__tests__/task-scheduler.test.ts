import { describe, expect, it } from 'vitest';
import { TaskPriorityLevel, TaskScheduler } from '../index';

describe('TaskScheduler (Hierarchical Timing Wheel)', () => {
    it('fires single and repeating zero-closure tasks with exact payload', () => {
        const scheduler = new TaskScheduler({ tickMs: 4, wheelSize: 32 });
        const events: number[] = [];

        const cb = scheduler.registerCallback((payload) => {
            events.push(payload);
        });

        scheduler.after(12, cb, { payload: 42 });
        scheduler.after(8, cb, { payload: 7, repeat: 3, intervalMs: 8 });

        scheduler.step(8);
        expect(events).toEqual([7]);

        scheduler.step(4);
        expect(events).toEqual([7, 42]);

        scheduler.step(4);
        expect(events).toEqual([7, 42, 7]);

        scheduler.step(8);
        expect(events).toEqual([7, 42, 7, 7]);
        expect(scheduler.activeCount).toBe(0);
    });

    it('handles multi-revolution delays and generational handle cancellation safely', () => {
        const scheduler = new TaskScheduler({ tickMs: 4, wheelSize: 16 });
        const fired: number[] = [];
        const cb = scheduler.registerCallback((p) => fired.push(p));

        const h1 = scheduler.after(120, cb, { payload: 1 });
        expect(scheduler.cancel(h1)).toBe(true);
        // Stale cancel must return false
        expect(scheduler.cancel(h1)).toBe(false);

        scheduler.after(120, cb, { payload: 2 });
        scheduler.step(130);
        expect(fired).toEqual([2]);
    });

    it('cancels all tasks in a scope in one pass', () => {
        const scheduler = new TaskScheduler({ tickMs: 4, wheelSize: 32 });
        const fired: number[] = [];
        const cb = scheduler.registerCallback((p) => fired.push(p));

        scheduler.after(10, cb, { scopeId: 99, payload: 1 });
        scheduler.after(10, cb, { scopeId: 99, payload: 2 });
        scheduler.after(10, cb, { scopeId: 50, payload: 3 });

        expect(scheduler.cancelScope(99)).toBe(2);
        scheduler.step(20);
        expect(fired).toEqual([3]);
    });

    it('freezes the entire wheel in O(1) during hit-stop', () => {
        const scheduler = new TaskScheduler({ tickMs: 4, wheelSize: 32 });
        let count = 0;
        const cb = scheduler.registerCallback(() => {
            count += 1;
        });

        scheduler.after(12, cb);
        scheduler.hitStop(50);

        scheduler.step(40);
        expect(count).toBe(0);

        scheduler.step(20); // Hit-stop finishes cleanly without carrying excess into wheel
        expect(count).toBe(0);

        scheduler.step(12);
        expect(count).toBe(1);
    });

    it('defers non-critical tasks when frame budget is exceeded', () => {
        let fakeNow = 0;
        const scheduler = new TaskScheduler({
            tickMs: 4,
            wheelSize: 32,
            frameBudgetMs: 2,
            now: () => fakeNow,
        });

        const fired: string[] = [];
        const criticalCb = scheduler.registerCallback(() => {
            fired.push('critical');
            fakeNow += 5; // Exhaust frame budget
        });
        const aiCb = scheduler.registerCallback((id) => {
            fired.push(`ai-${id}`);
            fakeNow += 1;
        });

        scheduler.after(4, criticalCb, { priority: TaskPriorityLevel.Critical });
        scheduler.after(4, aiCb, { priority: TaskPriorityLevel.AI, payload: 1 });
        scheduler.after(4, aiCb, { priority: TaskPriorityLevel.AI, payload: 2 });

        scheduler.step(4);
        expect(fired).toEqual(['critical']);
        expect(scheduler.getStats().deferredCount).toBe(2);

        // Next frame executes deferred tasks within budget (FIFO insertion order by default)
        scheduler.step(0);
        expect(fired).toEqual(['critical', 'ai-1', 'ai-2']);
        expect(scheduler.getStats().deferredCount).toBe(0);
    });
});
