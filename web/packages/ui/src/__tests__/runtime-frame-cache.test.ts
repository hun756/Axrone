import { describe, expect, it } from 'vitest';
import { UIRuntime } from '../runtime';

describe('UIRuntime frame command cache', () => {
    it('returns the cached frame when nothing changed and rebuilds after a patch', () => {
        const runtime = new UIRuntime({ width: 800, height: 600 });
        const widget = runtime.createWidget({
            layout: { width: 100, height: 50 },
            style: { background: '#ff0000ff' },
        });
        runtime.appendChild(runtime.root, widget);

        const frame1 = runtime.commit();
        const frame2 = runtime.commit();
        expect(frame2).toBe(frame1);
        expect(frame2.metrics.renderCount).toBeGreaterThan(0);

        runtime.updateWidget(widget, { layout: { width: 200 } });
        const frame3 = runtime.commit();
        expect(frame3).not.toBe(frame1);
        expect(frame3.commands[0]?.kind).toBe('quad');
        expect((frame3.commands[0] as { width: number }).width).toBe(200);
    });

    it('invalidates on viewport change, content offset and translation', () => {
        const runtime = new UIRuntime({ width: 800, height: 600 });
        const widget = runtime.createWidget({ layout: { width: 100, height: 50 } });
        runtime.appendChild(runtime.root, widget);

        const frame1 = runtime.commit();
        expect(runtime.commit()).toBe(frame1);

        runtime.setContentOffset(widget, 5, 10);
        expect(runtime.commit()).not.toBe(frame1);

        const frame2 = runtime.commit();
        runtime.translateWidgetBox(widget, 2, 3);
        expect(runtime.commit()).not.toBe(frame2);

        const frame3 = runtime.commit();
        runtime.setViewport(1024, 768);
        expect(runtime.commit()).not.toBe(frame3);
    });
});
