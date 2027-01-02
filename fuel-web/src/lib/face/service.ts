import { randomUUID } from "node:crypto";
import { errors } from "./errors";
import type { CleanupItem, DetectedFace, FaceCloud, FaceStore } from "./types";

export const CONSENT_VERSION = "2027-01-v1";
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

export type Deps = { store: FaceStore; cloud: FaceCloud; collectionId: string };

function assertJpeg(image: Uint8Array) {
  if (image.length > MAX_IMAGE_BYTES) throw errors.tooLarge();
  if (image.length < 4 || image[0] !== 0xff || image[1] !== 0xd8 || image[2] !== 0xff) {
    throw errors.fileType();
  }
}

export function assertUsableFace(faces: DetectedFace[]) {
  if (faces.length === 0) throw errors.noFace();
  if (faces.length > 1) throw errors.manyFaces();
  const f = faces[0];
  if (f.confidence < 95) throw errors.noFace();
  if (f.width < 0.2 || f.height < 0.25) throw errors.poor("Move closer to the camera.");
  if (f.occluded) throw errors.poor("Your face is partly covered. Remove masks or sunglasses.");
  if (Math.abs(f.yaw) > 20 || Math.abs(f.pitch) > 20 || Math.abs(f.roll) > 20) {
    throw errors.poor("Look straight at the camera and keep your head level.");
  }
  if (f.brightness < 35) throw errors.poor("It's too dark. Move to a brighter spot.");
  if (f.brightness > 95) throw errors.poor("It's too bright. Avoid strong light on your face.");
  if (f.sharpness < 30) throw errors.poor("The photo is blurry. Hold still and retake it.");
}

/** Deletes AWS data. Whatever fails is recorded for retry. Returns true if all gone. */
async function discard({ store, cloud }: Deps, memberId: string, item: CleanupItem) {
  const [face, image] = await Promise.allSettled([
    item.faceId ? cloud.deleteFace(item.collectionId, item.faceId) : Promise.resolve(),
    item.s3ObjectKey ? cloud.deleteImage(item.s3ObjectKey) : Promise.resolve(),
  ]);
  const left: CleanupItem = {
    collectionId: item.collectionId,
    faceId: face.status === "rejected" ? item.faceId : null,
    s3ObjectKey: image.status === "rejected" ? item.s3ObjectKey : null,
  };
  if (!left.faceId && !left.s3ObjectKey) return true;

  try {
    await store.addCleanup(memberId, left);
  } catch {
    // Last resort: identifiers only, never image data.
    console.error("[face] orphaned AWS data", { memberId, ...left });
  }
  return false;
}

async function retryCleanup(deps: Deps, memberId: string) {
  let clean = true;
  for (const { id, ...item } of await deps.store.listCleanup(memberId)) {
    // discard() records a fresh row for anything that still fails
    if (!(await discard(deps, memberId, item))) clean = false;
    await deps.store.removeCleanup(id);
  }
  return clean;
}

export async function getStatus({ store }: Deps, memberId: string) {
  const row = await store.get(memberId);
  // A replacement in progress keeps status ACTIVE, so the old face stays valid.
  return {
    status: row?.status ?? ("NOT_ENROLLED" as const),
    enrolledAt: row?.enrolledAt?.toISOString() ?? null,
  };
}

export async function enrollFace(
  deps: Deps,
  memberId: string, // from the session only
  image: Uint8Array,
  options: { consent: boolean; replace: boolean },
) {
  const { store, cloud, collectionId } = deps;
  if (!options.consent) throw errors.consent();
  assertJpeg(image);
  if (!(await store.isMemberAllowed(memberId))) throw errors.notAllowed();

  const token = await store.lock(memberId, CONSENT_VERSION);
  if (!token) throw errors.busy();

  let committed = false;
  try {
    const previous = await store.get(memberId);
    if (previous?.status === "DELETION_PENDING") throw errors.deleting();
    if (previous?.status === "ACTIVE" && !options.replace) throw errors.enrolled();

    assertUsableFace(await cloud.detectFaces(image));

    const s3ObjectKey = `biometric/member-face/${memberId}/${randomUUID()}.jpg`;
    let faceIds: string[] = [];
    try {
      await cloud.putImage(s3ObjectKey, image);
      faceIds = await cloud.indexFace(collectionId, image, memberId);
      if (faceIds.length !== 1) throw errors.poor("We couldn't register this photo. Please retake it.");

      committed = await store.commit(memberId, token, {
        faceId: faceIds[0],
        collectionId,
        s3ObjectKey,
        consentVersion: CONSENT_VERSION,
      });
      if (!committed) throw errors.busy();
    } catch (error) {
      // The write may have succeeded even though the call failed: check first.
      const current = await store.get(memberId).catch(() => null);
      if (faceIds.length === 1 && current?.faceId === faceIds[0]) {
        committed = true;
      } else {
        if (faceIds.length === 0) {
          await discard(deps, memberId, { collectionId, faceId: null, s3ObjectKey });
        }
        for (const [i, faceId] of faceIds.entries()) {
          await discard(deps, memberId, { collectionId, faceId, s3ObjectKey: i === 0 ? s3ObjectKey : null });
        }
        throw error;
      }
    }

    // Only now is it safe to remove the old face.
    if (previous?.faceId && previous.collectionId) {
      await discard(deps, memberId, {
        faceId: previous.faceId,
        collectionId: previous.collectionId,
        s3ObjectKey: previous.s3ObjectKey,
      });
    }
    return { status: "ACTIVE" as const };
  } finally {
    // commit() already releases the lock
    if (!committed) {
      await store.unlock(memberId, token).catch(() => console.error("[face] unlock failed", { memberId }));
    }
  }
}

export async function deleteEnrollment(deps: Deps, memberId: string) {
  const { store } = deps;
  if (!(await store.get(memberId))) {
    const clean = await retryCleanup(deps, memberId);
    return { status: clean ? ("NOT_ENROLLED" as const) : ("DELETION_PENDING" as const) };
  }

  const token = await store.lock(memberId, CONSENT_VERSION);
  if (!token) throw errors.busy();

  try {
    await store.markDeletionPending(memberId, token);
    const row = await store.get(memberId);
    if (row?.collectionId) {
      await discard(deps, memberId, {
        faceId: row.faceId,
        collectionId: row.collectionId,
        s3ObjectKey: row.s3ObjectKey,
      });
    }
    // Includes whatever discard() just failed to delete.
    if (!(await retryCleanup(deps, memberId))) return { status: "DELETION_PENDING" as const };

    await store.remove(memberId, token);
    return { status: "NOT_ENROLLED" as const };
  } finally {
    await store.unlock(memberId, token).catch(() => console.error("[face] unlock failed", { memberId }));
  }
}
