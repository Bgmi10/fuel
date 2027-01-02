export type FaceStatus = "PENDING" | "ACTIVE" | "FAILED" | "DELETION_PENDING";

export type FaceRow = {
  status: FaceStatus;
  faceId: string | null;
  collectionId: string | null;
  s3ObjectKey: string | null;
  enrolledAt: Date | null;
};

export type CleanupItem = {
  faceId: string | null;
  collectionId: string;
  s3ObjectKey: string | null;
};

export interface FaceStore {
  isMemberAllowed(memberId: string): Promise<boolean>;
  get(memberId: string): Promise<FaceRow | null>;
  /** Returns a lock token, or null if another request holds the lock. */
  lock(memberId: string, consentVersion: string): Promise<string | null>;
  /** Returns false if the lock was lost. */
  commit(
    memberId: string,
    token: string,
    data: { faceId: string; collectionId: string; s3ObjectKey: string; consentVersion: string },
  ): Promise<boolean>;
  unlock(memberId: string, token: string): Promise<void>;
  markDeletionPending(memberId: string, token: string): Promise<void>;
  remove(memberId: string, token: string): Promise<void>;
  addCleanup(memberId: string, item: CleanupItem): Promise<void>;
  listCleanup(memberId: string): Promise<(CleanupItem & { id: string })[]>;
  removeCleanup(id: string): Promise<void>;
}

export type DetectedFace = {
  confidence: number;
  width: number; // fraction of image width
  height: number; // fraction of image height
  yaw: number;
  pitch: number;
  roll: number;
  brightness: number;
  sharpness: number;
  occluded: boolean;
};

export interface FaceCloud {
  detectFaces(image: Uint8Array): Promise<DetectedFace[]>;
  /** Returns the FaceIds that were indexed. */
  indexFace(collectionId: string, image: Uint8Array, externalImageId: string): Promise<string[]>;
  deleteFace(collectionId: string, faceId: string): Promise<void>;
  putImage(key: string, image: Uint8Array): Promise<void>;
  deleteImage(key: string): Promise<void>;
}
