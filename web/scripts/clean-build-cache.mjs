/**
 * Cleans all build caches and generated outputs for a full clean rebuild.
 *
 * Removes:
 *   - Nx task runner cache (.nx/cache)
 *   - Prebuilt declaration tree (.dts-build)
 *   - Every package's generated dist/ directory (stale hashed chunks, old
 *     entry points and orphaned declaration files)
 *   - Legacy rollup-plugin-typescript2 caches (if any remain from prior builds)
 *
 * Usage: node ./scripts/clean-build-cache.mjs
 *   or:  yarn build:clean
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const workspaceDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packagesDir = path.join(workspaceDir, 'packages');

const removeDir = (dirPath) => {
    if (fs.existsSync(dirPath)) {
        fs.rmSync(dirPath, { recursive: true, force: true });
        return true;
    }
    return false;
};

let cleaned = 0;

const nxCacheDir = path.join(workspaceDir, '.nx', 'cache');
if (removeDir(nxCacheDir)) {
    console.log('  Removed .nx/cache');
    cleaned++;
}

const dtsPrebuildDir = path.join(workspaceDir, '.dts-build');
if (removeDir(dtsPrebuildDir)) {
    console.log('  Removed .dts-build');
    cleaned++;
}

const legacyCacheDirPatterns = ['.rpt2_cache', '.rts2_cache_cjs', '.rts2_cache_es', '.rts2_cache_umd'];

if (fs.existsSync(packagesDir)) {
    const packages = fs.readdirSync(packagesDir, { withFileTypes: true });
    let distCount = 0;
    for (const pkg of packages) {
        if (!pkg.isDirectory()) continue;

        const distPath = path.join(packagesDir, pkg.name, 'dist');
        if (removeDir(distPath)) {
            distCount++;
        }

        for (const cacheName of legacyCacheDirPatterns) {
            const cachePath = path.join(packagesDir, pkg.name, cacheName);
            if (removeDir(cachePath)) {
                console.log(`  Removed legacy cache packages/${pkg.name}/${cacheName}`);
                cleaned++;
            }
        }
    }
    if (distCount > 0) {
        console.log(`  Removed dist/ from ${distCount} package${distCount === 1 ? '' : 's'}`);
        cleaned += distCount;
    }
}

if (cleaned === 0) {
    console.log('No caches to clean.');
} else {
    console.log(`Cleaned ${cleaned} cache director${cleaned === 1 ? 'y' : 'ies'}.`);
}
