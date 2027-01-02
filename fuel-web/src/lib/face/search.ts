import "server-only";
import { RekognitionClient, SearchFacesByImageCommand } from "@aws-sdk/client-rekognition";
import { faceConfig } from "./config";
import type { Candidate } from "./verify";

export async function searchFaces(image: Uint8Array): Promise<Candidate[]> {
  const { region, collectionId, credentials } = faceConfig();
  const client = new RekognitionClient({ region, credentials });
  const result = await client.send(
    new SearchFacesByImageCommand({
      CollectionId: collectionId,
      Image: { Bytes: image },
      FaceMatchThreshold: 80, // lower than the pass mark, so near misses show a score
      MaxFaces: 5,
    }),
  );
  return (result.FaceMatches ?? []).flatMap((m) =>
    m.Face?.FaceId ? [{ faceId: m.Face.FaceId, similarity: m.Similarity ?? 0 }] : [],
  );
}
