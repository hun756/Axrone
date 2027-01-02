# Web ↔ Native Terrain Parity Contract

This document records the shared terrain contract between `@axrone/terrain` (+ `@axrone/scene-runtime` terrain modules) and `Axrone.Terrain` (+ `Axrone.Scene.Runtime` terrain modules).

## Shared Data Contract

| Contract | Web source | Native source | Golden fixture |
|---|---|---|---|
| Terrain data document `.terrain.json` (`axrone.terrain/data` v1) | `web/packages/terrain/src/asset/terrain-data.ts` | `native/packages/Axrone.Terrain/src/TerrainDataDocument.cs` | `web-terrain-v1.terrain.json` |
| WFZ v1 heightfield codec (`WFZ1`) | `web/packages/terrain/src/codec/wfz-codec.ts` | `native/packages/Axrone.Terrain/src/WfzCodec.cs` | `web-wfz1-golden.json` |
| Hole mask (`athl1:`) | `web/packages/terrain/src/holes/terrain-holes.ts` | `native/packages/Axrone.Terrain/src/TerrainHoles.cs` | embedded in terrain fixture |
| Shaper stack journal (`axrone.worldfield/shaper` v1) | `web/packages/terrain/src/shaper/shaper-stack.ts` | `native/packages/Axrone.Terrain/src/ShaperStack.cs` | embedded in terrain fixture |
| Splat / heights / foliage density codecs | `splat/`, `sculpt/`, `foliage/` | `TerrainSplatCodec.cs`, `TerrainHeightCodec.cs`, `TerrainFoliageDensityCodec.cs` | round-trip tests |

Layer metadata fields: `id`, `name`, `textureAsset`, `tiling`, `normalTextureAsset`, `ormTextureAsset`, `heightTextureAsset`, `normalStrength`, `tintHex`, `roughness`, `blendContrast`.

Foliage metadata fields: `id`, `name`, `meshAsset`, `density`, `minScale`, `maxScale`, `alignToNormal`, `maxSlopeDeg`, `tintHex`, `lod0Distance`, `lod1Distance`, `cullDistance`; document-level `foliageWindStrength`.

Brush alpha shapes shared by both engines: `smooth`, `cone`, `plateau`, `ridged`, `crater`, `terrace`, `erosion`, `square`.

## Capability Parity

| Capability | Web | Native |
|---|---|---|
| Heightmap, noise, continuous field surface, math/decoder | `TerrainHeightmap`, `TerrainNoiseField`, `generateNoiseHeightmap` | `TerrainHeightmap`, `TerrainNoiseField`, `TerrainNoiseGenerator`, `FastFbmSurfaceEvaluator` |
| Sculpt/splat/foliage brushes + alpha shapes | `applyTerrainBrushStamp`, `evaluateTerrainBrushShapeWeight` | `TerrainChunkEngine.Apply*Brush`, `TerrainBrushMath` |
| Holes, splat, WFZ, shaper, erosion, delta, biome, LOD, sector, profiler | `holes/`, `splat/`, `codec/`, `shaper/`, `erosion/`, `history/`, `foliage/`, `tiles/`, `streaming/` | `TerrainHoles`, `TerrainSplatMath`, `WfzCodec`, `Shaper*`, `TerrainErosion`, `TerrainDeltaHistory`, `TerrainBiomeField`, `TerrainLodGrid`, `WorldSectorGrid`, `TerrainFrameProfiler` |
| Chunked editing / raycast / scatter | `TerrainChunkGrid` | `TerrainEngine<TSurface,TObserver>` |
| Off-main-thread jobs | `TerrainWorkerClient` (transferables) | `TerrainJobScheduler` (ThreadPool / Parallel.For) |
| Scene terrain runtime | `SceneTerrainRuntime`, `SceneFieldTileRuntime`, `Terrain` component | `SceneTerrainRuntime`, `SceneTerrainStreamingRuntime`, `SceneTerrainDocumentRuntime` |
| Splat / foliage rendering & PBR maps | `terrain-splat-shader.ts`, `terrain-foliage-shader.ts` (normal/ORM/tint/roughness) | `SceneTerrainSplatMaterialFactory`, `SceneTerrainFoliageMaterialFactory` |
| Golden fixtures | `web/packages/terrain/src/__tests__/fixtures/` | `native/packages/Axrone.Terrain/tests/Fixtures/` |

## Change Checklist

1. Any `.terrain.json`, `.wfz`, `athl1:` or shaper schema change updates both engines and the shared golden fixtures.
2. Any public export change regenerates `web/packages/terrain/API_MAP.md` and updates `native/packages/Axrone.Terrain/API_MAP.md`.
3. Any material/palette change keeps layer/foliage metadata and PBR binding parity across both material factories.
4. Performance changes keep the web perf-regression suite and native `TerrainPerformanceTests` budgets green.
