# Axrone.Terrain — API Map

> Terrain data, deterministic noise, chunked runtime, sculpt/splat/foliage authoring, mesh building, simulation and streaming for the native engine.

- **Package:** `Axrone.Terrain` (`Axrone.Terrain.csproj`)
- **Public Types:** 92 unique public types
- **Format Contract:** `axrone.terrain/data` v1, `.wfz` v1 (`WFZ1`), `athl1:` holes, `atsp1:` splat, `athf1:` heights, `atfl1:` foliage density
- **Web Parity:** shared golden fixtures live under `tests/Fixtures/` and mirror `web/packages/terrain`

## Static Classes (20)

`ChunkStages`, `ShaperCorridor`, `ShaperStackEvaluator`, `TerrainBrushMath`, `TerrainChunkLayout`, `TerrainChunkLod`, `TerrainErosion`, `TerrainFoliageDensityCodec`, `TerrainFoliageMesh`, `TerrainHeightCodec`, `TerrainHeightmapDecoder`, `TerrainHoles`, `TerrainJobScheduler`, `TerrainLimits`, `TerrainMeshUpdater`, `TerrainNoiseGenerator`, `TerrainSplatCodec`, `TerrainSplatMath`, `TerrainValidation`, `WfzCodec`

## Sealed / Concrete Classes (23)

`CorridorCarveOptions`, `ShaperStackDocument`, `TerrainBiomeField`, `TerrainBiomeTile`, `TerrainChunkEngine`, `TerrainChunkEngineOptions`, `TerrainDataDocument`, `TerrainDeltaHistory`, `TerrainDeltaStroke`, `TerrainEngine`, `TerrainEngineOptions`, `TerrainException`, `TerrainFoliageSourceMesh`, `TerrainFrameProfiler`, `TerrainHeightfieldSource`, `TerrainHeightmap`, `TerrainLodGrid`, `TerrainLodTileData`, `TerrainMeshData`, `TerrainNoiseField`, `TerrainVertexMesh`, `WorldSectorGrid`, `WorldSectorStreamingPlan`

## Interfaces (4)

`IChunkLifecyclePolicy`, `IChunkStage`, `ISurfaceEvaluator`, `ITerrainSurface`

## Enums (8)

`ShaperBlendMode`, `TerrainBrushKind`, `TerrainBrushShape`, `TerrainChunkState`, `TerrainDeltaChannel`, `TerrainErrorCode`, `TerrainLodLevel`, `TerrainSourceKind`

## Record Structs (27)

`CorridorControlPoint`, `GridCoord`, `HeightExtent`, `HydraulicErosionOptions`, `SplatWeights`, `TerrainBiomeCullPlane`, `TerrainBiomeTileBounds`, `TerrainBiomeVisibleBatch`, `TerrainBrushOptions`, `TerrainChunkCoord`, `TerrainChunkHit`, `TerrainChunkInfo`, `TerrainDescriptor`, `TerrainFoliageInstance`, `TerrainFoliageLayer`, `TerrainFrameSample`, `TerrainLayer`, `TerrainLodFrameStats`, `TerrainLodTileBounds`, `TerrainMeshRegionRange`, `TerrainNoiseOptions`, `TerrainProfilerSummary`, `TerrainStatistics`, `ThermalErosionOptions`, `WfzHeader`, `WorldPosition2D`, `WorldSectorCoord`

## Structs (10)

`FastFbmSurfaceEvaluator`, `HeightsPopulated`, `Materialized`, `NoOpLifecyclePolicy`, `NormalsComputed`, `SeededNoiseSurface`, `TerrainChunkHeader`, `TerrainEngineBuilder`, `TerrainVertex`, `Uninitialized`

## Module Map

| Area | Source files |
|---|---|
| Core & descriptors | `TerrainDescriptor.cs`, `TerrainLimits.cs`, `TerrainException.cs`, `TerrainMath.cs`, `TerrainOptions.cs`, `TerrainLayers.cs`, `TerrainHeightmap.cs`, `TerrainHeightfield.cs` |
| Generation & codecs | `TerrainNoiseGenerator.cs`, `TerrainNoiseField.cs`, `FastFbmSurfaceEvaluator.cs`, `TerrainHeightCodec.cs`, `TerrainHeightmapDecoder.cs`, `TerrainSplatCodec.cs`, `TerrainFoliageDensityCodec.cs`, `WfzCodec.cs`, `TerrainHoles.cs` |
| Authoring & simulation | `TerrainChunkEngine.Editing.cs`, `TerrainBrushMath.cs`, `ShaperStack.cs`, `ShaperCorridor.cs`, `TerrainErosion.cs`, `TerrainJobScheduler.cs`, `TerrainSplatMath.cs`, `TerrainFoliageMesh.cs` |
| Runtime & streaming | `Chunks/TerrainChunkEngine*.cs`, `ChunkPipeline.cs`, `TerrainPolicies.cs`, `TerrainMeshUpdater.cs`, `TerrainLodGrid.cs`, `TerrainBiomeField.cs`, `WorldSectorGrid.cs`, `TerrainDeltaHistory.cs`, `TerrainFrameProfiler.cs` |
| Assets | `TerrainDataDocument.cs`, `TerrainMeshData.cs`, `TerrainVertexMesh.cs` |
