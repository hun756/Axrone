import { describe, expect, it } from 'vitest';
import { Component, Entity, script, World } from '@axrone/ecs-runtime';
import { GizmoRecorder, ScriptRuntimeSystem } from '../scripting/script-runtime-system';

@script({ scriptName: 'GizmoActor' })
class GizmoActor extends Component {
    onDrawGizmos(gizmos: GizmoRecorder): void {
        gizmos.setColor('#00ff00');
        gizmos.drawLine({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
    }

    onDrawGizmosSelected(gizmos: GizmoRecorder): void {
        gizmos.setColor('#ff0000');
        gizmos.drawWireSphere({ x: 0, y: 0, z: 0 }, 2);
    }
}

describe('ScriptRuntimeSystem & GizmoRecorder', () => {
    it('auto-binds entities on beforeUpdate and collects gizmo commands', () => {
        const world = new World({ GizmoActor });
        const entity = new Entity(world, { name: 'actor' });
        entity.addComponent(GizmoActor);

        const system = new ScriptRuntimeSystem(world);
        system.beforeUpdate({} as any);
        system.fixedUpdate({ fixedDelta: 16 } as any);

        const recorder = new GizmoRecorder();
        const unselectedCmds = recorder.collect(world.getAllEntities(), null);
        expect(unselectedCmds.length).toBe(1);
        expect(unselectedCmds[0].kind).toBe('line');

        const selectedCmds = recorder.collect(world.getAllEntities(), entity);
        expect(selectedCmds.length).toBe(2);
        expect(selectedCmds[1].kind).toBe('wireSphere');

        system.dispose();
    });
});
