import { errors, FaceError } from "./errors";
import { assertUsableFace } from "./service";
import type { DetectedFace, FaceRow } from "./types";

export const MATCH_THRESHOLD = 95;

export type Candidate = { faceId: string; similarity: number };

export type VerifyDeps = {
  row: FaceRow | null;
  collectionId: string;
  detectFaces(image: Uint8Array): Promise<DetectedFace[]>;
  searchFaces(image: Uint8Array): Promise<Candidate[]>;
};

/** Is this photo the enrolled face of the logged-in member? */
export async function verifyFace(deps: VerifyDeps, image: Uint8Array) {
  const { row } = deps;
  if (row?.status !== "ACTIVE" || !row.faceId) {
    throw new FaceError("NOT_ENROLLED", 409, "Register your face first.");
  }
  if (row.collectionId !== deps.collectionId) {
    throw new FaceError("WRONG_COLLECTION", 409, "Your face was registered in another environment. Register again.");
  }
  if (image[0] !== 0xff || image[1] !== 0xd8) throw errors.fileType();

  assertUsableFace(await deps.detectFaces(image));
  const candidates = await deps.searchFaces(image);

  // Our database, not AWS, decides whose face a FaceId is.
  const own = candidates.find((c) => c.faceId === row.faceId);
  const best = [...candidates].sort((a, b) => b.similarity - a.similarity)[0];
  const matched = !!own && own === best && own.similarity >= MATCH_THRESHOLD;

  return {
    matched,
    similarity: own ? Math.round(own.similarity * 100) / 100 : null,
    // A flag only: never reveal who else matched.
    closerToSomeoneElse: !!best && best.faceId !== row.faceId,
  };
}
