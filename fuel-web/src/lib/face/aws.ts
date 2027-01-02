import "server-only";
import {
  DeleteFacesCommand,
  DetectFacesCommand,
  IndexFacesCommand,
  RekognitionClient,
} from "@aws-sdk/client-rekognition";
import { DeleteObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { faceConfig } from "./config";
import type { FaceCloud } from "./types";

// Private uploads only: same bucket as /api/upload, but no URL is ever built.
export function createFaceCloud(): FaceCloud {
  const { region, s3Region, bucket, credentials } = faceConfig();
  const rekognition = new RekognitionClient({ region, credentials });
  const s3 = new S3Client({ region: s3Region, credentials });

  return {
    async detectFaces(image) {
      const result = await rekognition.send(
        new DetectFacesCommand({ Image: { Bytes: image }, Attributes: ["DEFAULT", "FACE_OCCLUDED"] }),
      );
      return (result.FaceDetails ?? []).map((f) => ({
        confidence: f.Confidence ?? 0,
        width: f.BoundingBox?.Width ?? 0,
        height: f.BoundingBox?.Height ?? 0,
        yaw: f.Pose?.Yaw ?? 0,
        pitch: f.Pose?.Pitch ?? 0,
        roll: f.Pose?.Roll ?? 0,
        brightness: f.Quality?.Brightness ?? 0,
        sharpness: f.Quality?.Sharpness ?? 0,
        occluded: f.FaceOccluded?.Value === true && (f.FaceOccluded.Confidence ?? 0) > 90,
      }));
    },

    async indexFace(collectionId, image, externalImageId) {
      const result = await rekognition.send(
        new IndexFacesCommand({
          CollectionId: collectionId,
          Image: { Bytes: image },
          ExternalImageId: externalImageId,
          MaxFaces: 1,
          QualityFilter: "HIGH",
          DetectionAttributes: [],
        }),
      );
      return (result.FaceRecords ?? []).flatMap((r) => (r.Face?.FaceId ? [r.Face.FaceId] : []));
    },

    async deleteFace(collectionId, faceId) {
      const result = await rekognition.send(
        new DeleteFacesCommand({ CollectionId: collectionId, FaceIds: [faceId] }),
      );
      if (result.UnsuccessfulFaceDeletions?.some((f) => !f.Reasons?.includes("FACE_NOT_FOUND"))) {
        throw new Error("Face deletion failed");
      }
    },

    async putImage(key, image) {
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: image,
          ContentType: "image/jpeg",
          ServerSideEncryption: "AES256",
        }),
      );
    },

    async deleteImage(key) {
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
  };
}
