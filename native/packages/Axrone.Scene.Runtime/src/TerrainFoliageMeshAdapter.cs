namespace Axrone.Scene.Runtime;

using Axrone.Scene.Assets;
using Axrone.Terrain;

/// <summary>
/// Converts a scattered foliage batch mesh (<see cref="TerrainMeshData"/>) into the
/// scene P3N3T2 interleaved vertex layout used by terrain chunk meshes.
/// </summary>
public static class TerrainFoliageMeshAdapter
{
    /// <summary>Interleaved scene vertex stride in bytes.</summary>
    public const int VertexStride = 32;

    private const int PositionOffset = 0;
    private const int NormalOffset = 12;
    private const int UvOffset = 24;

    /// <summary>Builds a scene mesh definition from a foliage batch mesh.</summary>
    /// <param name="id">Mesh asset id.</param>
    /// <param name="mesh">Foliage batch mesh data.</param>
    /// <returns>A scene mesh definition with computed bounds when positions are valid.</returns>
    /// <exception cref="TerrainException">The mesh is empty or inconsistent.</exception>
    public static SceneMeshDefinition Create(SceneAssetId<MeshAssetTag> id, TerrainMeshData mesh)
    {
        ArgumentNullException.ThrowIfNull(mesh);
        if (mesh.VertexCount == 0 || mesh.Indices.Length % 3 != 0)
        {
            throw new TerrainException(
                "Foliage mesh requires vertices and triangle indices.",
                TerrainErrorCode.ValidationFailed);
        }

        var vertices = new byte[mesh.VertexCount * VertexStride];
        Span<float> packed = MemoryMarshal.Cast<byte, float>(vertices.AsSpan());
        for (var index = 0; index < mesh.VertexCount; index++)
        {
            int offset = index * 8;
            int source = index * 3;
            int uvSource = index * 2;
            packed[offset] = mesh.Positions[source];
            packed[offset + 1] = mesh.Positions[source + 1];
            packed[offset + 2] = mesh.Positions[source + 2];
            packed[offset + 3] = mesh.Normals[source];
            packed[offset + 4] = mesh.Normals[source + 1];
            packed[offset + 5] = mesh.Normals[source + 2];
            packed[offset + 6] = mesh.Uvs[uvSource];
            packed[offset + 7] = mesh.Uvs[uvSource + 1];
        }

        var indices = new byte[mesh.Indices.Length * sizeof(uint)];
        mesh.Indices.AsSpan().CopyTo(MemoryMarshal.Cast<byte, uint>(indices.AsSpan()));

        SceneVertexAttribute[] attributes =
        [
            new SceneVertexAttribute(SceneMeshSemantic.Position, 3, PositionOffset, VertexStride),
            new SceneVertexAttribute(SceneMeshSemantic.Normal, 3, NormalOffset, VertexStride),
            new SceneVertexAttribute(SceneMeshSemantic.Uv0, 2, UvOffset, VertexStride),
        ];

        var definition = new SceneMeshDefinition(
            id,
            vertices,
            attributes,
            mesh.VertexCount,
            indices,
            SceneIndexFormat.UInt32,
            mesh.Indices.Length,
            SceneMeshTopology.Triangles);

        return SceneMeshBounds.TryCompute(definition, out BoundingSphere3 bounds)
            ? new SceneMeshDefinition(
                id,
                vertices,
                attributes,
                mesh.VertexCount,
                indices,
                SceneIndexFormat.UInt32,
                mesh.Indices.Length,
                SceneMeshTopology.Triangles,
                bounds)
            : definition;
    }
}
