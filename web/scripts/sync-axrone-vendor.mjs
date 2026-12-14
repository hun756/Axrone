/**
 * Syncs built `@axrone/*` packages into a consumer project's vendor directory.
 *
 * Replaces hand-copied `file:` directories with one deterministic, verifiable
 * sync:
 *   - copies only `package.json` + `dist/` from packages that were built
 *   - resolves the transitive `@axrone/*` dependency closure for the requested
 *     packages (or every built package with `--all`)
 *   - writes `axrone-vendor-manifest.json` with per-package content hashes
 *   - `--check` verifies an existing vendor directory matches the current
 *     workspace build without modifying anything (CI friendly)
 *
 * Usage:
 *   node ./scripts/sync-axrone-vendor.mjs --target ../consumer/vendor/axrone --all
 *   node ./scripts/sync-axrone-vendor.mjs --target ./vendor/axrone --packages @axrone/scene-runtime,@axrone/scene-3d
 *   node ./scripts/sync-axrone-vendor.mjs --target ./vendor/axrone --all --check
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const workspaceDir = path.resolve(scriptDir, '..');
const packagesDir = path.join(workspaceDir, 'packages');
const MANIFEST_NAME = 'axrone-vendor-manifest.json';

const parseArgs = (argv) => {
    const options = { target: null, packages: [], all: false, check: false, help: false };
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];
        if (arg === '--all') {
            options.all = true;
        } else if (arg === '--check') {
            options.check = true;
        } else if (arg === '--target') {
            options.target = argv[++index] ?? null;
        } else if (arg.startsWith('--target=')) {
            options.target = arg.slice('--target='.length);
        } else if (arg === '--packages') {
            const value = argv[++index] ?? '';
            options.packages.push(
                ...value.split(',').map((entry) => entry.trim()).filter(Boolean)
            );
        } else if (arg.startsWith('--packages=')) {
            const value = arg.slice('--packages='.length);
            options.packages.push(
                ...value.split(',').map((entry) => entry.trim()).filter(Boolean)
            );
        } else if (arg === '--help' || arg === '-h') {
            options.help = true;
        } else {
            throw new Error(`Unknown argument: ${arg}`);
        }
    }
    return options;
};

const usage = () => {
    console.log(
        [
            'Usage: node ./scripts/sync-axrone-vendor.mjs --target <dir> (--all | --packages @axrone/a,@axrone/b) [--check]',
            '',
            '  --target <dir>   Destination vendor directory (one subdirectory per package).',
            '  --all            Include every workspace package that has a built dist/.',
            '  --packages list  Include the listed packages and their @axrone/* dependency closure.',
            '  --check          Verify the target matches the workspace build without writing.',
        ].join('\n')
    );
};

const loadWorkspacePackages = () => {
    const packages = new Map();
    for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const pkgDir = path.join(packagesDir, entry.name);
        const packageJsonPath = path.join(pkgDir, 'package.json');
        if (!fs.existsSync(packageJsonPath)) continue;
        const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
        if (!packageJson.name?.startsWith('@axrone/')) continue;
        packages.set(packageJson.name, {
            name: packageJson.name,
            dirName: entry.name,
            pkgDir,
            distDir: path.join(pkgDir, 'dist'),
            packageJson,
        });
    }
    return packages;
};

const resolveSelection = (allPackages, options) => {
    if (options.all) {
        return [...allPackages.values()].sort((left, right) =>
            left.name.localeCompare(right.name)
        );
    }
    if (options.packages.length === 0) {
        throw new Error('Specify --all or --packages <@axrone/pkg,@axrone/pkg>.');
    }

    const selected = new Map();
    const queue = [...options.packages];
    while (queue.length > 0) {
        const name = queue.shift();
        if (selected.has(name)) continue;
        const pkg = allPackages.get(name);
        if (!pkg) {
            throw new Error(`Unknown workspace package: ${name}`);
        }
        selected.set(name, pkg);
        const deps = {
            ...(pkg.packageJson.dependencies ?? {}),
            ...(pkg.packageJson.peerDependencies ?? {}),
            ...(pkg.packageJson.optionalDependencies ?? {}),
        };
        for (const dependency of Object.keys(deps)) {
            if (allPackages.has(dependency)) {
                queue.push(dependency);
            }
        }
    }

    return [...selected.values()].sort((left, right) => left.name.localeCompare(right.name));
};

const collectFiles = (rootDir, relativeDir = '') => {
    const files = [];
    const current = path.join(rootDir, relativeDir);
    if (!fs.existsSync(current)) {
        return files;
    }
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name)
    )) {
        const relativePath = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
            files.push(...collectFiles(rootDir, relativePath));
        } else if (entry.isFile()) {
            files.push(relativePath);
        }
    }
    return files;
};

const vendorEntriesFor = (pkg) => [
    'package.json',
    ...collectFiles(pkg.distDir).map((relativePath) => `dist/${relativePath}`),
];

const hashVendorEntries = (packageDir, files) => {
    const hash = crypto.createHash('sha256');
    let byteLength = 0;
    for (const relativePath of files) {
        const content = fs.readFileSync(path.join(packageDir, relativePath));
        hash.update(relativePath.replace(/\\/g, '/'));
        hash.update('\0');
        hash.update(content);
        hash.update('\0');
        byteLength += content.byteLength;
    }
    return { sha256: hash.digest('hex'), byteLength };
};

const assertBuilt = (selection) => {
    const missing = selection
        .filter((pkg) => !fs.existsSync(path.join(pkg.distDir, 'index.mjs')))
        .map((pkg) => pkg.name);
    if (missing.length > 0) {
        throw new Error(
            `Missing build output for: ${missing.join(', ')}. Run "pnpm run build" first.`
        );
    }
};

const writeVendor = (targetDir, selection) => {
    assertBuilt(selection);
    const stagingDir = `${targetDir}.tmp-${process.pid}`;
    fs.rmSync(stagingDir, { recursive: true, force: true });
    fs.mkdirSync(stagingDir, { recursive: true });

    const manifest = { schemaVersion: 1, packages: {} };

    try {
        for (const pkg of selection) {
            const packageVendorDir = path.join(stagingDir, pkg.dirName);
            fs.mkdirSync(packageVendorDir, { recursive: true });
            fs.copyFileSync(
                path.join(pkg.pkgDir, 'package.json'),
                path.join(packageVendorDir, 'package.json')
            );
            fs.cpSync(pkg.distDir, path.join(packageVendorDir, 'dist'), { recursive: true });

            const files = vendorEntriesFor(pkg);
            const { sha256, byteLength } = hashVendorEntries(pkg.pkgDir, files);
            manifest.packages[pkg.name] = {
                dir: pkg.dirName,
                version: pkg.packageJson.version ?? '0.0.0',
                fileCount: files.length,
                byteLength,
                sha256,
            };
        }

        fs.writeFileSync(
            path.join(stagingDir, MANIFEST_NAME),
            JSON.stringify(manifest, null, 2) + '\n',
            'utf8'
        );

        fs.rmSync(targetDir, { recursive: true, force: true });
        fs.mkdirSync(path.dirname(targetDir), { recursive: true });
        fs.renameSync(stagingDir, targetDir);
    } catch (error) {
        fs.rmSync(stagingDir, { recursive: true, force: true });
        throw error;
    }

    return manifest;
};

const checkVendor = (targetDir, selection) => {
    assertBuilt(selection);
    const problems = [];
    const manifestPath = path.join(targetDir, MANIFEST_NAME);
    if (!fs.existsSync(manifestPath)) {
        return [`Missing manifest: ${manifestPath}`];
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

    for (const pkg of selection) {
        const expected = manifest.packages?.[pkg.name];
        if (!expected) {
            problems.push(`${pkg.name}: missing from vendor manifest`);
            continue;
        }

        const workspaceFiles = vendorEntriesFor(pkg);
        const workspaceHash = hashVendorEntries(pkg.pkgDir, workspaceFiles).sha256;
        if (workspaceHash !== expected.sha256) {
            problems.push(`${pkg.name}: vendor manifest is stale against the workspace build`);
        }

        const vendorDir = path.join(targetDir, expected.dir ?? pkg.dirName);
        if (!fs.existsSync(vendorDir)) {
            problems.push(`${pkg.name}: vendored directory is missing`);
            continue;
        }
        const vendorFiles = collectFiles(vendorDir);
        const expectedSet = new Set(workspaceFiles);
        for (const relativePath of vendorFiles) {
            if (!expectedSet.has(relativePath)) {
                problems.push(`${pkg.name}: stale vendored file ${relativePath}`);
            }
        }
        const presentSet = new Set(vendorFiles);
        let missingFile = false;
        for (const relativePath of workspaceFiles) {
            if (!presentSet.has(relativePath)) {
                missingFile = true;
                problems.push(`${pkg.name}: missing vendored file ${relativePath}`);
            }
        }
        if (missingFile) continue;

        const vendorHash = hashVendorEntries(vendorDir, workspaceFiles).sha256;
        if (vendorHash !== workspaceHash) {
            problems.push(`${pkg.name}: vendored content differs from the workspace build`);
        }
    }
    return problems;
};

const main = () => {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
        usage();
        return;
    }
    if (!options.target) {
        usage();
        throw new Error('--target is required.');
    }

    const targetDir = path.resolve(process.cwd(), options.target);
    const packagesRoot = path.resolve(packagesDir) + path.sep;
    if (`${targetDir}${path.sep}`.startsWith(packagesRoot)) {
        throw new Error('Refusing to write a vendor directory inside the workspace packages/.');
    }

    const allPackages = loadWorkspacePackages();
    const selection = resolveSelection(allPackages, options);

    if (options.check) {
        const problems = checkVendor(targetDir, selection);
        if (problems.length > 0) {
            console.error('Vendor sync check failed:');
            for (const problem of problems) {
                console.error(`  - ${problem}`);
            }
            process.exitCode = 1;
            return;
        }
        console.log(`Vendor sync check passed (${selection.length} packages, ${targetDir}).`);
        return;
    }

    const manifest = writeVendor(targetDir, selection);
    const totalBytes = Object.values(manifest.packages).reduce(
        (total, entry) => total + entry.byteLength,
        0
    );
    console.log(
        `Synced ${selection.length} package(s) to ${targetDir} (${(totalBytes / 1024 / 1024).toFixed(2)} MB).`
    );
};

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    try {
        main();
    } catch (error) {
        console.error(`sync-axrone-vendor failed: ${error instanceof Error ? error.message : error}`);
        process.exitCode = 1;
    }
}
