import { describe, expect, it } from 'vitest';
import {
    AssetRef,
    Component,
    getRegisteredScriptSystems,
    migrateComponentData,
    registerScriptMigrations,
    script,
    scriptSystem,
} from '../index';

@script({ scriptName: 'MigratedEnemy' })
class MigratedEnemy extends Component {}

@scriptSystem({
    name: 'TestBulletSystem',
    phase: 'gameplay',
    query: [MigratedEnemy],
})
class TestBulletSystem {}

describe('Advanced scripting helpers (AssetRef, migrations, @scriptSystem)', () => {
    it('supports AssetRef preload with AbortSignal cancellation', async () => {
        const ref = new AssetRef<{ readonly name: string }>({
            id: 'prefab/bullet',
            kind: 'prefab',
            loader: async (id) => ({ name: id }),
        });

        expect(ref.isLoaded).toBe(false);
        const loaded = await ref.preload();
        expect(loaded.name).toBe('prefab/bullet');
        expect(ref.isLoaded).toBe(true);

        const controller = new AbortController();
        controller.abort();
        const abortedRef = new AssetRef<string>({
            id: 'prefab/aborted',
            kind: 'prefab',
            loader: async (id) => id,
        });
        await expect(abortedRef.preload({ signal: controller.signal })).rejects.toThrow(/aborted/i);
    });

    it('migrates component data sequentially across schema versions', () => {
        registerScriptMigrations(MigratedEnemy, 3, {
            1: (raw) => ({ ...raw, chaseRange: raw.range ?? 10 }),
            2: (raw) => ({ ...raw, alertRange: Number(raw.chaseRange) * 1.5 }),
        });

        const result = migrateComponentData(MigratedEnemy, 1, { range: 12 });
        expect(result.version).toBe(3);
        expect(result.data.chaseRange).toBe(12);
        expect(result.data.alertRange).toBe(18);
    });

    it('registers @scriptSystem metadata', () => {
        const found = getRegisteredScriptSystems().find((s) => s.name === 'TestBulletSystem');
        expect(found).toBeDefined();
        expect(found?.systemClass).toBe(TestBulletSystem);
    });
});
